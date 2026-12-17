using System.Threading.Channels;

namespace Desks;

internal sealed class Events : IDisposable
{
    private readonly object gate = new();
    private readonly HashSet<Channel<string>> clients = [];
    private readonly Timer clock;
    private bool closed, pending;

    public Events() => clock = new Timer(_ => Broadcast(": live\n\n"), null, 20000, 20000);

    private void Broadcast(string message)
    {
        lock (gate)
            foreach (var channel in clients)
                if (!channel.Writer.TryWrite(message)) channel.Writer.TryComplete();
    }

    public void Changed()
    {
        lock (gate)
        {
            if (pending || closed) return;
            pending = true;
        }
        _ = Notify();
    }

    private async Task Notify()
    {
        await Task.Delay(80);
        lock (gate) pending = false;
        Broadcast("event: change\ndata: {}\n\n");
    }

    public void Extensions() => Broadcast("event: extensions\ndata: {}\n\n");
    public void Usage(string runId) => Broadcast($"event: run-usage\ndata: {runId}\n\n");

    public async Task Subscribe(HttpContext context)
    {
        var channel = Channel.CreateBounded<string>(64);
        lock (gate)
        {
            if (closed) { context.Response.StatusCode = 503; return; }
            clients.Add(channel);
        }
        try
        {
            var response = context.Response;
            response.ContentType = "text/event-stream";
            var ct = context.RequestAborted;
            await response.WriteAsync("retry: 1000\nevent: change\ndata: {}\n\n", ct);
            await foreach (var item in channel.Reader.ReadAllAsync(ct)) await response.WriteAsync(item, ct);
        }
        finally { lock (gate) clients.Remove(channel); }
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (closed) return;
            closed = true;
            clock.Dispose();
            foreach (var client in clients) client.Writer.TryComplete();
            clients.Clear();
        }
    }
}
