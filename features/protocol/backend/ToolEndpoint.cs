using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;

namespace Desks;

internal sealed class ToolSet
{
    internal sealed record Tool(string Description, JObject Schema, Func<JObject, Task<JToken>> Call);
    internal readonly Dictionary<string, Tool> Entries = [];
    public static object Str => new { type = "string" };
    public static object Int => new { type = "integer" };
    public static object Bool => new { type = "boolean" };

    public void Add(string name, string description, object properties, string[] required, Func<JObject, Task<JObject>> call) =>
        AddValue(name, description, properties, required, async args => await call(args));

    public void AddValue(string name, string description, object properties, string[] required, Func<JObject, Task<JToken>> call) =>
        Entries.Add(name, new(description, Obj(new { type = "object", properties, required, additionalProperties = false }), call));

    public void Sync(string name, string description, object properties, string[] required, Func<JObject, JObject> call) =>
        Add(name, description, properties, required, args => Task.FromResult(call(args)));

    public object List() => new { tools = Entries.Select(t => new { name = t.Key, description = t.Value.Description, inputSchema = t.Value.Schema }) };
}

// Temporary MCP service. An endpoint belongs to exactly one provider turn.
internal sealed class ToolEndpoint(ToolSet tools) : IAsyncDisposable
{
    private readonly string path = "/" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
    private WebApplication? host;
    private string? address;
    private readonly SemaphoreSlim active = new(1);
    private volatile bool closed;

    public async Task<string> Start(CancellationToken ct)
    {
        host = await Loopback.Listen(AppContext.BaseDirectory, 0, 2 * 1024 * 1024, Handle, ct);
        string url = host.Urls.Single();
        Volatile.Write(ref address, new Uri(url).Authority);
        return url + path;
    }

    private async Task Handle(HttpContext context)
    {
        var request = context.Request;
        if (closed || context.Features.Get<IHttpRequestFeature>()?.RawTarget != path ||
            request.Headers.Host.ToString() != Volatile.Read(ref address) || request.Headers.ContainsKey("Origin"))
        { context.Response.StatusCode = 403; return; }
        if (!HttpMethods.IsPost(request.Method)) { context.Response.StatusCode = 405; return; }
        JToken? id = null;
        try
        {
            var body = await Server.BodyBytes(request, 2 * 1024 * 1024, "요청 크기를 초과했어요.");
            using var parsed = JsonDocument.Parse(body);
            var message = ParseObject(parsed.RootElement.GetRawText());
            id = message["id"];
            if (id.Missing()) { context.Response.StatusCode = 202; return; }
            var args = message.Child("params") ?? new();
            object result;
            switch (message.Text("method"))
            {
                case "initialize":
                    result = new { protocolVersion = args["protocolVersion"], serverInfo = new { name = "desks", version = "1" },
                        capabilities = new { tools = new { } } };
                    break;
                case "ping": result = new { }; break;
                case "tools/list": result = tools.List(); break;
                case "tools/call":
                    if (!tools.Entries.TryGetValue(args.Str("name"), out var tool) || closed)
                        throw new DeskError("이 시도에 허용되지 않은 도구예요.");
                    // Synchronous lookups shared a single event loop in older releases.
                    // Queue short reads, but never enqueue a second edit or command.
                    int wait = args.Text("name") is "reference" or "index" or "notebook_read" or "notebook_list" ? 1000 : 0;
                    if (!await active.WaitAsync(wait, context.RequestAborted)) throw new DeskError("앞선 도구 호출이 끝나면 다시 시도해 주세요.");
                    try
                    {
                        if (closed) throw new DeskError("이 시도에 허용되지 않은 도구예요.");
                        string text = Json(await tool.Call(args.Child("arguments") ?? new()));
                        result = new { content = new[] { new { type = "text", text } } };
                    }
                    catch (Exception e) { result = new { isError = true, content = new[] { new { type = "text", text = e.Message } } }; }
                    finally { active.Release(); }
                    break;
                default:
                    await Server.Reply(context, new { jsonrpc = "2.0", id, error = new { code = -32601, message = "Unknown method" } });
                    return;
            }
            await Server.Reply(context, new { jsonrpc = "2.0", id, result });
        }
        catch (Exception e)
        {
            if (!context.Response.HasStarted && !context.RequestAborted.IsCancellationRequested)
                await Server.Reply(context, new { jsonrpc = "2.0", id, error = new { code = -32602, message = e.Message } }, 400);
        }
    }

    public async ValueTask DisposeAsync()
    {
        closed = true;
        Volatile.Write(ref address, null);
        if (host != null)
        {
            using var stop = new CancellationTokenSource(1000);
            try { await host.StopAsync(stop.Token); }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
            await active.WaitAsync();
            active.Release();
            await host.DisposeAsync();
        }
        active.Dispose();
    }
}
