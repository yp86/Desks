namespace Desks;

// Persist every lock handoff on the same connection as the run queue.
// No transaction spans a Git operation, provider request or verification command.
internal sealed partial class Store
{
    internal JObject MergeRepository(string projectId, string id) =>
        One("SELECT * FROM repositories WHERE id=? AND projectId=? AND type='worktree' AND status='active'", id, projectId)
            .Require("프로젝트에 등록한 워크트리를 선택해 주세요.");

    internal List<JObject> MergeCommands(string projectId) =>
        All("SELECT definition FROM mergeCommands WHERE projectId=? ORDER BY rowid", projectId).Select(row =>
        {
            var command = ParseObject(row.Str("definition"));
            try { return command.Assign(MergeTemplate.Normalize(command)); }
            catch (DeskError e) { return command.Assign(new { manualOnly = true, registrationError = e.Message }); }
        }).ToList();

    internal void RemoveMergeCommand(string projectId, string id) =>
        Exec("DELETE FROM mergeCommands WHERE projectId=? AND id=?", projectId, id);

    internal void SaveMergeCommand(string projectId, JObject definition) =>
        Exec("INSERT INTO mergeCommands VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition WHERE projectId=excluded.projectId",
            definition["id"], projectId, Json(definition));

    internal JObject? LatestMerge(string repositoryId)
    {
        var row = One("SELECT * FROM worktreeMerges WHERE repositoryId=? ORDER BY rowid DESC LIMIT 1", repositoryId);
        return row == null ? null : ParseObject(row.Str("body")).Assign(row.Pick("id", "stamp", "phase"));
    }

    internal IEnumerable<JObject> MergeHistory(string repositoryId, string sha) =>
        All("SELECT body FROM worktreeMerges WHERE repositoryId=? AND json_extract(body,'$.head')=? ORDER BY rowid", repositoryId, sha)
            .Select(row => ParseObject(row.Str("body")));

    internal void SaveMerge(JObject session)
    {
        var body = Obj(session);
        body.Remove("id");
        body.Remove("phase");
        body.Remove("stamp");
        long stamp = session.Long("stamp") + 1;
        Exec("""
            INSERT INTO worktreeMerges(id,repositoryId,phase,stamp,body) VALUES(?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET phase=excluded.phase,stamp=excluded.stamp,body=excluded.body
            """, session["id"], session["repositoryId"], session["phase"], stamp, Json(body));
        session["stamp"] = stamp;
    }

    internal void ReleaseMerge(string id) => Exec("DELETE FROM mergeLocks WHERE owner=?", id);

    internal List<JObject> MergeBlockers(string root, JObject repo, string? owner, IEnumerable<string> ids) => Read(() =>
    {
        var jobs = All("""
            SELECT DISTINCT t.name,r.folder,r.deskId,b.alias FROM runs r
              JOIN tasks t ON t.id=r.deskId LEFT JOIN repositories b ON b.id=t.repositoryId
              LEFT JOIN buildRuns build ON build.runId=r.id
              WHERE (folders_overlap(r.folder,?) OR folders_overlap(r.folder,?))
              AND (r.id IN (SELECT value FROM json_each(?)) OR r.status='uncertain' OR
              (r.status='running' AND (r.purpose NOT IN ('agreedBuild','jointDesign','consensus','blindChoice') OR
                json_extract(build.state,'$.lease') OR EXISTS(SELECT 1 FROM designSteps d WHERE d.runId=r.id AND d.status='running'))))
            """, root, repo["folder"], Json(ids));
        foreach (var job in jobs.Where(j => j.Flag("alias"))) job["name"] = "[" + job["alias"] + "] " + job["name"];
        var locks = All("""
            SELECT DISTINCT b.name,b.alias,l.folder FROM mergeLocks l JOIN repositories b ON b.id=l.repositoryId
              WHERE l.owner<>? AND (folders_overlap(l.folder,?) OR folders_overlap(l.folder,?))
            """, owner ?? "", root, repo["folder"]);
        jobs.AddRange(locks.Select(l => Obj(new { name = "[" + l["alias"] + "] " + l["name"] + " · 합치기", folder = l["folder"] })));
        return jobs;
    });

    internal void HoldMerge(string owner, string root, JObject repo, IEnumerable<string> ids, string[]? folders = null) => Tx(() =>
    {
        var blocked = MergeBlockers(root, repo, owner, ids);
        if (blocked.Count != 0)
            throw new DeskError("진행 중인 작업이 끝나면 다시 확인해 주세요 · " + string.Join(", ", blocked.Select(b => b.Str("name"))));
        ReleaseMerge(owner);
        foreach (string folder in folders ?? [root, repo.Str("folder")])
            Exec("INSERT INTO mergeLocks(owner,folder,repositoryId) VALUES(?,?,?)", owner, folder, repo["id"]);
    });

