namespace Desks;

internal sealed partial class WorktreeMerges
{
    private static bool Legacy(JObject row) => !row.Flag("caseEvidenceVersion") &&
        (row.Text("status") == "failed" && row.Flag("testName") && Equal(row["exitCode"], 0) ||
        row.Text("status") == "passed" && !row.Flag("testName") && MergeTemplate.HasNameFilter(row.Strings("argv").ToArray()));

    private static bool ChangedBranch(JObject? current, JObject? original) =>
        current.Text("branch") != original.Text("branch") || current.Text("checkoutToken") != original.Text("checkoutToken");

    internal static JObject? Invalidation(JObject s, JObject overview)
    {
        if (s.Text("phase") is not ("select" or "failed" or "ready" or "running")) return null;
        var main = overview.Child("base");
        var tree = overview.Child("tree");
        var preview = Preview(s);
        string? message = null;
        if (ChangedBranch(main, preview.Child("base")) || ChangedBranch(tree, preview.Child("tree")))
            message = "브랜치가 바뀌어 이번 반영을 종료했어요. 새로 시작해 주세요.";
        else if (main.Text("head") != preview.Child("base").Text("head")) message = "기본 폴더에 새 커밋이 있어요. 최신 변경으로 다시 합쳐 주세요.";
        else if (tree.Text("head") != s.Text("head") || tree.ArrayOf("dirty").Count > 0 || tree.Flag("operation"))
            message = "워크트리 변경을 확인하고 다시 검증해 주세요.";
        if (message != null) return Obj(new { phase = "stale", message });
        if (s.Text("phase") != "ready" || !s.Rows("results").Any(Legacy)) return null;
        message = "이전 검증에서 지정한 테스트의 실행 여부를 확인할 수 없어요. 항목을 다시 검증해 주세요.";
        var results = s.Rows("results").Select(row =>
            Legacy(row) ? row.With(new { status = "unverified", output = message }) : row);
        return Obj(new { phase = "failed", message, results });
    }

    internal static bool AppliedCommit(JObject session, JObject main) =>
        main.Text("head") == session.Text("head") && !ChangedBranch(main, Preview(session).Child("base"));

    private bool Invalidate(JObject s, JObject overview)
    {
        if (Invalidation(s, overview) is not { } change) return false;
        if (change.ContainsKey("results")) s["results"] = change["results"];
        Finish(s, change.Str("phase"), change.Str("message"));
        return true;
    }

    internal static void MissingConflict(Exception error, Action cancelHelper, Action finish, Action pause)
    {
        if (error is not DeskError { Code: "merge_not_active" }) { pause(); return; }
        cancelHelper();
        finish();
    }

    private void CancelHelper(JObject session)
    {
        if (session.Text("helperDesk") is { } desk)
            foreach (var job in store.MergeQueued(desk)) store.Cancel(Obj(new { runId = job["id"] }));
    }

    private async Task Reconcile(JObject s, string root, JObject repo, Exception? error = null)
    {
        if (s.Text("phase") == "applying")
        {
            JObject? live = null;
            try { live = await MergeGit.Overview(root, repo); }
            catch (Exception e) { error ??= e; }
            if (live != null)
            {
                var main = live.Child("base")!;
                if (AppliedCommit(s, main))
                {
                    s.Assign(new { remaining = main["dirty"], completedAt = Now() });
                    Finish(s, "applied", "검증한 커밋의 반영을 확인했어요.");
                    return;
                }
                s["phase"] = "ready";
                if (Invalidate(s, live)) return;
            }
            Finish(s, "ready", Error(error));
            return;
        }
        JObject? result = null;
        try { result = await MergeGit.Conflict(root, repo, Preview(s)); }
        catch (Exception conflict)
        {
            error ??= conflict;
            try
            {
                if (await MergeGit.RecoveredHead(root, repo, Preview(s)) is { } head)
                    result = Obj(new { head, guard = (string?)null, conflicts = new JArray() });
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or DeskError or ArgumentException) { }
            if (result == null && s.Text("phase") == "conflict")
            {
                MissingConflict(conflict, () => CancelHelper(s),
                    () => Finish(s, "ended", "이 워크트리에서 이번 합치기를 찾을 수 없어 종료했어요. " + Error(conflict)),
                    () => Pause(s, root, repo, conflict));
                return;
            }
        }
        if (result == null) { Finish(s, "ended", Error(error)); return; }
        if (result.Flag("guard") && s.Text("guard") != result.Text("guard")) s["externalEdits"] = true;
        if (!result.Flag("guard") && s.Text("phase") == "conflict") CancelHelper(s);
        After(s, result, root, repo);
    }

    public async Task Recover()
    {
        foreach (var row in store.InterruptedMerges())
        {
            var s = store.LatestMerge(row.Str("repositoryId"))!;
            var repo = store.MergeRepository(s.Str("projectId"), s.Str("repositoryId"));
            string root = store.ProjectFolder(s.Text("projectId")), phase = s.Str("phase");
            if (phase is "select" or "running") store.RestoreMerge(s.Str("id"), root, repo);
            switch (phase)
            {
                case "running": Track(s.Str("id"), ct => RecoverStopped(s, ct)); break;
                case "merging" or "applying":
                    await Reconcile(s, root, repo, new DeskError("중단된 합치기의 Git 상태를 다시 확인해 주세요."));
                    break;
                case "conflict":
                    Wait(s, root, repo, false);
                    await Reconcile(s, root, repo);
                    break;
                case "select":
                    try { Invalidate(s, await MergeGit.Overview(root, repo)); }
                    catch (Exception e) { Finish(s, "ended", Error(e)); }
                    break;
            }
        }
        store.ReleaseOrphanMerges();
    }

    internal static bool RetireAttempt(JObject s, string group, Action<string> retire)
    {
        try { retire(group); }
        catch (DeskError e) when (e.Code == "holdsLease")
        {
            s["message"] = Error(e);
            return false;
        }
        if (s.Rows("attempts").LastOrDefault() is { } attempt)
        {
            attempt["finishedAt"] = Now();
            foreach (var row in attempt.Rows("results").Where(r => r.Text("status") == "running")) row["status"] = "stopped";
            s["results"] = attempt["results"];
        }
        return true;
    }

    private async Task RecoverStopped(JObject s, CancellationToken ct)
    {
        while (!RetireAttempt(s, store.WorkerGroup(s.Str("id")), group => Store.RetireProcesses(group)))
        {
            Save(s);
            if (ct.IsCancellationRequested) return;
            await Task.Delay(2000, ct);
        }
        Finish(s, "failed", "Desks가 종료되어 검증이 중단됐어요. 다시 검증해 주세요.");
    }
}
