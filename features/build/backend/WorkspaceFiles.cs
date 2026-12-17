using System.Security.Cryptography;
using System.Text;

namespace Desks;

internal static class WorkspaceFiles
{
    public static JObject? Encode(FileState? file)
    {
        if (file == null) return null;
        var state = Obj(new { kind = file.Kind });
        if (file.Size != null) state["size"] = file.Size;
        if (file.Hash != null) state["hash"] = file.Hash;
        if (file.Stored != null) state["stored"] = file.Stored;
        if (file.Bytes != null) state["bytes"] = file.Bytes;
        return state;
    }

    public static FileState? State(JToken? file) => file is not JObject obj ? null :
        new(obj.Str("kind"), (long?)obj["size"], obj.Text("hash"), (bool?)obj["stored"]);

    public static Task<byte[]> Blob(string dir, JToken? state, CancellationToken ct = default) => Archive.Blob(dir, State(state), ct);
    public static async Task<JObject> Text(string dir, string text, CancellationToken ct = default) =>
        Encode(await Archive.Text(dir, text, ct))!;

    public static string? Decode(byte[] bytes)
    {
        if (bytes.Contains((byte)0)) return null;
        try { return new UTF8Encoding(false, true).GetString(bytes); }
        catch (DecoderFallbackException) { return null; }
    }

    public static IEnumerable<string> Paths(JObject? files) => files?.Properties().Select(p => p.Name) ?? [];
    public static JObject Visible(JObject files) => new(files.Properties().Where(p => p.Value.Flag("stored")));
    public static List<string> Changes(JObject before, JObject after) =>
        Paths(before).Union(Paths(after)).Where(name => !Same(before[name], after[name])).ToList();

    private static bool Special(string metadata)
    {
        if (!metadata.EndsWith(" 0", StringComparison.Ordinal)) throw new DeskError("Git 병합 충돌을 먼저 해결해 주세요.");
        return metadata.StartsWith("160000 ", StringComparison.Ordinal) || metadata.StartsWith("120000 ", StringComparison.Ordinal);
    }

    private static async Task<JObject> Scan(string root, string dir, byte[] key, CancellationToken ct)
    {
        var folderId = FileIdentity.Get(root).Id;
        var index = Git.Run(root, ["ls-files", "--stage", "-z", "--", "."], ct: ct);
        var others = Git.Run(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."], ct: ct);
        var head = Git.Try(root, ["rev-parse", "--verify", "HEAD"], ct);
        var prefix = Git.Run(root, ["rev-parse", "--show-prefix"], ct: ct);
        var ignored = Git.Run(root, ["ls-files", "--others", "--ignored", "--directory", "--exclude-standard", "-z", "--", "."], ct: ct);
        await Task.WhenAll((Task)index, others, head, prefix, ignored);
        var paths = new SortedDictionary<string, bool>(StringComparer.Ordinal);
        foreach (string row in Git.NullSeparated(await index))
        {
            int tab = row.IndexOf('\t');
            if (tab < 0) throw new IOException("Git 인덱스 항목을 확인해 주세요.");
            paths[row[(tab + 1)..]] = Special(row[..tab]);
        }
        foreach (string name in Git.NullSeparated(await others)) paths[name] = false;
        var files = new JObject();
        foreach (var (name, excluded) in paths)
        {
            ct.ThrowIfCancellationRequested();
            files[name] = excluded ? Obj(new { kind = "excluded" }) : Encode(await Archive.Inspect(root, name, dir, key, ct: ct));
        }
        return Obj(new
        {
            folderId, head = (await head)?.Trim(), prefix = (await prefix).TrimEnd(), index = await index,
            ignored = Git.NullSeparated(await ignored), files
        });
    }

    public static async Task<JObject> Capture(string root, string dir, CancellationToken ct = default)
    {
        root = FileIdentity.Get(root).Actual;
        string objects = Path.Combine(dir, "objects");
        Directory.CreateDirectory(objects);
        if (!FileIdentity.Get(objects).At(objects)) throw new IOException("공책 보관 폴더의 경로를 확인해 주세요.");
        string name = Path.Combine(dir, "fingerprint.key");
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using var stream = new FileStream(name, options);
            stream.Write(RandomNumberGenerator.GetBytes(32));
        }
        catch (IOException) when (File.Exists(name)) { }
        var identity = FileIdentity.Get(name);
        if (!identity.At(name) || !identity.Regular || identity.Links != 1 || identity.Length != 32) throw new IOException(Archive.Changed);
        byte[] key = await File.ReadAllBytesAsync(name, ct);
        var before = await Scan(root, dir, key, ct);
        for (int i = 0; i < 3; i++)
        {
            var after = await Scan(root, dir, key, ct);
            if (Equal(before, after)) return after;
            before = after;
        }
        throw new IOException(Archive.Changed);
    }

