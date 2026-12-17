namespace Desks;

internal sealed partial class WorktreeMerges
{
    private void Pause(JObject session, string root, JObject repo, Exception error)
    {
        session["conflictNeedsRefresh"] = true;
        Wait(session, root, repo);
        session["message"] = "중단된 합치기의 Git 상태를 다시 확인해 주세요. · " + Messages.Format(store.Language, Error(error));
        Save(session);
    }

    public async Task CheckHelper(string deskId)
    {
        if (store.ConflictHelper(deskId) is not { } helper) return;
        string key = helper.Str("repositoryId");
        var session = store.LatestMerge(key)!;
        string root = store.ProjectFolder(session.Text("projectId"));
        var repo = store.MergeRepository(session.Str("projectId"), key);
        try { await MergeGit.Conflict(root, repo, Preview(session)); }
        catch (Exception e)
        {
            var current = store.LatestMerge(key)!;
            if (current.Text("id") == session.Text("id") && current.Text("phase") == "conflict") Pause(current, root, repo, e);
            throw new DeskError(current.Str("message", StampError));
        }
        var active = store.LatestMerge(key);
        if (active.Text("id") != session.Text("id") || active.Flag("conflictNeedsRefresh")) throw new DeskError(active.Str("message", StampError));
    }

    private async Task<JObject> Handoff(JObject data, string root, JObject repo, JObject session)
    {
        if (!providers().Child(data.Str("provider")).Flag("available")) throw new DeskError("연결된 AI를 선택해 주세요.");
        bool conflict = session.Text("phase") == "conflict";
        if (conflict && session.Flag("conflictNeedsRefresh")) throw new DeskError(session.Str("message"));
        if (session.Text("helperDesk") is { } helper && store.MergeHelperBusy(helper)) return Obj(new { deskId = helper });
        if (conflict)
        {
            Wait(session, root, repo, false);
            await Reconcile(session, root, repo);
            if (session.Text("phase") != "conflict" || session.Flag("conflictNeedsRefresh") || session.ArrayOf("conflicts").Count == 0)
                throw new DeskError(session.Str("message"));
        }
        string detail = conflict ? string.Join('\n', session.Rows("conflicts").Select(c => c.Str("path"))) :
            string.Join('\n', session.Rows("results").Where(r => r.Text("status") != "passed")
                .Select(r => r.Str("name") + " " + (r.Flag("output") ? r.Str("output") : r.Str("status"))));
        string instruction = conflict ?
            "이 워크트리에서 아래 충돌을 확인하고 해결해 주세요. 파일을 해결한 뒤 스테이징하고 기본 폴더 반영은 Desks에 맡겨 주세요." :
            "병합 검증에서 다음 항목이 실패했어요. 이 워크트리에서 원인을 확인하고 수정해 주세요.";
        var task = store.AssistMerge(Obj(new { projectId = repo["projectId"], repositoryId = repo["id"],
            name = Messages.Format(store.Language, conflict ? "병합 충돌 해결" : "병합 검증 실패 수정"),
            followup = new { provider = data["provider"], requestId = "merge-task-" + data["requestId"],
                prompt = Messages.Format(store.Language, instruction) + "\n" + detail.Clip(28000) } }));
        session["helperDesk"] = task["id"];
        if (conflict)
        {
            session["externalEdits"] = true;
            Wait(session, root, repo);
        }
        Save(session);
        return Obj(new { deskId = task["id"] });
    }

    private async Task ConflictAction(JObject data, string root, JObject repo, JObject session)
    {
        string action = data.Str("action");
        if (session.Flag("conflictNeedsRefresh") && action != "refreshConflict") throw new DeskError(session.Str("message"));
        if (!session.Flag("conflictNeedsRefresh") && session.Text("helperDesk") is { } helper && store.MergeHelperBusy(helper))
            throw new DeskError("충돌 해결을 맡은 공책이 끝나면 다시 확인해 주세요.");
        Hold(session.Str("id"), root, repo);
        try
        {
            var preview = Preview(session);
            if (action == "abortConflict")
            {
                if (session.Flag("externalEdits")) throw new DeskError("다른 편집을 보존하려면 충돌 내용을 확인하고 해결해 주세요.");
                await MergeGit.Abort(root, repo, preview, session.Text("guard"));
                Finish(session, "ended", "워크트리에서 합치기를 취소했어요.");
                return;
            }
            if (action == "refreshConflict") { await Reconcile(session, root, repo); return; }
            JObject result;
            if (action == "resolve")
                result = await MergeGit.Resolve(root, repo, preview, data.With(new { guard = session["guard"] }));
            else
            {
                if (session["stagedFiles"] is not JArray || session.ArrayOf("conflicts").Count > 0 ||
                    !data.Flag("guard") || data.Text("guard") != session.Text("guard")) throw new DeskError(StampError);
                result = await MergeGit.Finish(root, repo, preview, data.Text("guard"), session.Text("indexDigest"));
            }
            After(session, result, root, repo);
        }
        catch
        {
            if (session.Text("phase") == "conflict") Wait(session, root, repo);
            throw;
        }
    }

    private void After(JObject s, JObject result, string root, JObject repo)
    {
        foreach (string key in new[] { "conflictNeedsRefresh", "stagedFiles", "indexDigest", "additionalStagedFiles" }) s.Remove(key);
        s.Assign(result.Pick("head", "guard", "conflicts", "stagedFiles", "indexDigest"));
        if (result.Flag("guard"))
        {
            s["phase"] = "conflict";
            s["message"] = result.ArrayOf("conflicts").Count > 0 ? "워크트리에서 충돌을 해결해 주세요." : "병합 커밋에 포함될 파일을 확인해 주세요.";
            var paths = s.Strings("conflictPaths").Union(result.Rows("conflicts").Select(f => f.Str("path"))).ToList();
            s["conflictPaths"] = new JArray(paths);
            if (result.Flag("stagedFiles")) s["additionalStagedFiles"] =
                new JArray(result.Strings("stagedFiles").Except(paths.Concat(result.Strings("incomingFiles"))));
            Wait(s, root, repo);
        }
        else
        {
            store.RestoreMerge(s.Str("id"), root, repo);
            s.Assign(new { phase = "select", message = "합친 커밋을 검증할 항목을 선택해 주세요." });
        }
        Save(s);
    }
}
