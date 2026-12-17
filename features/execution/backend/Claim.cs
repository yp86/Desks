namespace Desks;

internal sealed partial class Store
{
    private static string MergeBusy(string alias) => $"""
        EXISTS(SELECT 1 FROM mergeLocks ml
          WHERE folders_overlap(ml.folder,{alias}.folder) AND ml.helperDesk IS NOT {alias}.deskId)
        """;
    private static string FlowReady(string alias) => $"""
        NOT EXISTS(SELECT 1 FROM taskFlowRuns f WHERE f.currentRunId={alias}.id AND NOT f.stopped
          AND {alias}.provider IN (SELECT value FROM json_each(?)))
        """;
    private static string Offline(JObject? providers) => Json(Providers.Where(p => !providers.Child(p).Flag("available")));
    private long DecisionVersion(string id) => One("SELECT coalesce(max(version),0) n FROM decisions WHERE projectId=?", id).Long("n");

    // Ordinary reviews can overlap a running writer. Keep uncertain exits and build leases exclusive.
    public JObject? Claim(JObject? providers = null) => Tx(() =>
    {
        string offline = Offline(providers);
        var run = One($"""
            SELECT r.* FROM runs r WHERE r.status='queued' AND NOT {MergeBusy("r")}
            AND {FlowReady("r")} AND (r.purpose NOT IN ('implement','projectReview') OR (
              NOT EXISTS (
                SELECT 1 FROM runs w WHERE w.status IN ('running','uncertain') AND w.purpose IN ('implement','projectReview')
                AND folders_overlap(w.folder,r.folder)
                AND ((r.purpose='implement' AND w.purpose='implement')
                  OR (w.status='uncertain' AND w.purpose<>r.purpose))
              ) AND NOT EXISTS (
                SELECT 1 FROM buildRuns b JOIN runs br ON br.id=b.runId
                WHERE br.status IN ('running','uncertain') AND folders_overlap(br.folder,r.folder) AND (json_extract(b.state,'$.lease') OR
                  (NOT {MergeBusy("br")} AND json_extract(b.state,'$.phase') IN ('implement','review','plan','checkPlan')
                  AND (coalesce(json_extract(b.state,'$.queuedAt'),br.createdAt),br.rowid)<(r.createdAt,r.rowid)))
              )
            )) ORDER BY r.rowid LIMIT 1
            """, offline);
        if (run == null) return null;
        string desk = run.Str("deskId"), provider = run.Str("provider");
        var seat = run.Flag("independentReview") ? Obj(new { cursor = 0, decisionVersion = 0 }) :
            One("SELECT * FROM seats WHERE deskId=? AND provider=?", desk, provider).Require(InvalidSeat);
        long through = One("SELECT coalesce(max(seq),0) n FROM entries WHERE deskId=?", desk).Long("n");
        var modelSettings = TryParse(run.Text("modelSnapshot")) as JObject;
        bool auto = run.Text("purpose") == "auto";
        var classification = auto && modelSettings != null ? modelSettings.Child("auto") ??
            Obj(new { model = modelSettings.Text("legacyModel"), effort = "low" }) : null;
        bool useCliModelDefault = auto ? modelSettings.Child("auto").Text("model") == "" :
            modelSettings.ArrayOf("cliDefaults").Any(kind => kind.StringValue() == run.Text("modelKind"));
        string model = classification.Text("model") ?? run.Str("model");
        if (model.Length == 0 && !useCliModelDefault) model = providers.Child(provider).Str("defaultModel");
        var previous = seat.Flag("sessionId") && !auto ? One("""
            SELECT model,contextPercent FROM runs WHERE deskId=? AND provider=? AND sessionId=? AND id<>? AND purpose<>'auto'
            ORDER BY rowid DESC LIMIT 1
            """, desk, provider, seat["sessionId"], run["id"]) : null;
        Exec("""
            UPDATE runs SET status='running',model=?,effort=?,cursor=?,throughSeq=?,seenDecisionVersion=?,decisionVersion=?,
              sessionId=?,contextPercent=?,updatedAt=? WHERE id=?
            """, model, classification.Text("effort") ?? run.Text("effort"), seat["cursor"], through, seat["decisionVersion"],
            DecisionVersion(run.Str("projectId")), seat["sessionId"], previous.Text("model") == model ? previous!["contextPercent"] : null,
            Now(), run["id"]);
        return Run(run.Text("id")).Assign(new { modelSettings, useCliModelDefault, seenContextHashes = TryParse(seat.Text("contextHashes")) });
    });

    public JObject? RunIdentity(string runId) => One("SELECT id,projectId FROM runs WHERE id=?", runId);
    public void Session(string runId, string id) =>
        Exec("UPDATE runs SET sessionId=? WHERE id=? AND status='running'", Required(id, "세션 ID", 256), runId);
    public void ContextPercent(string runId, double? percent) =>
        Exec("UPDATE runs SET contextPercent=? WHERE id=? AND status='running'", percent, runId);
    public void Spawned(string runId, long pid)
    {
        if (pid is <= 0 or > 9007199254740991L) throw new DeskError("실행 프로세스를 확인해 주세요.");
        Exec("UPDATE runs SET pid=? WHERE id=? AND status='running'", pid, runId);
    }

    public string WorkerGroup(string id)
    {
        if (string.IsNullOrWhiteSpace(id) || id is "." or ".." || id.IndexOfAny(['/', '\\', ':']) >= 0)
            throw new DeskError("실행 프로세스를 확인해 주세요.");
        return Path.Join(WorkerRoot, id);
    }

    internal static void RetireProcesses(string group)
    {
        if (!OperatingSystem.IsWindows()) return;
        try
        {
            if (new DirectoryInfo(group).LinkTarget != null) throw new IOException();
            foreach (var file in Directory.EnumerateFiles(group, "*.permit")) File.Delete(file);
        }
        catch (DirectoryNotFoundException) { }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new DeskError("이전 실행과 자식 프로세스의 종료를 확인하고 있어요. 잠시 후 다시 확인해 주세요.", "holdsLease");
        }
    }
}