    internal void WaitForConflict(JObject session, string root, JObject repo, bool allowHelper) => Tx(() =>
    {
        Exec("""
            INSERT INTO mergeLocks(owner,folder,repositoryId,helperDesk) VALUES(?,?,?,?)
            ON CONFLICT(owner,folder) DO UPDATE SET helperDesk=excluded.helperDesk
            """, session["id"], repo["folder"], repo["id"], allowHelper ? session.Text("helperDesk") : null);
        Exec("DELETE FROM mergeLocks WHERE owner=? AND folder=?", session["id"], root);
    });

    internal JObject AssistMerge(JObject data) => Tx(() => InsertTask(data, firstPurpose: "implement"));

    internal void FinishMerge(JObject session) => Tx(() =>
    {
        ReleaseMerge(session.Str("id"));
        SaveMerge(session);
    });

    internal JObject? ConflictHelper(string desk) =>
        One("SELECT m.repositoryId FROM mergeLocks l JOIN worktreeMerges m ON m.id=l.owner WHERE l.helperDesk=? AND m.phase='conflict'", desk);

    internal bool MergeHelperBusy(string desk) =>
        One("SELECT 1 FROM runs WHERE deskId=? AND status IN ('queued','running','uncertain')", desk) != null;

    internal List<JObject> MergeQueued(string desk) => All("SELECT id FROM runs WHERE deskId=? AND status='queued'", desk);
    internal JObject? MergeReceipt(string requestId) => One("SELECT * FROM mergeReceipts WHERE requestId=?", requestId);
    internal void SaveMergeReceipt(string requestId, string fingerprint, object? result) =>
        Exec("INSERT INTO mergeReceipts VALUES(?,?,?)", requestId, fingerprint, Json(result));

    internal void TransferMerge(string owner, string next) => Exec("UPDATE mergeLocks SET owner=? WHERE owner=?", next, owner);

    internal void RestoreMerge(string owner, string root, JObject repo) => Tx(() =>
    {
        foreach (var folder in new[] { root, repo.Str("folder") })
            Exec("INSERT OR IGNORE INTO mergeLocks(owner,folder,repositoryId) VALUES(?,?,?)", owner, folder, repo["id"]);
        Exec("UPDATE mergeLocks SET helperDesk=NULL WHERE owner=?", owner);
    });

    internal List<JObject> InterruptedMerges() => Tx(() =>
    {
        Exec("DELETE FROM mergeLocks WHERE owner LIKE 'prepare-%'");
        return All("SELECT repositoryId FROM worktreeMerges WHERE phase IN ('running','merging','applying','select','conflict')");
    });

    internal void ReleaseOrphanMerges() =>
        Exec("DELETE FROM mergeLocks WHERE owner NOT IN (SELECT id FROM worktreeMerges WHERE phase IN ('conflict','select','running','merging','applying'))");

    public JObject AddMergeState(JObject state) => Read(() =>
    {
        var summaries = All("""
            SELECT m.repositoryId,m.id,m.phase,m.stamp,json_extract(m.body,'$.message') message,json_extract(m.body,'$.head') head
              FROM worktreeMerges m WHERE m.rowid=(SELECT max(last.rowid) FROM worktreeMerges last WHERE last.repositoryId=m.repositoryId)
            """).ToDictionary(m => m.Str("repositoryId"));
        foreach (var project in state.Rows("projects"))
        {
            project["mergeCommands"] = new JArray(MergeCommands(project.Str("id")));
            foreach (var repo in project.Rows("repositories"))
                if (summaries.TryGetValue(repo.Str("id"), out var summary)) repo["merge"] = summary;
        }
        if (One("SELECT 1 FROM mergeLocks LIMIT 1") == null) return state;
        var queued = All($"""
            SELECT r.id FROM runs r WHERE (r.status='queued' OR
              (r.status='running' AND (r.purpose IN ('agreedBuild','jointDesign','consensus') OR
                r.purpose='blindChoice' AND EXISTS (SELECT 1 FROM designSteps s WHERE s.runId=r.id AND s.status='queued'))))
              AND {MergeBusy("r")}
            """).Select(row => row.Str("id")).ToHashSet();
        foreach (var run in state.Rows("runs").Where(r => queued.Contains(r.Str("id")))) run["mergeWait"] = "합치기가 끝나면 시작해요";
        return state;
    });
}
