namespace Desks;

internal sealed partial class Store
{
    public JObject? RequestSettings(string project)
    {
        Project(project);
        return One("""
            SELECT projectId,connectionId,scopeId,inboxId,statusFieldId,revision,refreshedAt,pollIntervalSeconds
            FROM requestSettings WHERE projectId=?
            """, project);
    }

    public JObject SaveRequestSettings(JObject data) => Tx(() =>
    {
        Exec("""
            INSERT INTO requestSettings(projectId,connectionId,scopeId,inboxId,statusFieldId,revision)
            VALUES(?,?,?,?,?,?) ON CONFLICT(projectId) DO UPDATE SET connectionId=excluded.connectionId,scopeId=excluded.scopeId,
              inboxId=excluded.inboxId,statusFieldId=excluded.statusFieldId,revision=excluded.revision,summaries='[]',refreshedAt=NULL
              WHERE connectionId<>excluded.connectionId OR scopeId<>excluded.scopeId OR inboxId<>excluded.inboxId OR statusFieldId<>excluded.statusFieldId
            """, data["projectId"], data["connectionId"], data["scopeId"], data["inboxId"], data["statusFieldId"], Uid());
        if (data.ContainsKey("pollIntervalSeconds"))
            Exec("UPDATE requestSettings SET pollIntervalSeconds=? WHERE projectId=?", data["pollIntervalSeconds"], data["projectId"]);
        return RequestSettings(data.Str("projectId"))!;
    });

    public void ClearRequestSettings(string project) => Exec("DELETE FROM requestSettings WHERE projectId=?", project);
    public JArray RequestSummaries(string project) =>
        TryParse(One("SELECT summaries FROM requestSettings WHERE projectId=?", project).Text("summaries")) as JArray ?? [];
    public void SaveRequestSummaries(string project, string revision, JArray rows) =>
        Exec("UPDATE requestSettings SET summaries=?,refreshedAt=? WHERE projectId=? AND revision=?", Json(rows), Now(), project, revision);
    public JObject? RequestLink(string project, string connection, JObject source) =>
        One("""
            SELECT l.*,t.repositoryId FROM requestLinks l JOIN tasks t ON t.id=l.taskId
              WHERE l.projectId=? AND l.connectionId=? AND l.scopeId=? AND l.requestId=?
            """, project, connection, source["scopeId"], source["requestId"]);
    public List<JObject> ConnectedProjects(string connection) =>
        All("SELECT projectId FROM requestSettings WHERE connectionId=?", connection);
    public List<JObject> LinkedTasks(string project, string? connection, string? scope) =>
        All("SELECT requestId,taskId FROM requestLinks WHERE projectId=? AND connectionId=? AND scopeId=?", project, connection, scope);
    public List<JObject> PendingIntakes(JObject settings) => All("""
        SELECT taskId FROM requestLinks WHERE projectId=? AND connectionId=? AND scopeId=? AND inboxId=? AND statusFieldId=? AND intakePending>0
        """, settings["projectId"], settings["connectionId"], settings["scopeId"], settings["inboxId"], settings["statusFieldId"]);
    public JObject? TaskProject(string id) => One("SELECT projectId FROM tasks WHERE id=?", id);

    private static object?[] SourceKeys(JObject t) =>
        [t["projectId"], t["connectionId"], t.Child("source")?["scopeId"], t.Child("source")?["requestId"]];

    public JObject RequestDraft(JObject target) =>
        One("SELECT optionId,body FROM requestDrafts WHERE projectId=? AND connectionId=? AND scopeId=? AND requestId=?", SourceKeys(target))
        ?? Obj(new { optionId = (string?)null, body = "" });

    public JObject SaveRequestDraft(JObject target, JObject changes)
    {
        lock (gate)
        {
            var draft = RequestDraft(target).Assign(changes.Pick("optionId", "body"));
            Exec("""
                INSERT INTO requestDrafts(projectId,connectionId,scopeId,requestId,optionId,body) VALUES(?,?,?,?,?,?)
                ON CONFLICT(projectId,connectionId,scopeId,requestId) DO UPDATE SET optionId=excluded.optionId,body=excluded.body
                """, [.. SourceKeys(target), draft["optionId"], draft["body"]]);
            return draft;
        }
    }

