namespace Desks;

internal sealed partial class Store
{
    private const string OrdinaryTask = "NOT EXISTS (SELECT 1 FROM workPatternAnalyses a WHERE a.taskId=t.id)";
    internal static DeskError PatternConflict => new("작업 방식이 변경됐어요. 최신 판을 확인한 뒤 다시 시도해 주세요.", "work_pattern_changed", 409);
    internal const int MinimumTasks = 30;
    private const string PatternItemsInvalid = "작업 방식 항목을 확인해 주세요.";

    private static JArray CleanPatternItems(JToken? raw, bool edited)
    {
        if (raw is not JArray items || items.Count > 50 || !edited && items.Count == 0) throw new DeskError(PatternItemsInvalid);
        var ids = new HashSet<string>();
        var result = new JArray();
        foreach (var value in items)
        {
            if (value is not JObject item) throw new DeskError(PatternItemsInvalid);
            string id = item["id"].Missing() ? Uid() : Required(item.Text("id"), "작업 방식 항목 ID", 100);
            var list = item["evidence"].Missing() ? new JArray() : item["evidence"];
            if (!ids.Add(id) || list is not JArray links || links.Count > 50 || !edited && links.Count == 0) throw new DeskError(PatternItemsInvalid);
            result.Add(Obj(new
            {
                id, text = Required(item.Text("text"), "작업 방식 문장", 1000),
                evidence = links.Select(e => new { entryId = Required(e.Text("entryId"), "근거 ID", 100), quote = Required(e.Text("quote"), "근거 인용", 2000) })
            }));
        }
        return result;
    }

    public JObject CreateWorkPatternAnalysis(JObject data) => Tx(() =>
    {
        string token = Required(data.Text("token"), "분석 요청 ID", 200), projectId = data.Str("projectId");
        var old = One("SELECT taskId,projectId FROM workPatternAnalyses WHERE token=?", token);
        if (old != null)
        {
            if (old.Text("projectId") != projectId) throw new DeskError("같은 요청 ID의 내용이 달라요.");
            return One("SELECT * FROM tasks WHERE id=?", old["taskId"]).Require("작업을 찾을 수 없어요.");
        }
        string requestId = PatternPrefix + token;
        if (One("SELECT 1 FROM runs WHERE requestId=?", requestId) != null) throw new DeskError(DuplicateInstruction);
        var task = InsertTask(Obj(new { projectId, name = "작업 방식 분석", followup = data.Pick("provider", "prompt").Assign(new { requestId }) }), null, "chat");
        Exec("INSERT INTO workPatternAnalyses(taskId,projectId,token) VALUES(?,?,?)", task["id"], projectId, token);
        return task;
    });

    private string? PatternLock(string id) => One("SELECT token FROM workPatternLocks WHERE projectId=?", id).Text("token");
    private JToken? LastPattern(string id) => One("SELECT max(version) v FROM workPatternVersions WHERE projectId=?", id)?["v"];

    public JObject WorkPatternStatus(string projectId) => Read(() =>
    {
        Project(projectId);
        long completed = One($"SELECT count(*) n FROM tasks t WHERE t.projectId=? AND t.done=1 AND {OrdinaryTask}", projectId).Long("n");
        var lockToken = PatternLock(projectId);
        return Obj(new
        {
            completed, required = MinimumTasks, eligible = completed >= MinimumTasks,
            latestVersion = LastPattern(projectId), editLocked = lockToken != null, lockToken
        });
    });

    public JObject? WorkPattern(string projectId, long? version = null) => Read(() =>
    {
        Project(projectId);
        var row = version == null ? One("SELECT * FROM workPatternVersions WHERE projectId=? ORDER BY version DESC LIMIT 1", projectId)
            : One("SELECT * FROM workPatternVersions WHERE projectId=? AND version=?", projectId, version);
        if (row == null) return null;
        row["items"] = Parse(row.Str("items"));
        foreach (var link in row.Rows("items").SelectMany(item => item.Rows("evidence")))
            link["deskId"] = One("SELECT deskId FROM entries WHERE id=?", link["entryId"]).Text("deskId");
        return row;
    });

    public bool LockWorkPattern(JObject data) => Tx(() =>
    {
        string id = data.Str("projectId"), token = Required(data.Text("token"), "분석 요청 ID", 256);
        Project(id);
        string? held = PatternLock(id);
        if (held != null && held != token) throw new DeskError("작업 방식 분석이 이미 진행 중이에요.");
        if (held == null) Exec("INSERT INTO workPatternLocks(projectId,token,lockedAt) VALUES(?,?,?)", id, token, Now());
        return true;
    });

    public bool UnlockWorkPattern(JObject data) =>
        Exec("DELETE FROM workPatternLocks WHERE projectId=? AND token=?", data["projectId"], data["token"]) != 0;

    public JObject SaveWorkPatternOutcome(JObject data) => Tx(() =>
    {
        string id = data.Str("projectId"), kind = data.Str("kind");
        if (kind is not ("registered" or "insufficient" or "overlap" or "failed" or "stopped")) throw new DeskError("작업 방식 결과의 종류를 확인해 주세요.");
        Project(id);
        Exec("INSERT OR REPLACE INTO workPatternOutcomes(projectId,token,kind,body,createdAt) VALUES(?,?,?,?,?)",
            id, Required(data.Text("token"), "분석 요청 ID", 256), kind, Json(data.Child("body") ?? new JObject()), Now());
        return WorkPatternOutcome(id)!;
    });

    public JObject? WorkPatternOutcome(string projectId)
    {
        var row = One("SELECT * FROM workPatternOutcomes WHERE projectId=?", projectId);
        return row == null ? null : ParseObject(row.Str("body")).Assign(row.Pick("projectId", "token", "kind", "createdAt"));
    }

    public JObject AddWorkPatternVersion(JObject data)
    {
        string project = data.Str("projectId"), source = data.Str("source");
        if (source is not ("initial" or "remeasure" or "user")) throw new DeskError("작업 방식 판의 출처를 확인해 주세요.");
        var clean = CleanPatternItems(data["items"], source == "user");
        return Tx(() =>
        {
            Project(project);
            string? held = PatternLock(project);
            long last = (long?)LastPattern(project) ?? 0;
            if (source == "user")
            {
                if (held != null) throw new DeskError("작업 방식을 분석하는 동안에는 패턴을 고칠 수 없어요.");
                if (last == 0) throw new DeskError("고칠 작업 방식이 아직 없어요.");
                if (data.Long("expectedVersion") != last) throw PatternConflict;
            }
            else
            {
                if (held == null || held != data.Text("token")) throw new DeskError("작업 방식 분석이 이미 끝났거나 중지됐어요.");
                if ((source == "initial") != (last == 0)) throw new DeskError(source == "initial" ? "이미 등록된 작업 방식이 있어요." : "다시 측정할 작업 방식이 아직 없어요.");
                Exec("DELETE FROM workPatternLocks WHERE projectId=?", project);
            }
            Exec("INSERT INTO workPatternVersions(projectId,version,source,items,createdAt) VALUES(?,?,?,?,?)", project, last + 1, source, Json(clean), Now());
            return WorkPattern(project, last + 1)!;
        });
    }
}
