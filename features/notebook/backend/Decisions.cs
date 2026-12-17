namespace Desks;

internal sealed partial class Store
{
    public List<JObject> DecisionsAt(string projectId, long version, bool withSources = false)
    {
        var fields = withSources ? """
            ,s.entryId AS sourceEntryId,e.deskId AS sourceDeskId,
            CASE WHEN s.decisionId IS NULL THEN 'unknown' WHEN s.entryId IS NULL THEN 'manual' ELSE 'entry' END AS sourceKind
            """ : "";
        var join = withSources ? """
            LEFT JOIN decisionSources s ON s.projectId=d.projectId AND s.decisionId=d.id
            LEFT JOIN entries e ON e.id=s.entryId
            """ : "";
        var list = All($"""
            SELECT d.*{fields} FROM decisions d JOIN (
              SELECT id,MAX(version) AS version FROM decisions WHERE projectId=? AND version<=? GROUP BY id
            ) latest USING(id,version) {join} WHERE d.projectId=? ORDER BY d.version
            """, projectId, version, projectId);
        foreach (var item in list) item["withdrawn"] = item.Flag("withdrawn");
        return list;
    }

    public JObject Decide(JObject data) => Tx(() =>
    {
        string projectId = data.Str("projectId");
        Project(projectId);
        string id = data.Str("id");
        bool withdrawn = data.Flag("withdraw");
        JObject? old = id == "" ? null : One("SELECT * FROM decisions WHERE projectId=? AND id=? ORDER BY version DESC LIMIT 1",
            projectId, id).Require("프로젝트 결정을 찾을 수 없어요.");
        if (withdrawn && old == null) throw new DeskError("철회할 결정을 선택해 주세요.");
        if (!data["sourceEntryId"].Missing())
        {
            if (old != null || data.Text("sourceEntryId") == null) throw new DeskError("요청 형식을 확인해 주세요.");
            One("SELECT e.id FROM entries e WHERE e.id=? AND e.kind IN ('result','answer') AND e.deskId IN " +
                "(SELECT id FROM tasks WHERE projectId=?)", data["sourceEntryId"], projectId).Require("기록을 찾을 수 없어요.");
        }
        string text = Required((withdrawn ? old : data).Text("text"), "결정 내용");
        long version = One("SELECT COALESCE(MAX(version),0)+1 n FROM decisions WHERE projectId=?", projectId).Long("n");
        if (id == "") id = Uid();
        string createdAt = Now();
        Exec("INSERT INTO decisions VALUES(?,?,?,?,?,?)", id, projectId, version, text, withdrawn, createdAt);
        if (old == null) Exec("INSERT INTO decisionSources(projectId,decisionId,entryId) VALUES(?,?,?)", projectId, id, data["sourceEntryId"]);
        return Obj(new { id, projectId, version, text, withdrawn, createdAt });
    });
}
