namespace Desks;

internal sealed partial class Server : IAsyncDisposable
{
    public const int DefaultPort = 43817;
    public const int Protocol = 38;
    private readonly Store store;
    private readonly string root;
    private readonly Events events = new();
    private readonly CancellationTokenSource stopping = new();
    private string? origin;
    public string Language => store.Language;

    private readonly Services services;
    private readonly WorkerPool pool;
    private readonly ExternalRequests requests;

    internal Server(string root, string file, string? locale = null, Services? services = null)
    {
        this.root = root;
        this.services = services ?? new Services();
        store = new Store(file, locale);
        pool = new WorkerPool(store, events, () => providers, this.services.Execute, this.services.Classify,
            this.services.Build, this.services.MergeRun, this.services.MergeRecommend) {
                RequestIntake = store.IntakeInput, BeforeClaim = PumpSummary,
                OmitLinkedImages = (result, run) => Images.OmitLinked(result, run, store)
            };
        requests = new ExternalRequests(store, this.services.Connector, this.services.Schedule, events.Changed, (link, error) =>
        {
            var provider = store.ConversationProvider;
            if (stopping.IsCancellationRequested || !providers.Child(provider).Flag("available") ||
                !store.CompleteRequestIntake(link, provider, error)) return false;
            pool.Pump();
            return true;
        });
    }

    // Only become reachable after recovery. The UI and test clients see the
    // assigned loopback origin, never an untrusted request's Host header.
    public async Task Run(int port, Action<string> ready, CancellationToken token)
    {
        using var signal = token.Register(() => stopping.Cancel());
        stopping.Token.ThrowIfCancellationRequested();
        if (services.Prepare != null)
        {
            JArray failures;
            try { failures = await services.Prepare(stopping.Token); }
            catch (Exception e) { failures = new JArray(Obj(new { detail = e.Message })); }
            stopping.Token.ThrowIfCancellationRequested();
            if (failures.Count > 0) startupWarning = Obj(new { id = Uid(), failures });
        }
        await RefreshProviders();
        stopping.Token.ThrowIfCancellationRequested();
        await using var host = await Loopback.Listen(root, port, 8 * 1024 * 1024, Handle, stopping.Token);
        var local = host.Urls.Single();
        using var ended = host.Lifetime.ApplicationStopping.Register(() => stopping.Cancel());
        using var linked = stopping.Token.Register(() =>
        {
            Volatile.Write(ref origin, null);
            _ = pool.Stop();
            _ = requests.Stop();
            events.Dispose();
            host.Lifetime.StopApplication();
        });
        try
        {
            stopping.Token.ThrowIfCancellationRequested();
            store.RecoverBackground();
            pool.ClearInterrupted();
            store.Recover();
            store.RecoverRequestPublications();
            await pool.Merges.Recover();
            stopping.Token.ThrowIfCancellationRequested();
            Volatile.Write(ref origin, local);
            pool.Start();
            requests.Start();
            ready(local);
            await host.WaitForShutdownAsync(stopping.Token);
        }
        finally
        {
            await stopping.CancelAsync();
            await host.StopAsync();
        }
    }

    public async ValueTask DisposeAsync()
    {
        await stopping.CancelAsync();
        events.Dispose();
        var stopped = pool.Stop();
        await requests.Stop();
        await pool.Merges.DisposeAsync();
        await stopped;
        await SettleBackground();
        await ExtensionJobs();
        await meter.Settle();
        store.Dispose();
        stopping.Dispose();
    }
}