    public List<JObject> RequestPublications(JObject target, string? id = null)
    {
        var rows = All("""
            SELECT p.id,p.baseVersion,p.statusFieldId,p.baseline,p.createdAt,p.detailCode,
              o.kind,o.value,o.publishKey,o.expectedVersion,o.startedAt,o.retries,o.state,o.code,o.receipt
              FROM requestPublications p JOIN requestOperations o ON o.publicationId=p.id
              WHERE p.projectId=? AND p.connectionId=? AND p.scopeId=? AND p.requestId=? AND (? IS NULL OR p.id=?)
              ORDER BY p.rowid DESC,o.rowid
            """, [.. SourceKeys(target), id, id]);
        return rows.GroupBy(r => r.Str("id")).Select(group =>
        {
            var publication = group.First().Pick("id", "baseVersion", "statusFieldId", "baseline", "createdAt", "detailCode");
            var operations = new JObject();
            foreach (var row in group)
            {
                var op = row.Pick("kind", "value", "publishKey", "expectedVersion", "startedAt", "retries", "state", "code");
                op["receipt"] = TryParse(row.Text("receipt"));
                operations[row.Str("kind")] = op;
            }
            publication["operations"] = operations;
            return publication;
        }).ToList();
    }

    public string? RequestPublicationBlock(JObject target)
    {
        var row = One("""
            SELECT o.code FROM requestOperations o JOIN requestPublications p ON p.id=o.publicationId
            WHERE p.projectId=? AND p.connectionId=? AND p.scopeId=? AND p.requestId=?
            AND (o.state IN ('unknown','sending') OR o.code='publish_key_conflict') LIMIT 1
            """, SourceKeys(target));
        return row == null ? null : row.Text("code") == "publish_key_conflict" ? "publish_key_conflict" : "outcome_unknown";
    }

    public void CreateRequestPublication(JObject target, string id, string version, JObject selection, bool saveDraft = true) => Tx(() =>
    {
        Exec("""
            INSERT INTO requestPublications(id,projectId,connectionId,scopeId,requestId,statusFieldId,baseVersion,createdAt)
              VALUES(?,?,?,?,?,?,?,?)
            """, [id, .. SourceKeys(target), target["statusFieldId"], version, Now()]);
        foreach (var field in selection.Properties())
        {
            string? expected = field.Name == "reply" && selection.ContainsKey("status") ? null : version;
            Exec("INSERT INTO requestOperations(publicationId,kind,value,publishKey,expectedVersion) VALUES(?,?,?,?,?)",
                id, field.Name, field.Value, Uid(), expected);
        }
        if (!saveDraft) return;
        var draft = new JObject();
        if (selection.ContainsKey("status")) draft["optionId"] = selection["status"];
        if (selection.ContainsKey("reply")) draft["body"] = selection["reply"];
        SaveRequestDraft(target, draft);
    });

    public void StartRequestOperation(string id, string kind, string? expectedVersion) => Exec("""
        UPDATE requestOperations SET expectedVersion=COALESCE(expectedVersion,?),startedAt=COALESCE(startedAt,?),
          state='sending',code=NULL WHERE publicationId=? AND kind=?
        """, expectedVersion, Now(), id, kind);

    public void FinishRequestOperation(string id, string kind, string state, string? code = null, JObject? receipt = null) => Tx(() =>
    {
        Exec("UPDATE requestOperations SET state=?,code=?,receipt=? WHERE publicationId=? AND kind=?",
            state, code, receipt == null ? null : Json(receipt), id, kind);
        if (kind == "status" && state == "failed") Exec("UPDATE requestLinks SET closePending=0 WHERE closePublicationId=?", id);
    });

    public void NoteDetail(string id, string? code) => Exec("UPDATE requestPublications SET detailCode=? WHERE id=?", code, id);
    public void MarkRetried(string id, string kind) => Exec("UPDATE requestOperations SET retries=1 WHERE publicationId=? AND kind=?", id, kind);
    public void SaveBaseline(string id, string hash) => Exec("UPDATE requestPublications SET baseline=? WHERE id=?", hash, id);
}
