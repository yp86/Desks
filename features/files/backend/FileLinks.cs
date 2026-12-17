using System.Text.RegularExpressions;

namespace Desks.Files;

public sealed record FileLocation(string? Folder, string? Root, string Name)
{
    public bool Reference => Root is not (null or "project");

    public static bool Valid(string name)
    {
        if (name.Length == 0 || Regex.IsMatch(name, @"^[\\/]{2}") || name.Any(c => c < ' ')) return false;
        var path = Regex.IsMatch(name, @"^[a-zA-Z]:[\\/]") ? name.AsSpan(3) : name.AsSpan();
        return !path.Contains(':');
    }

    public static FileIdentity? Project(string folder, string name)
    {
        if (!Valid(name)) return null;
        bool Allowed(string target) => FileNames.Contains(folder, target) &&
            !FileNames.IsPrivate(Path.GetRelativePath(folder, target));
        try
        {
            string full = Path.GetFullPath(name, folder);
            // Resolve absolute 8.3 aliases before testing the final directory.
            if (!Path.IsPathFullyQualified(name) && !Allowed(full)) return null;
            var file = FileIdentity.Get(full);
            return file.Regular && Allowed(file.Actual) ? file : null;
        }
        catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException) { return null; }
    }

    public FileIdentity? Resolve() => Folder == null ? null : Root == null ? Project(Folder, Name) : References.Mention(Folder, Name);

    public string? DirectoryFor()
    {
        if (Folder == null || !Valid(Name) || Root != null && Path.IsPathRooted(Name)) return null;
        try
        {
            string target = Path.TrimEndingDirectorySeparator(Path.GetFullPath(Name, Folder));
            if (!FileNames.Contains(Folder, target)) return null;
            string relative = Path.GetRelativePath(Folder, target).Replace('\\', '/');
            if (relative != "." && (!FileNames.IsValid(relative) || FileNames.IsPrivate(relative))) return null;
            string? directory = target;
            try
            {
                var attr = File.GetAttributes(target);
                if (!attr.HasFlag(FileAttributes.Directory) || attr.HasFlag(FileAttributes.ReparsePoint)) return null;
            }
            catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { directory = Path.GetDirectoryName(target); }
            if (directory == null || !FileNames.Contains(Folder, directory)) return null;
            var actual = FileIdentity.Get(directory);
            return actual.Directory && actual.At(directory) ? actual.Actual : null;
        }
        catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException) { return null; }
    }

    // Verify the open handle as well as the name. A concurrent replacement
    // cannot redirect a read outside the registered folder or exceed the limit.
    public FileStream Open(FileIdentity expected)
    {
        var stream = new FileStream(expected.Actual, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete,
            64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
        try
        {
            if (FileIdentity.Get(stream.SafeFileHandle) != expected || Resolve() != expected)
                throw new IOException("파일이 바뀌었어요. 다시 조회해 주세요.");
            return stream;
        }
        catch { stream.Dispose(); throw; }
    }

    public async Task<byte[]> Read(FileIdentity expected, int limit, CancellationToken ct = default)
    {
        if (expected.Length > limit || Folder == null) throw new IOException("파일이 읽기 크기 한도를 초과했어요.");
        if (Reference) return await References.Read(Folder, Path.GetRelativePath(Folder, expected.Actual), limit, ct);
        await using var stream = Open(expected);
        var bytes = new byte[expected.Length];
        await stream.ReadExactlyAsync(bytes, ct);
        if (FileIdentity.Get(stream.SafeFileHandle) != expected || Resolve() != expected)
            throw new IOException("파일이 바뀌었어요. 다시 조회해 주세요.");
        return bytes;
    }
}

public sealed record LocalLink(string Pathname, string Fragment, string? Line)
{
    public static string? ImageMime(string file) => Path.GetExtension(file).ToLowerInvariant() switch
    {
        ".png" => "image/png", ".jpg" or ".jpeg" => "image/jpeg", ".webp" => "image/webp", ".gif" => "image/gif", _ => null
    };
    public bool Image => ImageMime(Pathname) != null;
    public bool Audio => Path.GetExtension(Pathname).Equals(".wav", StringComparison.OrdinalIgnoreCase);

    public static LocalLink? Parse(string? href)
    {
        if (string.IsNullOrEmpty(href) || href.StartsWith('#')) return null;
        if (href.StartsWith("file:///", StringComparison.OrdinalIgnoreCase))
        {
            if (!Uri.TryCreate(href, UriKind.Absolute, out var file) || file.Host != "") return null;
            href = file.AbsolutePath + file.Fragment;
        }
        int at = href.IndexOf('#');
        string path = at < 0 ? href : href[..at], hash = at < 0 ? "" : href[(at + 1)..];
        if (Regex.IsMatch(path, @"%(?![a-fA-F0-9]{2})")) return null;
        path = Uri.UnescapeDataString(path).Replace('\\', '/');
        if (Regex.IsMatch(path, @"^/[a-zA-Z]:/")) path = path[1..];
        if (path == "" || path.StartsWith("//", StringComparison.Ordinal) || path.Any(c => c < 32) ||
            Regex.IsMatch(path, @"^[\w+.-]+:") && !Regex.IsMatch(path, @"^[a-zA-Z]:/")) return null;
        var tail = Regex.Match(path, @":([0-9]+)(?::[0-9]+)?$");
        string line = tail.Success ? tail.Groups[1].Value : Regex.Match(hash, @"^L([0-9]+)").Groups[1].Value;
        return new(tail.Success ? path[..tail.Index] : path, hash, line == "" ? null : line);
    }
}
