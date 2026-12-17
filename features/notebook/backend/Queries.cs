namespace Desks;

internal sealed partial class Store
{
    public string? ExportFolder => Setting("exportFolder");
    public void RememberExportFolder(string folder) => Set("exportFolder", folder);
    public JToken? RunPid(string runId) => One("SELECT pid FROM runs WHERE id=?", runId)?["pid"];

    public JObject ExportNotebookData(string deskId, string? entryId, JObject options) => Read(() =>
    {
        var task = One("""
            SELECT t.*,b.alias,coalesce(b.folder,p.folder) folder FROM tasks t
            JOIN projects p ON p.id=t.projectId LEFT JOIN repositories b ON b.id=t.repositoryId WHERE t.id=?
            """, deskId).Require("공책을 찾을 수 없어요.");
        var project = Project(task.Text("projectId"));
        var target = entryId == null ? null : One("SELECT runId FROM entries WHERE id=? AND deskId=? AND kind IN ('result','question')",
            entryId, deskId).Require("이 공책의 답변을 선택해 주세요.");
        var entries = All("""
            SELECT e.*,r.purpose,j.outcome,s.status delivery FROM entries e LEFT JOIN runs r ON r.id=e.runId
            LEFT JOIN supplements s ON s.entryId=e.id
            LEFT JOIN jointDesigns j ON j.runId=r.id WHERE e.deskId=? AND
            (e.kind IN ('request','supplement','answer','question','result') OR
             e.kind='activity' AND (e.activityType='progress' AND ? OR e.activityType IS NULL AND ?))
            AND (? IS NULL OR e.id=? OR e.runId=? AND (e.kind='activity' OR ? AND e.kind IN ('request','answer'))) ORDER BY e.seq
            """,
            deskId, options.Flag("progress"), options.Flag("activity"), entryId, entryId, target?["runId"], options.Flag("instruction"))
            .Select(row => EntryView(row, true));
        var questions = All("SELECT * FROM questions WHERE deskId=? AND (? IS NULL OR runId=?)", deskId, entryId, target?["runId"]).Select(QuestionView);
        List<JObject> steps = entryId != null ? [] : All("""
            SELECT s.* FROM designSteps s JOIN runs r ON r.id=s.runId WHERE r.deskId=? AND r.purpose<>'blindChoice' ORDER BY s.rowid
            """, deskId);
        foreach (var step in steps) step.Assign(new { question = TryParse(step.Text("question")), answers = TryParse(step.Text("answers")) });
        var attachments = All("SELECT id,entryId,name,mime FROM attachments WHERE deskId=? AND entryId IS NOT NULL ORDER BY position", deskId);
        task["goalItems"] = Token(NotebookGoals(task, Goals(task), ParentGoals(task)));
        return Obj(new { task, project, entries, questions, steps, attachments, references = ReferenceLinks(deskId), language = Language });
    });

    public JObject SearchNotebook(JObject data)
    {
        string projectId = data.Str("projectId");
        Project(projectId);
        var cursor = data["cursor"];
        var stage = cursor as JArray;
        var ids = data["deskIds"];
        if (stage != null && stage.Count != 3) throw new DeskError("요청 형식을 확인해 주세요.");
        var seq = stage == null ? (cursor.Missing() ? Token(9007199254740991L) : cursor) : stage[0];
        var order = stage?[1];
        static bool Valid(JToken? value) => value is { Type: JTokenType.Integer } && (double)value is >= 1 and <= 9007199254740991;
        if (data.Text("q") is not { } text || !Valid(seq) || stage != null && (!Valid(order) || stage[2].Type != JTokenType.String) ||
            !ids.Missing() && (ids is not JArray values || values.Any(v => v.Type != JTokenType.String)))
            throw new DeskError("요청 형식을 확인해 주세요.");
        string query = NotebookSearch.Normalize(text);
        if (query == "" || ids is JArray { Count: 0 }) return Obj(new { matches = new JArray(), nextCursor = (JToken?)null });
        string limit = ids.Missing() ? "" : "AND id IN (SELECT value FROM json_each(?))";
        List<object?> args = [projectId];
        if (!ids.Missing()) args.Add(Json(ids));
        args.AddRange([query, seq, order ?? 0, stage?[2] ?? "", Math.Min(220, query.Length + 100), 21]);
        var matches = All($"""
            WITH desks AS (
              SELECT id FROM tasks WHERE projectId=? {limit}
            ), records AS (
              SELECT e.deskId,e.id AS entryId,e.seq,e.author,e.kind,e.createdAt,b.body,
                NULL AS stepId,0 AS stepOrder,'' AS part,NULL AS runId,NULL AS stage,NULL AS provider,NULL AS round,NULL AS turn
              FROM entries e JOIN notebookSearchBodies b ON b.seq=e.seq WHERE e.deskId IN desks
              UNION ALL
              SELECT r.deskId,NULL,r.throughSeq,
                CASE WHEN b.part LIKE 'answer:%' THEN 'user' ELSE s.provider END,
                CASE WHEN b.part='text' THEN 'result' WHEN b.part LIKE 'answer:%' THEN 'answer' ELSE 'question' END,
                r.createdAt,b.body,s.id,s.rowid,b.part,r.id,s.stage,s.provider,s.round,s.turn
              FROM runs r JOIN designSteps s ON s.runId=r.id JOIN designSearchBodies b ON b.stepId=s.id
              WHERE r.deskId IN desks AND r.purpose<>'blindChoice'
            ), scoped AS (
              SELECT *,instr(lower(body),lower(?)) AS hit FROM records WHERE (seq,stepOrder,part)<(?,?,?)
            ) SELECT deskId,entryId,seq,author,kind,createdAt,stepId,stepOrder,part,runId,stage,provider,round,turn,
                substr(body,max(1,hit-45),?) AS snippet FROM scoped WHERE hit>0 ORDER BY seq DESC,stepOrder DESC,part DESC LIMIT ?
            """, args.ToArray());
        JToken? nextCursor = null;
        if (matches.Count > 20)
        {
            matches.RemoveAt(20);
            var last = matches[^1];
            nextCursor = last.Flag("stepId") ? new JArray(last["seq"]!, last["stepOrder"]!, last["part"]!) : last["seq"];
        }
        foreach (var match in matches)
        {
            match.Remove("stepOrder");
            if (!match.Flag("stepId"))
                foreach (string field in new[] { "stepId", "part", "runId", "stage", "provider", "round", "turn" }) match.Remove(field);
        }
        return Obj(new { matches, nextCursor });
    }
}
