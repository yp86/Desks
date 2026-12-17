using System.Text.RegularExpressions;

namespace Desks;

internal static partial class MergeChecks
{
    private sealed record FileItem(string Mode, string Oid, long Size)
    {
        public bool Regular => Mode.StartsWith("100", StringComparison.Ordinal);
    }

    private static string Pin(string sha) => Regex.IsMatch(sha, @"^(?:[a-f0-9]{40}|[a-f0-9]{64})\z") ? sha :
        throw new DeskError("검증할 커밋을 다시 확인해 주세요.");

    private static async Task<Dictionary<string, FileItem>> Manifest(string folder, string sha, CancellationToken ct)
    {
        var listing = await Git.Run(folder, ["ls-tree", "-r", "-l", "-z", Pin(sha)], ct: ct);
        var files = new Dictionary<string, FileItem>();
        foreach (var line in Git.NullSeparated(listing))
        {
            int tab = line.IndexOf('\t');
            var fields = line[..tab].Split(' ', StringSplitOptions.RemoveEmptyEntries);
            files[line[(tab + 1)..]] = new(fields[0], fields[2], long.TryParse(fields[3], out long size) ? size : -1);
        }
        return files;
    }

    public static async Task<List<JObject>> Approve(string folder, string sha, List<JObject> templates, JToken? selections, CancellationToken ct)
    {
        if (selections is not JArray { Count: >= 1 and <= 50 } selected) throw new DeskError("실행할 검증 항목을 1~50개 선택해 주세요.");
        var files = await Manifest(folder, sha, ct);
        return selected.Select(row =>
        {
            var template = templates.Find(t => t.Text("id") == row.Text("templateId")).Require("등록된 검증 명령을 다시 선택해 주세요.");
            return MergeTemplate.Prepare(template, (row as JObject).Require("등록된 검증 명령을 다시 선택해 주세요."),
                name => files.GetValueOrDefault(name)?.Regular == true);
        }).ToList();
    }

    // A detached, shallow fetch provides its own object database. No writable pointer to the real index.
    private static async Task Checkout(string folder, string sha, string target, Dictionary<string, FileItem> files, CancellationToken ct)
    {
        foreach (var (file, info) in files)
        {
            FileNames.RequireValid(file);
            if (info.Mode == "160000") throw new DeskError("고정 사본에 서브모듈을 복원할 수 없어요 · " + file);
        }
        string format = sha.Length == 64 ? "sha256" : "sha1";
        await Git.Run(target, ["init", "--quiet", "--template=", "--object-format=" + format], true, ct: ct);
        await Git.Run(target, ["-c", "protocol.file.allow=always", "fetch", "--quiet", "--depth=1", "--no-tags",
            "--no-recurse-submodules", "--", folder, sha], true, timeout: 180000, ct: ct);
        await Git.Run(target, ["-c", "core.autocrlf=false", "checkout", "--quiet", "--detach", sha], true, timeout: 180000, ct: ct);
        foreach (var (file, info) in files.Where(f => f.Value.Mode == "120000"))
        {
            string link = Path.Combine(target, file);
            if (new FileInfo(link).LinkTarget == null || !FileNames.Contains(target, FileIdentity.Get(link).Actual))
                throw new DeskError("사본에 복원할 수 없는 링크예요 · " + file);
        }
    }

    private static void CopyTree(string root, string target, CancellationToken ct)
    {
        var pending = new Stack<(string Source, string Destination)>();
        pending.Push((root, target));
        while (pending.TryPop(out var pair))
        {
            Directory.CreateDirectory(pair.Destination);
            foreach (var entry in new DirectoryInfo(pair.Source).EnumerateFileSystemInfos())
            {
                ct.ThrowIfCancellationRequested();
                string destination = Path.Join(pair.Destination, entry.Name);
                if (entry.Attributes.HasFlag(FileAttributes.ReparsePoint))
                {
                    string? link = entry.LinkTarget;
                    if (link == null || Path.IsPathRooted(link) || !FileNames.Contains(root, FileIdentity.Get(entry.FullName).Actual))
                        throw new DeskError("설치 폴더 밖에 연결된 의존성이 있어요 · " + Path.GetRelativePath(root, entry.FullName));
                    if (entry is DirectoryInfo) Directory.CreateSymbolicLink(destination, link);
                    else File.CreateSymbolicLink(destination, link);
                }
                else if (entry is DirectoryInfo) pending.Push((entry.FullName, destination));
                else File.Copy(entry.FullName, destination);
            }
        }
    }

    private static async Task Dependencies(string folder, string source, CancellationToken ct)
    {
        string installed = Path.Join(folder, "node_modules");
        try
        {
            if (!Directory.Exists(installed) || !FileIdentity.Get(installed).At(installed))
            {
                File.GetAttributes(installed);
                throw new DeskError("외부 링크로 연결한 node_modules는 검증 사본에 복사할 수 없어요.");
            }
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return; }
        string[] manifests = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml"];
        foreach (string file in manifests)
        {
            string pinned = Path.Join(source, file), local = Path.Join(folder, file);
            if (!File.Exists(pinned) && !File.Exists(local)) continue;
            if (!File.Exists(pinned) || !File.Exists(local) || !FileIdentity.Get(pinned).At(pinned) || !FileIdentity.Get(local).At(local) ||
                !Enumerable.SequenceEqual(await File.ReadAllBytesAsync(pinned, ct), await File.ReadAllBytesAsync(local, ct)))
                throw new DeskError("현재 설치한 의존성의 기준 파일이 합친 커밋과 달라요 · " + file);
        }
        CopyTree(installed, Path.Join(source, "node_modules"), ct);
    }
}
