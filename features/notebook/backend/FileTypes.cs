using System.Text;

namespace Desks;

internal static class FileTypes
{
    private static readonly HashSet<string> TextExtensions = new(("txt md csv tsv json jsonl log xml html css js jsx ts tsx mjs cjs cs " +
        "py sql yaml yml toml ini sh ps1 java c cpp h hpp go rs rb kt swift vue diff patch").Split(' '));

    internal static string Mime(string name, ReadOnlySpan<byte> bytes)
    {
        if (name.Length is 0 or > 240 || name.Any(c => c < 32 || c is '\\' or '/')) throw new DeskError("파일 이름을 확인해 주세요.");
        if (bytes.Length is 0 or > 4 * 1024 * 1024) throw new DeskError("파일은 1바이트부터 4 MiB까지 첨부할 수 있어요.");
        string ext = Path.GetExtension(name).TrimStart('.').ToLowerInvariant();
        if (Images.ImageType(ext, bytes) is { } image) return image;
        if (ext == "pdf" && bytes.StartsWith("%PDF-"u8) && bytes[Math.Max(0, bytes.Length - 4096)..].IndexOf("%%EOF"u8) >= 0)
            return "application/pdf";
        if (TextExtensions.Contains(ext) && bytes.Length <= 256 * 1024 && !bytes.Contains((byte)0) && System.Text.Unicode.Utf8.IsValid(bytes))
            return "text/plain";
        throw new DeskError("PNG·JPEG·WebP, PDF 또는 UTF-8 문서·코드(256 KiB 이하)를 선택해 주세요.");
    }
}
