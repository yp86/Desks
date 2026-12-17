using System.Buffers.Binary;
using System.Text.RegularExpressions;
using Markdig;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;

namespace Desks;

internal static partial class Images
{
    public static string? ImageType(string extension, ReadOnlySpan<byte> bytes)
    {
        if (extension == "png" && bytes.Length >= 45 && bytes.StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) &&
            bytes[12..16].SequenceEqual("IHDR"u8) && BinaryPrimitives.ReadUInt32BigEndian(bytes[16..]) > 0 &&
            BinaryPrimitives.ReadUInt32BigEndian(bytes[20..]) > 0 && bytes[^8..^4].SequenceEqual("IEND"u8)) return "image/png";
        if (extension is "jpg" or "jpeg" && bytes.Length >= 4 && BinaryPrimitives.ReadUInt16BigEndian(bytes) == 0xffd8 &&
            BinaryPrimitives.ReadUInt16BigEndian(bytes[^2..]) == 0xffd9) return "image/jpeg";
        if (extension == "webp" && bytes.Length >= 20 && bytes.StartsWith("RIFF"u8) && bytes[8..12].SequenceEqual("WEBP"u8) &&
            BinaryPrimitives.ReadUInt32LittleEndian(bytes[4..]) == bytes.Length - 8) return "image/webp";
        return null;
    }

    public static byte[] Bytes(JToken? bytes) => bytes switch
    {
        { Type: JTokenType.Bytes } => (byte[])bytes!,
        { Type: JTokenType.String } => Convert.FromBase64String((string)bytes!),
        JObject obj when obj.Text("type") == "Buffer" => obj.ArrayOf("data").Values<byte>().ToArray(),
        _ => []
    };
}

internal sealed partial class Store
{
    private string GeneratedImageLinks(JObject run, string text, IEnumerable<JObject> images)
    {
        var links = new Dictionary<string, (string url, bool inline)>();
        var used = new HashSet<string>();
        foreach (var image in images)
        {
            string name = image.Str("name");
            if (links.ContainsKey(name)) continue;
            byte[] bytes = Images.Bytes(image["bytes"]);
            string? mime = Images.ImageType(Path.GetExtension(name).TrimStart('.').ToLowerInvariant(), bytes);
            if (mime == null || bytes.Length > 16 * 1024 * 1024) throw new DeskError("생성 이미지 형식을 확인해 주세요.");
            string id = Uid();
            Exec("INSERT INTO generatedImages(id,runId,name,mime,bytes) VALUES(?,?,?,?,?)", id, run["id"], name, mime, bytes);
            links[name] = ($"/api/attachment?id={id}&deskId={Uri.EscapeDataString(run.Str("deskId"))}", bytes.Length <= 2 * 1024 * 1024);
        }
        if (text.Contains("](codex-image:"))
        {
            var document = Markdown.Parse(text, NotebookSearch.Pipeline);
            var placeholders = new Dictionary<string, string>();
            foreach (var link in document.Descendants<LinkInline>())
                if (link.Url is { } url && Regex.IsMatch(url, @"^codex-image:[A-Za-z0-9_.-]+\z") && link.Span.Start >= 0 && link.Span.End < text.Length)
                    placeholders[text[link.Span.Start..(link.Span.End + 1)]] = url[12..];
            foreach (var (raw, name) in placeholders)
            {
                bool found = links.TryGetValue(name, out var link);
                var replacement = found ? (link.inline ? "!" : "") + raw.TrimStart('!').Replace("codex-image:" + name, link.url) :
                    Msg("생성 이미지를 공책에 첨부하지 못했어요. {name}", new { name });
                text = text.Replace(raw, replacement);
                if (found) used.Add(name);
            }
        }
        foreach (var (name, link) in links)
            if (!used.Contains(name)) text += "\n\n" + (link.inline ? "!" : "") + "[" + Msg("생성 이미지") + "](" + link.url + ")";
        return text;
    }
}
