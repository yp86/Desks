namespace Desks;

// Machine-specific operations are provided at composition time. A disconnected
// service set is useful on offline machines and never launches an AI process.
internal sealed partial record Services
{
    private static Inventory Catalog(string language) =>
        new(language, (provider, locale, signal) => Installed.Find(provider, locale, ct: signal));

    static partial void ConfigureConnector(ref RequestConnector? connector);

    internal static RequestConnector? ConfiguredConnector()
    {
        RequestConnector? connector = null;
        ConfigureConnector(ref connector);
        return connector;
    }

    public static Services Local(bool offline = false)
    {
        var local = new Services
        {
            Reveal = WindowsShell.Reveal, Picker = WindowsShell.Pick,
            OpenMarkdown = WindowsShell.Open, RunExecutable = WindowsShell.StartProgram
        };
        if (offline) return local;
        return local with
        {
            Connector = ConfiguredConnector(),
            Execute = turn => ProviderRunner.Execute(turn),
            Classify = (data, ct, usage) => ProviderRunner.Classify(data, ct, usage),
            Summarize = (data, ct, usage) => ProviderRunner.Summarize(data, ct, usage),
            MergeRecommend = (input, ct, usage) => MergeChecks.Recommend(input, ProviderRunner.Query, ct, usage),
            Prepare = Updates.Prepare, Probe = Discovery.Probe, Usage = Limits.Read,
            Inventory = (folder, language, ct) => Catalog(language).Read(folder, ct),
            Suggest = async (provider, folder, language, ct) => await Catalog(language).Suggestions(provider, folder, ct)
        };
    }

    private static DeskError Disconnected => new("AI의 CLI 연결을 확인해 주세요.");
    public RequestConnector? Connector { get; init; }
    public SchedulePoll Schedule { get; init; } = (ms, tick) => new Timer(state => _ = tick(), null, ms, Timeout.Infinite);
    public Func<CancellationToken, Task<JArray>>? Prepare { get; init; }
    public Func<CancellationToken, Task<JObject>> Probe { get; init; } = _ => Task.FromResult(Obj(new
    {
        codex = new { available = false }, claude = new { available = false }
    }));
    public ReadInventory Inventory { get; init; } = (_, _, _) => throw Disconnected;
    public SuggestSkills Suggest { get; init; } = (_, _, _, _) => throw Disconnected;
    public ExecuteTurn Execute { get; init; } = _ => throw Disconnected;
    public Classify Classify { get; init; } = (_, _, _) => throw Disconnected;
    public Classify Summarize { get; init; } = (_, _, _) => throw Disconnected;
    public RunBuild Build { get; init; } = (store, turn, execute) =>
        new BuildRunner(store, turn, new(execute, Sandbox.Verify, Sandbox.Run), store.BuildDir).Execute();
    public RunMergeChecks MergeRun { get; init; } = (input, ct, update) => MergeChecks.Run(input.Str("folder"), input.Str("sha"),
        input.Rows("checks").ToList(), ct, update, input.Text("processGroup"));
    public RecommendMergeChecks MergeRecommend { get; init; } = (_, _, _) => throw Disconnected;
    public Func<string, CancellationToken, Task<JToken?>> Usage { get; init; } = (_, _) => Task.FromResult<JToken?>(null);
    public Func<string, bool, Task> Reveal { get; init; } = (_, _) => throw new DeskError("탐색기에서 파일 위치를 열 수 없어요.");
    public Func<string, string[], Task> OpenMarkdown { get; init; } = (_, _) => throw new DeskError("Windows 기본 앱으로 파일을 열 수 없어요.");
    public Func<string, Task> RunExecutable { get; init; } = _ => throw new DeskError("실행 파일을 시작할 수 없어요.");
    public Func<string, string?, bool, Task<string?>> Picker { get; init; } = (_, _, _) => Task.FromResult<string?>(null);
}
