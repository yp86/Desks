namespace Desks;

// A provider receives only this turn's attachments, callbacks and tool endpoint.
// Streaming callbacks are forwarded while a request is still in flight.
internal sealed record Turn
{
    public Turn(JObject run, CancellationToken ct) { Run = run; Cancellation = ct; }
    public JObject Run { get; init; }
    public CancellationToken Cancellation { get; }
    public JObject Snapshot { get; init; } = new();
    public Store? Store { get; init; }
    public JArray Files { get; init; } = [];
    public Func<JArray>? RestoreFiles { get; init; }
    public Action? OnPromptAccepted { get; init; }
    public Action<Steer?>? OnControl { get; init; }
    public Action<string?>? OnRetry { get; init; }
    public Action<int>? OnSpawn { get; init; }
    public Action<string>? OnSession { get; init; }
    public Action<JObject>? OnActivity { get; init; }
    public Action<string>? OnProgress { get; init; }
    public Action<JObject>? OnSkill { get; init; }
    public Action<JObject>? OnUsage { get; init; }
    public Action<JObject>? OnContext { get; init; }
    public Action<JObject>? OnOutput { get; init; }
    public ISet<string> ObservedTools { get; init; } = new HashSet<string>();
}

internal delegate Task<Task?> Steer(string text, JArray files, string entryId);
internal delegate Task<JObject> ExecuteTurn(Turn turn);
internal delegate Task VerifyBoundary(string folder, string root, JObject files, CancellationToken ct,
    string[] storage, string? processGroup);
internal delegate Task<JObject> RunCommand(string folder, string[] argv, CancellationToken ct,
    string? processGroup, string? temporaryDirectory);

internal sealed record BuildEnvironment(ExecuteTurn Execute, VerifyBoundary VerifyBoundary, RunCommand RunCommand,
    Action<string>? BeforeWrite = null);
