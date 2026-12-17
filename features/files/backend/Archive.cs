using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;

namespace Desks.Files;

public sealed record FileState(string Kind, long? Size = null, string? Hash = null, bool? Stored = null)
{
    [JsonIgnore] public byte[]? Bytes { get; init; }
}

// The archive is content-addressed. Private files contribute only a per-archive
// HMAC to change detection; never put their bytes in an object or response.
public static class Archive
{
    public const int FileLimit = 1024 * 1024;
    public const string Changed = "캡처 중 원본이 변경됐어요. 편집을 마친 뒤 다시 확인해 주세요.";

    public static string Digest(byte[] data) => Convert.ToHexStringLower(SHA256.HashData(data));
    public static string Digest(string text) => Digest(Encoding.UTF8.GetBytes(text));

    private static string ObjectName(string dir, string? hash) =>
        hash is { Length: 64 } && hash.All(char.IsAsciiHexDigit)
            ? Path.Combine(dir, "objects", hash) : throw new InvalidDataException("보관한 파일의 내용이 달라졌어요.");

    private static async Task Put(string dir, string hash, byte[] bytes, CancellationToken ct)
    {
        var target = ObjectName(dir, hash);
        if (File.Exists(target)) return;
        var tmp = target + "." + Guid.NewGuid();
        try
        {
            await using (var stream = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                await stream.WriteAsync(bytes, ct);
            try { File.Move(tmp, target); }
            catch (IOException) when (File.Exists(target)) { }
        }
        finally { File.Delete(tmp); }
    }

    public static async Task<byte[]> Blob(string dir, FileState? file, CancellationToken ct = default)
    {
        if (file is not { Kind: "file", Stored: true }) throw new IOException("복원할 파일 본문이 없어요.");
        var bytes = await File.ReadAllBytesAsync(ObjectName(dir, file.Hash), ct);
        if (Digest(bytes) != file.Hash) throw new IOException("보관한 파일의 내용이 달라졌어요.");
        return bytes;
    }

    public static async Task<FileState> Text(string dir, string text, CancellationToken ct = default)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(text);
        string hash = Digest(bytes);
        await Put(dir, hash, bytes, ct);
        return new("file", bytes.Length, hash, true);
    }

    public static async Task<FileState?> Inspect(string root, string name, string? dir = null, byte[]? key = null,
        bool includeBytes = false, CancellationToken ct = default)
    {
        var file = Path.Combine(root, FileNames.RequireValid(name));
        bool secret = FileNames.IsPrivate(name);
        if (secret && key is null) return new("private");
        FileIdentity before;
        try
        {
            if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) return new("excluded");
            before = FileIdentity.Get(file);
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return null; }
        if (!before.Regular || before.Links != 1 || !before.At(file)) return new("excluded");
        await using var stream = References.Open(file);
        if (FileIdentity.Get(stream.SafeFileHandle) != before || FileIdentity.Get(file) != before)
            throw new IOException(Changed);
        using var hash = secret ? IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256, key!)
            : IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        bool collect = (dir != null || includeBytes) && !secret && before.Length <= FileLimit;
        using var content = collect ? new MemoryStream((int)before.Length) : null;
        byte[] buffer = new byte[65536];
        long size = 0;
        int n;
        while ((n = await stream.ReadAsync(buffer, ct)) > 0)
        {
            size += n;
            hash.AppendData(buffer, 0, n);
            if (size <= FileLimit) content?.Write(buffer, 0, n);
        }
        if (size != before.Length || FileIdentity.Get(stream.SafeFileHandle) != before || FileIdentity.Get(file) != before)
            throw new IOException(Changed);
        var fingerprint = Convert.ToHexStringLower(hash.GetHashAndReset());
        var bytes = content?.ToArray();
        if (dir != null && bytes != null) await Put(dir, fingerprint, bytes, ct);
        return new(secret ? "private" : "file", size, fingerprint, dir != null && bytes != null)
            { Bytes = includeBytes ? bytes : null };
    }
}