    public static async Task<JObject> Current(string root, IEnumerable<string> names, bool bytes = false, CancellationToken ct = default)
    {
        var files = new JObject();
        var requested = names.Select(FileNames.RequireValid).ToHashSet();
        var batches = new List<List<string>>();
        int length = 0;
        foreach (string name in requested)
        {
            if (batches.Count == 0 || length + name.Length > 16000) { batches.Add([]); length = 0; }
            batches[^1].Add(name);
            length += name.Length + 3;
        }
        foreach (var batch in batches)
        {
            var data = await Git.Run(root, ["--literal-pathspecs", "ls-files", "--stage", "--others", "--exclude-standard", "-z", "--", .. batch], ct: ct);
            foreach (string row in Git.NullSeparated(data))
            {
                int tab = row.IndexOf('\t');
                string name = row[(tab + 1)..];
                if (!requested.Contains(name)) continue;
                files[name] = tab >= 0 && Special(row[..tab]) ? Obj(new { kind = "excluded" }) :
                    Encode(await Archive.Inspect(root, name, includeBytes: bytes, ct: ct));
            }
        }
        return files;
    }

    public static async Task Materialize(string dir, JObject files, string target, bool repository = false, CancellationToken ct = default)
    {
        if (Directory.Exists(target)) throw new IOException("작업본 폴더가 이미 있어요.");
        Directory.CreateDirectory(target);
        if (!FileIdentity.Get(target).At(target)) throw new IOException("링크가 있는 경로예요.");
        var drive = new DriveInfo(Path.GetPathRoot(target)!);
        long bytes = files.Properties().Where(p => p.Value.Flag("stored")).Sum(p => p.Value.Long("size"));
        if (drive.AvailableFreeSpace < bytes) throw new IOException("작업본을 만들 공간이 부족해요.");
        foreach (var p in files.Properties().Where(p => p.Value.Flag("stored")))
        {
            string file = WorkPath(target, p.Name);
            await using var stream = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            await stream.WriteAsync(await Blob(dir, p.Value, ct), ct);
        }
        if (!repository) return;
        await Git.Run(target, ["init", "--quiet", "--template="], true, ct: ct);
        await Git.Run(target, ["-c", "core.autocrlf=false", "add", "-f", "--", "."], true, ct: ct);
        await Git.Run(target, ["-c", "user.name=Desks", "-c", "user.email=workspace@desks.invalid", "-c",
            "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "작업 시작 기준본"], true, ct: ct);
    }

    private static string WorkPath(string root, string name)
    {
        FileNames.RequireValid(name);
        if (FileNames.IsPrivate(name)) throw new DeskError("비공개 파일은 편집할 수 없어요.");
        string dir = root;
        if (!FileIdentity.Get(root).At(root)) throw new IOException("링크가 있는 경로예요.");
        var parts = name.Split('/');
        foreach (string part in parts[..^1])
        {
            dir = Path.Combine(dir, part);
            Directory.CreateDirectory(dir);
            if (!FileIdentity.Get(dir).At(dir)) throw new IOException("링크가 있는 경로예요.");
        }
        string path = Path.Combine(dir, parts[^1]);
        try
        {
            var current = FileIdentity.Get(path);
            if (!current.Regular || current.Links != 1 || !current.At(path)) throw new IOException("일반 파일만 편집할 수 있어요.");
        }
        catch (FileNotFoundException) { }
        return path;
    }

    public static async Task WriteWork(string root, string name, byte[]? bytes, CancellationToken ct = default)
    {
        string path = WorkPath(root, name);
        if (bytes == null) { File.Delete(path); return; }
        string temp = path + "." + Uid();
        await using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            await stream.WriteAsync(bytes, ct);
        File.Move(temp, path, true);
    }
}
