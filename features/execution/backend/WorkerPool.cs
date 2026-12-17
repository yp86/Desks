namespace Desks;

internal delegate Task<JObject> Classify(JObject data, CancellationToken ct, Action<JObject> usage);
internal delegate Task<JObject> RunBuild(Store store, Turn turn, ExecuteTurn execute);

internal sealed partial class WorkerPool
{
    private readonly Store store;
    private readonly Events events;
    private readonly Func<JObject> providers;
    private readonly ExecuteTurn execute;
    private readonly RunBuild runBuild;
    private readonly Classify classify;
    private readonly RunScheduler schedule;
    internal WorktreeMerges Merges { get; }
    internal Action? BeforeClaim { get; set; }
    internal Func<JObject, JObject?>? RequestIntake { get; set; }
    internal Func<JObject, JObject, Task>? OmitLinkedImages { get; set; }
    internal const string StillStopping = "실행을 중단하거나 종료를 확인한 뒤 일감을 삭제해 주세요.";

    internal sealed class Job(JObject run) : IDisposable
    {
        public string Key { get; } = run.Child("joint").Text("id") ?? run.Str("id");
        public string Id { get; } = run.Str("id");
        public string Desk { get; } = run.Str("deskId");
        public string Project { get; } = run.Str("projectId");
        public string Provider { get; } = run.Str("provider");
        public JToken? Round { get; } = run.Child("joint")?["round"];
        public CancellationTokenSource Controller { get; } = new();
        public Task Done { get; set; } = Task.CompletedTask;
        public volatile JObject Context = Obj(new { provider = run["provider"], percent = run["contextPercent"], compacting = false });
        public volatile string? Model;
        public volatile string? Retry;
        public volatile Steer? Steer;
        public bool Stopping => Controller.IsCancellationRequested;
        public void Cancel()
        {
            try { Controller.Cancel(); }
            catch (ObjectDisposedException) { }
        }
        public void Dispose() => Controller.Dispose();
    }

    public WorkerPool(Store store, Events events, Func<JObject> providers, ExecuteTurn execute, Classify classify,
        RunBuild runBuild, RunMergeChecks runChecks, RecommendMergeChecks recommend)
    {
        this.store = store;
        this.events = events;
        this.providers = providers;
        this.execute = execute;
        this.classify = classify;
        this.runBuild = runBuild;
        schedule = new RunScheduler(Claim, Work, Finished, events.Changed, () => BeforeClaim?.Invoke());
        Merges = new(store, () => { events.Changed(); _ = Task.Run(Pump); }, providers,
            () => Active().Select(j => j.Id).ToArray(), runChecks, recommend);
    }

    private JObject? Claim()
    {
        var seats = providers();
        return store.Claim(seats) ?? store.ClaimBuild(seats) ?? store.ClaimDesign();
    }

    public Job? Find(string id) => schedule.Find(id);
    public ICollection<Job> Active() => schedule.Active();
    public void Start() => schedule.Start();
    public void Pump() => schedule.Pump();
    public Task Stop() => schedule.Stop();

    internal Action<JObject> Usage(string id, string stage, string? step = null, string? kind = null, Job? job = null) =>
        Recorder(id, stage, step, kind, job, store.RecordUsage, events.Usage);
}
