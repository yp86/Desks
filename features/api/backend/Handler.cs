using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;

namespace Desks;

internal sealed partial class Server
{
    private static readonly JObject Assets = ParseObject(Messages.Resource("assets.json"));
    private static readonly JObject AssetAliases = ParseObject(Messages.Resource("asset-aliases.json"));
    private static DeskError MissingRoute => new("없는 경로예요.", status: 404);

    private async Task Handle(HttpContext context)
    {
        var req = context.Request;
        var res = context.Response;
        var headers = res.Headers;
        headers.CacheControl = "no-store";
        headers.XContentTypeOptions = "nosniff";
        headers["Referrer-Policy"] = "no-referrer";
        headers["Cross-Origin-Resource-Policy"] = "same-origin";
        headers.ContentSecurityPolicy = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; connect-src 'self'";
        try
        {
            string? local = Volatile.Read(ref origin);
            if (!RequestRules.AcceptsOrigin(local, req.Headers.Host.ToString(), req.Headers.Origin.ToString(),
                req.Headers["Sec-Fetch-Site"].ToString()))
                throw new DeskError("Desks 창에서 다시 열어 주세요.", status: 403);
            string raw = context.Features.Get<IHttpRequestFeature>()?.RawTarget ?? "";
            if (!raw.StartsWith('/') || raw.StartsWith("//", StringComparison.Ordinal) || raw.StartsWith("/\\", StringComparison.Ordinal))
                throw new DeskError("잘못된 주소예요.", status: 403);
            string route = req.Path.Value ?? "";
            if (HttpMethods.IsGet(req.Method)) await Query(context, route);
            else if (HttpMethods.IsPost(req.Method) && route.StartsWith("/api/", StringComparison.Ordinal))
                await Command(context, route[5..]);
            else throw MissingRoute;
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested || stopping.IsCancellationRequested)
        {
            context.Abort();
        }
        catch (Exception error)
        {
            if (res.HasStarted) { context.Abort(); return; }
            var known = error as DeskError;
            var message = error is JsonException or Newtonsoft.Json.JsonException ? "요청 내용을 읽을 수 없어요." : error.Message;
            var payload = Obj(new { error = Messages.Format(Language, message) });
            if (known?.Code != null) payload["code"] = known.Code;
            if (known?.Details != null) payload.Assign(known.Details);
            await Reply(context, payload, known?.Status ?? 400);
        }
    }

    internal static async Task<byte[]> BodyBytes(HttpRequest request, int limit, string error)
    {
        if (request.ContentLength > limit) throw new DeskError(error);
        using var buffer = new MemoryStream();
        var chunk = new byte[32768];
        int bytes;
        while ((bytes = await request.Body.ReadAsync(chunk, request.HttpContext.RequestAborted)) > 0)
        {
            if (buffer.Length + bytes > limit) throw new DeskError(error);
            buffer.Write(chunk, 0, bytes);
        }
        return buffer.ToArray();
    }

    private static Task<JObject> BodyDocument(HttpRequest request, bool large) =>
        ReadJson(request, large ? 4 * 1024 * 1024 : 512 * 1024,
            large ? "합칠 파일 내용이 너무 커요." : "지시와 첨부 자료를 512KB 이내로 줄여 주세요.");

    internal static async Task<JObject> ReadJson(HttpRequest request, int limit, string error)
    {
        if (request.ContentType?.Split(';')[0] != "application/json") throw new DeskError("JSON 요청이 필요해요.");
        var body = await BodyBytes(request, limit, error);
        using var parsed = JsonDocument.Parse(body, new JsonDocumentOptions { MaxDepth = 128 });
        if (parsed.RootElement.ValueKind != JsonValueKind.Object) throw new DeskError("요청 형식을 확인해 주세요.");
        return ParseObject(parsed.RootElement.GetRawText());
    }

    internal static Task Reply(HttpContext context, object? value, int status = 200)
    {
        var res = context.Response;
        res.StatusCode = status;
        res.ContentType = "application/json; charset=utf-8";
        return res.WriteAsync(Json(value), context.RequestAborted);
    }

    private async Task Asset(HttpContext context, string name)
    {
        string path = Path.GetFullPath(name, Path.Combine(root, "public"));
        if (!FileNames.Contains(root, path)) throw MissingRoute;
        var res = context.Response;
        res.ContentType = Path.GetExtension(name) switch
        {
            ".html" => "text/html; charset=utf-8",
            ".js" => "text/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".webp" => "image/webp", ".png" => "image/png", ".svg" => "image/svg+xml",
            ".ico" => "image/x-icon", ".woff2" => "font/woff2", _ => throw MissingRoute
        };
        if (name.StartsWith("sprites/seated/", StringComparison.Ordinal) || name.StartsWith("fonts/", StringComparison.Ordinal))
            res.Headers.CacheControl = "private, max-age=3600";
        if (name.EndsWith(".html", StringComparison.Ordinal))
        {
            string html = await File.ReadAllTextAsync(path, context.RequestAborted);
            await res.WriteAsync(html.Replace("<html lang=\"ko\">", $"<html lang=\"{Language}\">"), context.RequestAborted);
        }
        else await res.SendFileAsync(path, context.RequestAborted);
    }
}
