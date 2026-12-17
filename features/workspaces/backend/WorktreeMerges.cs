namespace Desks;

internal delegate Task<JObject> RunMergeChecks(JObject input, CancellationToken ct, Func<JArray, Task> update);
internal delegate Task<JObject> RecommendMergeChecks(JObject input, CancellationToken ct, Action<JObject> usage);

internal sealed partial class WorktreeMerges(Store store, Action notify, Func<JObject> providers, Func<string[]> activeJobs,
    RunMergeChecks run, RecommendMergeChecks recommend) : IAsyncDisposable
{
    private const string StampError = "다른 창에서 합치기 상태를 변경했어요. 최신 화면에서 다시 확인해 주세요.";
    private readonly object gate = new();
    private readonly CancellationTokenSource stop = new();
    private sealed record Pending(string Fingerprint, Task<object> Result);
    private sealed record Check(CancellationTokenSource Stop, Task Done);
    private readonly Dictionary<string, Pending> pending = [];
    private readonly Dictionary<string, Check> checks = [];
    private static bool Terminal(string phase) => phase is "ended" or "applied" or "stale";
    private static string Identity(JObject row) => Json(row["argv"]);
    private static string Error(Exception? error) => (error?.Message ?? "중단된 합치기의 Git 상태를 다시 확인해 주세요.").Clip(3000);
    private static JObject Preview(JObject session) => session.Child("preview")!;
    private static bool Matches(JObject s, JObject data) => Equal(s["id"], data["sessionId"]) && Equal(s["stamp"], data["stamp"]);

    public bool Command(JObject data)
    {
        lock (gate)
        {
            string project = data.Str("projectId");
            store.ProjectFolder(project);
            if (data.Text("action") is not ("save" or "remove")) throw new DeskError("검증 명령 동작을 확인해 주세요.");
            var existing = data.Flag("id") ? store.MergeCommands(project).Find(c => Equal(c["id"], data["id"])) : null;
            if (data.Flag("id") && existing == null) throw new DeskError("이 프로젝트의 검증 명령을 선택해 주세요.");
            if (existing != null && data.Flag("version") && !Equal(existing["version"], data["version"])) throw new DeskError(StampError);
            if (data.Text("action") == "remove")
            {
                if (existing == null) throw new DeskError("삭제할 검증 명령을 선택해 주세요.");
                store.RemoveMergeCommand(project, data.Str("id"));
            }
            else store.SaveMergeCommand(project, MergeTemplate.Normalize(data).Assign(new { id = existing.Text("id") ?? Uid(), version = Uid() }));
            return true;
        }
    }

    private void Save(JObject session)
    {
        store.SaveMerge(session);
        notify();
    }

    private void Finish(JObject s, string phase, string message)
    {
        s.Assign(new { phase, message });
        store.FinishMerge(s);
        notify();
    }

    private void Hold(string owner, string root, JObject repo) => store.HoldMerge(owner, root, repo, activeJobs().Distinct());
    private void Wait(JObject s, string root, JObject repo, bool allowHelper = true) =>
        store.WaitForConflict(s, root, repo, allowHelper && !s.Flag("conflictNeedsRefresh"));

    public async Task<JObject> View(string projectId, string repositoryId)
    {
        var repo = store.MergeRepository(projectId, repositoryId);
        string root = store.ProjectFolder(projectId);
        var initial = store.LatestMerge(repositoryId);
        JObject? overview = null;
        string? error = null;
        try { overview = await MergeGit.Overview(root, repo); }
        catch (Exception e) { error = Error(e); }
        lock (gate)
        {
            var current = store.LatestMerge(repositoryId);
            if (overview != null && current != null && current.Text("id") == initial.Text("id") && current.Long("stamp") == initial.Long("stamp")
                && !pending.ContainsKey(repositoryId) && !checks.ContainsKey(current.Str("id"))) Invalidate(current, overview);
            var response = Obj(new { overview, session = current,
                blockers = store.MergeBlockers(root, repo, current.Text("id"), activeJobs().Distinct()), commands = store.MergeCommands(projectId) });
            if (error != null) response["error"] = error;
            return response;
        }
    }

    public async Task<JObject> Diff(JObject data)
    {
        string project = data.Str("projectId");
        string diff = await MergeGit.FileDiff(store.ProjectFolder(project), store.MergeRepository(project, data.Str("repositoryId")), data);
        return Obj(new { diff });
    }

    public Task<object> Action(JObject data)
    {
        string id = data.Str("requestId"), repository = data.Str("repositoryId"), project = data.Str("projectId");
        if (id.Length is 0 or > 160) throw new DeskError("합치기 요청 ID를 확인해 주세요.");
        string hash = Archive.Digest(Json(data));
        lock (gate)
        {
            stop.Token.ThrowIfCancellationRequested();
            if (store.MergeReceipt(id) is { } receipt)
            {
                if (receipt.Text("fingerprint") != hash) throw new DeskError("같은 요청 ID의 내용이 달라요.");
                return Task.FromResult<object>(Parse(receipt.Str("response")));
            }
            if (pending.TryGetValue(repository, out var busy))
            {
                if (busy.Fingerprint == hash) return busy.Result;
                throw new DeskError("이 워크트리의 진행 중인 요청이 끝난 뒤 다시 시도해 주세요.");
            }
            var repo = store.MergeRepository(project, repository);
            string root = store.ProjectFolder(project);
            var session = store.LatestMerge(repository);
            var task = Task.Run(async () =>
            {
                try
                {
                    var result = await Perform(data, root, repo, session);
                    store.SaveMergeReceipt(id, hash, result);
                    return result;
                }
                finally
                {
                    lock (gate) pending.Remove(repository);
                    notify();
                }
            });
            pending[repository] = new(hash, task);
            return task;
        }
    }

    private async Task<object> Perform(JObject data, string root, JObject repo, JObject? session)
    {
        string action = data.Str("action");
        if (action is "start" or "commit") return await Start(data, root, repo, session);
        if (session == null || session.Text("id") != data.Text("sessionId") || action != "stop" && !Matches(session, data))
            throw new DeskError(StampError);
        string phase = session.Str("phase"), id = session.Str("id");
        switch (action)
        {
            case "stop" when phase == "running":
                lock (gate) checks.GetValueOrDefault(id)?.Stop.Cancel();
                return true;
            case "end" when phase is not ("running" or "merging" or "applying" or "conflict") && !Terminal(phase):
                Finish(session, "ended", "이번 반영을 종료했어요. 워크트리의 커밋은 보존돼요.");
                return true;
            case "handoff" when phase is "conflict" or "failed":
                return await Handoff(data, root, repo, session);
            case "resolve" or "abortConflict" or "refreshConflict" or "finishConflict" when phase == "conflict":
                await ConflictAction(data, root, repo, session);
                return true;
            case "retry" when phase == "failed":
                Hold(id, root, repo);
                try { if (Invalidate(session, await MergeGit.Overview(root, repo))) return true; }
                catch { store.ReleaseMerge(id); throw; }
                Save(session.Assign(new { phase = "select", message = "검증할 항목을 다시 선택해 주세요." }));
                return true;
            case "recommend" or "verify" when phase == "select":
                if (Invalidate(session, await MergeGit.Overview(root, repo))) throw new DeskError(session.Str("message"));
                return await Select(data, root, repo, session);
            case "apply" when phase == "ready":
                await Apply(root, repo, session);
                return true;
            default: throw new DeskError("현재 단계에서 할 수 없는 합치기 동작이에요.");
        }
    }

    private async Task<bool> Start(JObject data, string root, JObject repo, JObject? session)
    {
        bool commit = data.Text("action") == "commit";
        bool beforeApply = session.Text("phase") == "ready" && commit && data.Text("side") == "base";
        if (beforeApply && !Matches(session!, data)) throw new DeskError(StampError);
        if (session != null && !Terminal(session.Str("phase")) && !beforeApply) throw new DeskError("진행 중인 합치기를 먼저 마무리해 주세요.");
        string owner = "prepare-" + Uid();
        Hold(owner, root, repo);
        try
        {
            if (commit)
            {
                var current = await MergeGit.Commit(root, repo, data);
                if (beforeApply) Invalidate(session!, current);
                return true;
            }
            var live = await MergeGit.Overview(root, repo);
            foreach (string side in new[] { "base", "tree" })
                if (data.Child(side) is not { } supplied || !Equal(supplied.Pick("token", "head", "branch"), live.Child(side)!.Pick("token", "head", "branch")))
                    throw new DeskError(StampError);
            if (live.ArrayOf("treeCommits").Count == 0) throw new DeskError("기본 폴더에 합칠 변경이 없어요.");
            JObject Copy(string key) => live.Child(key)!.Pick("branch", "head", "checkoutToken", "token");
            session = Obj(new { id = Uid(), projectId = repo["projectId"], repositoryId = repo["id"], phase = "merging", createdAt = Now(),
                preview = new { @base = Copy("base"), tree = Copy("tree") }, attempts = new JArray(), results = new JArray(),
                appliedFiles = new JArray(), conflictPaths = new JArray() });
            Save(session);
            store.TransferMerge(owner, session.Str("id"));
            try { After(session, await MergeGit.Start(root, repo, Preview(session)), root, repo); }
            catch (Exception e) { await Reconcile(session, root, repo, e); throw; }
            return true;
        }
        finally { store.ReleaseMerge(owner); }
    }

    private async Task Apply(string root, JObject repo, JObject session)
    {
        string id = session.Str("id");
        Hold(id, root, repo);
        try
        {
            var overview = await MergeGit.Overview(root, repo);
            if (Invalidate(session, overview)) throw new DeskError(session.Str("message"));
            Save(session.Assign(new { appliedFiles = overview["files"], phase = "applying" }));
            var applied = await MergeGit.Apply(root, repo, Preview(session), session.Str("head"));
            session.Assign(new { remaining = applied.Child("base")!["dirty"], completedAt = Now() });
            Finish(session, "applied", "검증한 커밋을 기본 폴더에 반영했어요.");
        }
        catch (Exception e)
        {
            if (session.Text("phase") == "applying")
            {
                await Reconcile(session, root, repo, e);
                if (session.Text("phase") == "applied") return;
            }
            throw;
        }
        finally { store.ReleaseMerge(id); }
    }

    public async ValueTask DisposeAsync()
    {
        await stop.CancelAsync();
        Task[] jobs;
        lock (gate)
        {
            foreach (var check in checks.Values) check.Stop.Cancel();
            jobs = [.. pending.Values.Select(j => j.Result), .. checks.Values.Select(j => j.Done)];
        }
        try { await Task.WhenAll(jobs); } catch { /* Failures are persisted and sent to callers. */ }
        stop.Dispose();
    }
}
