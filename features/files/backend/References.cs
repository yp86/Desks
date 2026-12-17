using System.Text;

namespace Desks.Files;

public sealed record SearchRoot(string Root, string Folder, string Directory);
public sealed record Suggestion(string Root, string Folder, string Path);
public sealed record SuggestionList(List<Suggestion> Files, bool Truncated);
public sealed record ReferenceEntry(string Path, string Type);

public static class References
{
    public const int MaxBytes = 8 * 1024 * 1024;
    private const int Limit = 20;

    // Keep the exact registered directory even if it is replaced with a junction.
    private static FileIdentity Resolve(string root, string name)
    {
        string target = Path.Combine(root, FileNames.ReferenceName(name));
        var entry = FileIdentity.Get(target);
        if (!entry.At(target)) throw new IOException("연결된 경로는 참고 폴더에서 열 수 없어요.");
        return entry;
    }

    public static FileIdentity? Mention(string root, string name)
    {
        if (string.IsNullOrEmpty(root) || string.IsNullOrEmpty(name) ||
            name.StartsWith('/') || name.StartsWith('\\') || name.Contains(':')) return null;
        try
        {
            string full = Path.GetFullPath(name.Replace('\\', '/'), root);
            string rel = Path.GetRelativePath(root, full).Replace('\\', '/');
            return Resolve(root, rel) is { Regular: true } file ? file : null;
        }
        catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException) { return null; }
    }

    public static async Task<byte[]> Read(string root, string name, int budget = MaxBytes, CancellationToken ct = default)
    {
        var before = Resolve(root, name);
        if (!before.Regular) throw new IOException("일반 파일을 선택해 주세요.");
        if (before.Length > Math.Min(budget, MaxBytes)) throw new IOException("파일이 읽기 크기 한도를 초과했어요.");
        await using var stream = Open(before.Actual);
        if (FileIdentity.Get(stream.SafeFileHandle) != before || Resolve(root, name) != before)
            throw new IOException("파일이 바뀌었어요. 다시 조회해 주세요.");
        var bytes = new byte[before.Length];
        await stream.ReadExactlyAsync(bytes, ct);
        if (FileIdentity.Get(stream.SafeFileHandle) != before || Resolve(root, name) != before)
            throw new IOException("파일이 바뀌었어요. 다시 조회해 주세요.");
        return bytes;
    }

    internal static FileStream Open(string name) => new(name, FileMode.Open, FileAccess.Read,
        FileShare.ReadWrite | FileShare.Delete, 65536, FileOptions.Asynchronous | FileOptions.SequentialScan);

    public static string? Decode(ReadOnlySpan<byte> bytes)
    {
        try
        {
            if (bytes is [255, 254, ..] or [254, 255, ..])
                return new UnicodeEncoding(bytes[0] == 254, false, true).GetString(bytes[2..]);
            if (bytes.Contains((byte)0)) return null;
            if (bytes.StartsWith(Encoding.UTF8.Preamble)) bytes = bytes[3..];
            return new UTF8Encoding(false, true).GetString(bytes);
        }
        catch (DecoderFallbackException) { return null; }
    }

    public static IEnumerable<ReferenceEntry> Entries(string root, string directory)
    {
        string dir = FileNames.ReferenceName(directory);
        string path = Resolve(root, dir).Actual;
        foreach (var entry in new DirectoryInfo(path).EnumerateFileSystemInfos())
        {
            if ((entry.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Device)) != 0) continue;
            string relative = dir == "" ? entry.Name : dir + "/" + entry.Name;
            if (FileNames.IsValid(relative) && !FileNames.IsPrivate(relative))
                yield return new(relative, entry is DirectoryInfo ? "directory" : "file");
        }
    }

    private static string Normal(string value) => value.Normalize().ToLowerInvariant().Replace('\\', '/');

    private static List<Suggestion> Search(SearchRoot root, string needle, CancellationToken ct)
    {
        var files = new List<Suggestion>();
        var pending = new LinkedList<string>();
        pending.AddLast("");
        while (pending.First is { } next && !ct.IsCancellationRequested)
        {
            pending.RemoveFirst();
            var priority = new List<string>();
            try
            {
                foreach (var entry in Entries(root.Directory, next.Value))
                {
                    if (ct.IsCancellationRequested) break;
                    var path = Normal(entry.Path);
                    if (entry.Type == "directory")
                    {
                        if (needle.StartsWith(path + "/", StringComparison.Ordinal)) priority.Add(entry.Path);
                        else pending.AddLast(entry.Path);
                    }
                    else if (path.Contains(needle, StringComparison.Ordinal))
                    {
                        files.Add(new(root.Root, root.Folder, entry.Path));
                        if (files.Count > Limit) return files;
                    }
                }
            }
            catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException) { }
            for (int i = priority.Count - 1; i >= 0; i--) pending.AddFirst(priority[i]);
        }
        return files;
    }

    public static async Task<SuggestionList> Suggest(IEnumerable<SearchRoot> roots, string query, CancellationToken ct)
    {
        string needle = Normal(query.Trim());
        var lists = await Task.WhenAll(roots.Select(root => Task.Run(() => Search(root, needle, ct))));
        return Combine(lists);
    }

    public static SuggestionList Combine(List<Suggestion>[] lists)
    {
        var files = new List<Suggestion>();
        for (int i = 0; i <= Limit; i++)
            foreach (var list in lists)
            {
                if (i >= list.Count) continue;
                if (files.Count == Limit) return new(files, true);
                files.Add(list[i]);
            }
        return new(files, false);
    }
}
