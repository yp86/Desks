namespace Desks;

internal sealed partial class Store
{
    private string Entry(string deskId, string author, string kind, string text, string? runId = null,
        JObject? artifacts = null, IEnumerable<string>? sourceEntryIds = null, JObject? input = null)
    {
        lock (gate)
        {
            string id = Uid();
            Exec("INSERT INTO entries(id,deskId,author,kind,text,runId,artifacts,createdAt,inputOrigin,inputAction) VALUES(?,?,?,?,?,?,?,?,?,?)",
                id, deskId, author, kind, text, runId, null, Now(), input.Text("origin"), input.Text("action"));
            if (kind is "request" or "supplement" or "question" or "answer" or "result" or "error")
                IndexEntry(Clock(), kind, text);
            if (artifacts != null) SaveArtifacts(id, artifacts);
            if (author == "user" && kind is "request" or "answer" or "supplement") PinReferences(deskId, id, text, sourceEntryIds);
            if (kind is "result" or "question") KeepReplyImages(deskId, text);
            return id;
        }
    }

    private const string ReferenceJoin = """
        FROM notebookReferences n JOIN tasks owner ON owner.id=n.ownerDeskId
        LEFT JOIN tasks target ON target.id=n.deskId AND target.projectId=owner.projectId
        """;
    private const string ReferenceFields = "n.refId,n.requestEntryId,n.raw,n.deskId,n.entryId,n.throughSeq,target.id IS NULL AS unavailable";

    private List<JObject> ReferenceLinks(string? id) => string.IsNullOrEmpty(id) ? [] :
        All($"""
            SELECT {ReferenceFields},json_extract(n.context,'$.label') label,json_extract(n.context,'$.createdAt') createdAt
            {ReferenceJoin} WHERE n.ownerDeskId=? ORDER BY n.rowid
            """, id);

    private void PinReferences(string ownerId, string entryId, string text, IEnumerable<string>? sources)
    {
        const string insert = "INSERT INTO notebookReferences VALUES(?,?,?,?,?,?,?,?)";
        if (sources != null)
        {
            foreach (var id in sources)
                foreach (var row in All("SELECT * FROM notebookReferences WHERE ownerDeskId=? AND requestEntryId=? ORDER BY rowid", ownerId, id))
                    Exec(insert, Uid(), ownerId, entryId, row["raw"], row["deskId"], row["entryId"], row["throughSeq"], row["context"]);
            return;
        }
        var tokens = FileMention.NotebookTokens(text);
        if (tokens.Count == 0) return;
        string? projectId = One("SELECT projectId FROM tasks WHERE id=?", ownerId).Text("projectId");
        foreach (var (raw, desk, entry) in tokens)
        {
            var task = One("""
                SELECT t.name,t.goal,t.projectId,b.alias,coalesce(b.folder,p.folder) folder,p.name projectName,
                    p.folder projectFolder,p.referenceFolders
                FROM tasks t JOIN projects p ON p.id=t.projectId LEFT JOIN repositories b ON b.id=t.repositoryId WHERE t.id=?
                """, desk);
            if (task != null && (task.Text("projectId") != projectId || ownerId == desk))
                throw new DeskError("같은 프로젝트의 다른 공책을 선택해 주세요.");
            JObject? primary = null;
            long through = 0;
            var context = new JObject();
            if (task != null)
            {
                const string replies = """
                    SELECT e.id,e.seq,e.createdAt,e.runId,j.outcome FROM runs r JOIN entries e ON e.id=r.resultEntryId
                    LEFT JOIN jointDesigns j ON j.runId=r.id WHERE e.deskId=? AND r.deskId=e.deskId
                    """;
                const string results = replies + " AND r.status='completed' AND e.kind='result'";
                string? acceptedStepId = null;
                if (entry != null)
                {
                    primary = One(replies + " AND r.status IN ('completed','question') AND e.kind IN ('result','question') AND e.id=?", desk, entry)
                        .Require("선택한 공책에서 완료된 답변을 골라 주세요.");
                    through = primary.Long("seq");
                }
                else
                {
                    var latest = One(results + " ORDER BY e.seq DESC LIMIT 1", desk);
                    primary = One(results + " AND j.outcome IN ('agreed','userDecided') ORDER BY e.seq DESC LIMIT 1", desk) ?? latest;
                    through = latest.Long("seq");
                    if (primary.Text("outcome") is "agreed" or "userDecided")
                        acceptedStepId = One("""
                            SELECT a.targetId FROM designSteps a JOIN jointDesigns j ON j.runId=a.runId
                            WHERE a.runId=? AND a.round=j.round AND a.verdict='agree' AND a.status='completed' ORDER BY a.rowid DESC LIMIT 1
                            """, primary!["runId"]).Text("targetId");
                }
                context = Obj(new
                {
                    label = task.Text("name"), goal = task.Text("goal"), folder = task.Text("folder"), alias = task.Text("alias"),
                    createdAt = primary.Text("createdAt") ?? Now(), acceptedStepId, language = Language,
                    project = new { name = task.Text("projectName"), folder = task.Text("projectFolder"), referenceFolders = Parse(task.Str("referenceFolders")) }
                });
            }
            Exec(insert, Uid(), ownerId, entryId, raw, desk, primary.Text("id"), through, Json(context));
        }
    }
}
