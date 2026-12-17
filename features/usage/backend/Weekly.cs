namespace Desks;

internal sealed partial class Server
{
    private readonly WeeklyCache meter = new();
    private volatile JObject providers = new();
    private JObject? startupWarning;

    private async Task<JObject> RefreshProviders()
    {
        var result = await services.Probe(stopping.Token);
        providers = result;
        meter.Invalidate();
        return result;
    }

    private Task<JObject> WeeklyUsage() => meter.Get(Milliseconds(), () => Collect(providers, services.Usage, stopping.Token));

    internal static async Task<JObject> Collect(JObject seats, Func<string, CancellationToken, Task<JToken?>> read, CancellationToken ct)
    {
        var rows = await Task.WhenAll(seats.Properties().Select(async pair =>
        {
            JToken? usage = null;
            if (pair.Value.Flag("available"))
                try { usage = await read(pair.Name, ct); }
                catch (Exception) { }
            return new JProperty(pair.Name, usage);
        }));
        return new JObject(rows);
    }
}

internal sealed class WeeklyCache
{
    private readonly object gate = new();
    private Task<JObject>? pending;
    private readonly HashSet<Task> active = [];
    private long expires;

    public Task<JObject> Get(long now, Func<Task<JObject>> collect)
    {
        lock (gate)
        {
            if (pending != null && now < expires) return pending;
            expires = now + 300_000;
            pending = collect();
            active.RemoveWhere(t => t.IsCompleted);
            if (!pending.IsCompleted) active.Add(pending);
            return pending;
        }
    }

    public void Invalidate()
    {
        lock (gate) pending = null;
    }

    public Task Settle()
    {
        lock (gate) return Task.WhenAll(active);
    }
}
