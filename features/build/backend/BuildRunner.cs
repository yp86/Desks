using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class BuildRunner
{
    private readonly Store store;
    private readonly Turn turn;
    private readonly BuildEnvironment environment;
    private readonly CancellationToken ct;
    private readonly string id, root, dir, language, stage, sessionKey;
    private readonly bool planning;
    private readonly JObject run, a, s, unit;
    private readonly JObject ctx = new();
    private readonly List<JObject> folders, notebooks;
    private readonly JArray references;
    private readonly JObject? delivery, previous;
    private readonly string folderPrompt, folderHash;
    private readonly HashSet<string> observed = [];
    private readonly List<JObject> evidence = [];
    private readonly List<string> storage = [];
    private List<string> unavailable = [], deleted = [], outside = [], protectedPaths = [];
    private string? unavailableHash;
    private JObject? version;
    private JObject archive = new(), baseline = new(), expected = new(), input = new(), source = new();
    private string work = "", sandbox = "";
    private Exception? commandBoundaryError;

    public BuildRunner(Store store, Turn turn, BuildEnvironment environment, string directory)
    {
        this.store = store;
        this.turn = turn;
        this.environment = environment;
        ct = turn.Cancellation;
        run = turn.Run;
        id = run.Str("id");
        a = run.Child("build").Require("구현 시도를 확인해 주세요.");
        stage = a.Str("stage");
        planning = stage is "plan" or "checkPlan";
        language = store.Language;
        run["language"] = language;
        if (run.Text("processGroup") is { } group) Store.RetireProcesses(group);
        s = store.BuildState(id);
        unit = s.At("units", s.Int("unit"));
        root = FileIdentity.Get(store.RunFolder(id)).Actual;
        if (!FileNames.Comparer.Equals(root, run.Text("folder"))) throw new DeskError("등록한 프로젝트 폴더의 실제 경로가 바뀌었어요.");
        directory = Path.GetFullPath(directory);
        dir = Path.Join(FileIdentity.Get(Path.GetDirectoryName(directory)!).Actual, Path.GetFileName(directory));
        if (FileNames.Contains(root, dir) || FileNames.Contains(dir, root))
            throw new DeskError("공책 데이터와 원본 프로젝트가 겹쳐 작업본을 분리할 수 없어요.");
        Directory.CreateDirectory(dir);
        if (!FileIdentity.Get(dir).At(dir)) throw new DeskError("공책 보관 폴더의 경로를 확인해 주세요.");
        references = (JArray)s.ArrayOf("references").DeepClone();
        if (s.Flag("parentRun") && run.Flag("refId")) references.AddFirst(Obj(new { id = run["refId"], purpose = "이어서 검토하는 이전 구현 결과" }));
        folders = store.ProjectReferenceFolders(run.Str("projectId"));
        notebooks = store.NotebookReferencesFor(run, s.ArrayOf("notebookReferenceEntryIds"));
        sessionKey = (planning ? "plan" : "unit-" + s.Int("unit")) + "-" + a.Str("provider");
        previous = s.Child("sessions").Child(sessionKey);
        delivery = previous.Child("delivery");
        folderPrompt = SourceMaterial.Folders(folders);
        folderHash = Archive.Digest(folderPrompt);
        storage.Add(Path.Join(dir, "fingerprint.key"));
    }

    private string Message(string value, object? args = null) => Messages.Format(language, value, args);
    private JObject Get(string key) => store.BuildRecord(id, key).Child("body").Require("이 공책의 구현 기록을 찾지 못했어요.");
    private string Save(string kind, object body, Func<string, JObject, object>? patch = null) =>
        store.Checkpoint(run, (key, state) => patch == null ? new() : Obj(patch(key!, state)), kind, body)!;
    private void Patch(object values) => store.BuildCheckpoint(run, Obj(values));
    private bool DecisionsChanged() => store.DecisionsAt(run.Str("projectId"), long.MaxValue).Any(d => d.Long("version") > s.Long("decisionVersion"));
    private JObject CurrentFiles => archive.Child("files")!;
    private JObject BaselineFiles => baseline.Child("files")!;
    private JObject ExpectedFiles => expected.Child("files")!;
    private JObject InputFiles => input.Child("files")!;
    private Task Verify(string folder) => environment.VerifyBoundary(folder, root, CurrentFiles, ct, [.. storage], run.Text("processGroup"));
    private static JObject Overlay(JObject original, JObject other, IEnumerable<string> paths)
    {
        var next = Obj(original);
        foreach (var path in paths) next[path] = other[path];
        return next;
    }

    public async Task<JObject> Execute()
    {
        ct.ThrowIfCancellationRequested();
        Context();
        sandbox = Path.Join(dir, "attempt-" + Uid());
        Directory.CreateDirectory(sandbox);
        try
        {
            if (planning) await PlanInputs();
            else
            {
                await LoadWorkspace();
                if (stage == "implement" && await ImplementationInputs() is { } early) return early;
                if (stage == "review")
                {
                    if (Drift(null) is { } changed) return changed;
                    ReviewContext();
                }
            }
            return await Request();
        }
        finally { await CleanCopy(dir, sandbox); }
    }

    internal static async Task CleanCopy(string dir, string target)
    {
        if (!FileNames.Contains(dir, target) || FileNames.Comparer.Equals(dir, target)) throw new IOException("작업본 폴더를 확인해 주세요.");
        for (int i = 0; i <= 10; i++)
        {
            try
            {
                if (!Directory.Exists(target) || !FileIdentity.Get(target).At(target)) return;
                Directory.Delete(target, true);
                return;
            }
            catch (Exception e) when (i < 10 && e is IOException or UnauthorizedAccessException)
            {
                // Antivirus and the sandbox broker can retain a directory handle
                // briefly after the last job process has exited.
                await Task.Delay((i + 1) * 100);
            }
        }
    }
}
