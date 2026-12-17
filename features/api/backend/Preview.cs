using System.Text;

namespace Desks;

internal sealed partial class Server
{
    private async Task ProjectFile(HttpContext context)
    {
        var parameters = Parameters(context.Request.Query);
        var location = Location(parameters);
        var file = location.Resolve();
        var ct = context.RequestAborted;
        var res = context.Response;
        res.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
        async Task Error(int status, string message)
        {
            res.StatusCode = status;
            res.ContentType = "text/plain; charset=utf-8";
            await res.WriteAsync(Messages.Format(Language, message), ct);
        }
        if (file == null) { await Error(404, location.Root == null ? "이 프로젝트에서 열 수 있는 파일을 찾지 못했어요." : "현재 열 수 없음"); return; }
        string? mime = LocalLink.ImageMime(file.Actual);
        if (parameters.ContainsKey("preview") && (mime == null || file.Length > PreviewLimit)) { res.StatusCode = 204; return; }
        if (mime != null && !location.Reference)
        {
            await using var image = location.Open(file);
            res.ContentType = mime;
            res.ContentLength = file.Length;
            var buffer = new byte[64 * 1024];
            for (long left = file.Length; left > 0;)
            {
                var chunk = buffer.AsMemory(0, (int)Math.Min(buffer.Length, left));
                await image.ReadExactlyAsync(chunk, ct);
                await res.Body.WriteAsync(chunk, ct);
                left -= chunk.Length;
            }
            return;
        }
        if (mime == null && file.Length > PreviewLimit) { await Error(400, "2 MiB를 넘는 파일은 미리 볼 수 없어요."); return; }
        var bytes = await location.Read(file, mime != null ? References.MaxBytes : PreviewLimit, ct);
        string ext = Path.GetExtension(file.Actual).ToLowerInvariant();
        if (location.Root != null && ext == ".pdf" && bytes.AsSpan().StartsWith("%PDF-"u8)) mime = "application/pdf";
        if (ext == ".wav" && bytes.Length >= 12 && bytes.AsSpan().StartsWith("RIFF"u8) && bytes.AsSpan(8, 4).SequenceEqual("WAVE"u8)) mime = "audio/wav";
        if (mime != null)
        {
            res.ContentType = mime;
            res.ContentLength = bytes.Length;
            await res.Body.WriteAsync(bytes, ct);
            return;
        }
        var text = location.Root != null ? References.Decode(bytes) : bytes.Contains((byte)0) ? null : Encoding.UTF8.GetString(bytes);
        if (text == null) { await Error(400, "이 파일 형식은 미리 볼 수 없어요."); return; }
        string relative = Path.GetRelativePath(location.Folder!, file.Actual);
        var title = DocumentPreview.Escape(relative);
        string content;
        if (!parameters.Flag("line") && ext == ".md")
        {
            var document = new DocumentPreview(parameters.Str("projectId"), Path.GetDirectoryName(relative) ?? "",
                Language, location.Root, parameters.Text("deskId")).Render(text);
            content = $"<main class=\"file-preview document-preview\"><header class=\"document-file\">{title}</header><article class=\"document-body\">{document}</article></main>";
        }
        else
        {
            var lines = DocumentPreview.Escape(text).Split('\n');
            if (int.TryParse(parameters.Text("line"), out var line) && line > 0 && line <= lines.Length)
                lines[line - 1] = "<mark id=\"line\">" + lines[line - 1] + "</mark>";
            content = $"<main class=\"file-preview\"><h1>{title}</h1><pre>{string.Join("\n", lines)}</pre></main>";
        }
        res.ContentType = "text/html; charset=utf-8";
        await res.WriteAsync($"""
            <!doctype html><html lang="{Language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{title}</title><link rel="stylesheet" href="/style.css">{content}</html>
            """, ct);
    }
}
