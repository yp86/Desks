namespace Desks;

internal sealed partial class Store
{
    private const string BuildChain = """
        WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT json_extract(b.state,'$.parentRun')
          FROM buildRuns b JOIN chain ON chain.id=b.runId)
        """;

    private string RecordBuild(string runId, string kind, object body, string? id = null)
    {
        id ??= Uid();
        Exec("INSERT INTO buildRecords VALUES(?,?,?,?,?)", id, runId, kind, Json(body), Now());
        return id;
    }

    public JObject BuildRecord(string runId, string id)
    {
        var row = One(BuildChain + " SELECT kind,body,createdAt FROM buildRecords WHERE runId IN (SELECT id FROM chain) AND id=?", runId, id)
            .Require("이 공책의 구현 기록을 찾지 못했어요.");
        row["body"] = Parse(row.Str("body"));
        return row;
    }

    public List<JObject> BuildUserChecks(string runId, string version, string input)
    {
        var latest = new Dictionary<string, JObject>();
        foreach (var row in All(BuildChain + """
             SELECT id,body FROM buildRecords WHERE runId IN (SELECT id FROM chain) AND kind='userCheck'
              AND json_extract(body,'$.version')=? AND json_extract(body,'$.input')=? ORDER BY rowid
            """, runId, version, input))
        {
            var check = ParseObject(row.Str("body"));
            if (!Equal(check["explicitResult"], true)) check["pass"] = null;
            check["recordId"] = row["id"];
            latest[check.Str("criterion")] = check;
        }
        return latest.Values.ToList();
    }

    public JObject? BuildOwner(string runId) =>
        One("SELECT r.deskId FROM buildRuns b JOIN runs r ON r.id=b.runId WHERE b.runId=?", runId);

    private string? OwnerOf(string runId) =>
        One("SELECT t.owner FROM tasks t JOIN runs r ON r.deskId=t.id WHERE r.id=?", runId).Text("owner");

    public JArray BuildAttachmentIds(string id) =>
        BuildState(id)["attachmentIds"] as JArray ?? new JArray(All("""
            SELECT a.id FROM attachments a JOIN entries e ON e.id=a.entryId WHERE e.runId=? AND e.kind='request' ORDER BY a.position
            """, id).Select(a => a["id"]));

    private void QueueSummary(string runId, string desk, bool manual = false)
    {
        var setting = ModelSetting(desk, "codex", "buildSummary");
        Exec("""
            INSERT INTO buildSummaries(runId,status,model,effort,settingsScope) VALUES(?,'queued',?,?,?)
            ON CONFLICT(runId) DO UPDATE SET status='queued',model=excluded.model,effort=excluded.effort,settingsScope=excluded.settingsScope,error=NULL
            WHERE ? AND (status='failed' OR (status='ready' AND
              (model<>excluded.model OR effort<>excluded.effort OR json_extract(result,'$.title') IS NULL)))
            """, runId, setting.Text("model") ?? SummaryModel, setting.Text("effort") ?? SummaryEffort, setting != null ? "task" : "global", manual);
    }

    public bool GenerateBuildSummary(JObject data) => Tx(() =>
    {
        string id = data.Str("runId"), desk = data.Str("deskId");
        var build = One("SELECT r.deskId,json_extract(b.state,'$.phase') phase FROM buildRuns b JOIN runs r ON r.id=b.runId WHERE b.runId=?", id);
        if (build.Text("deskId") != desk || build.Text("phase") is not ("done" or "unresolved" or "cancelled"))
            throw new DeskError("이 공책에서 종료된 구현 합의를 선택해 주세요.");
        TaskOnDesk(desk);
        QueueSummary(id, desk, true);
        return true;
    });

    private static void ClearBuildQuestion(JObject s)
    {
        s["questionId"] = s["questionKind"] = s["mergeChoice"] = null;
        s.Remove("questions");
    }

    private static void Pause(JObject s, string phase, string message, string? resume = null)
    {
        ClearBuildQuestion(s);
        if (phase == "question") s["questionId"] = Uid();
        s.Assign(new { resume = resume ?? s.Text("phase"), phase, message, lease = ExecutionRules.NeedsWorkspace(s), attempt = (JObject?)null });
    }

    private void SaveBuild(string id, JObject s)
    {
        if (s.Text("phase") != "question") ClearBuildQuestion(s);
        s["stamp"] = Uid();
        string wait = Json(new object?[] { s["phase"], s["unit"], s["message"] });
        if (s.Text("waitKey") != wait)
        {
            s["waitKey"] = wait;
            s["attentionId"] = s["stamp"];
        }
        Exec("UPDATE buildRuns SET state=? WHERE runId=?", Json(s), id);
        if (s.Text("phase") == "done") QueueSummary(id, Run(id).Str("deskId"));
        Exec("UPDATE runs SET updatedAt=? WHERE id=?", Now(), id);
    }
}
