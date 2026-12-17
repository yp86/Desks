namespace Desks;

internal sealed partial class Store
{
    public JObject? RequestRecord(string projectId, string taskId) => One("""
        SELECT l.*,t.repositoryId FROM requestLinks l JOIN tasks t ON t.id=l.taskId WHERE l.projectId=? AND l.taskId=?
        """, projectId, taskId);

    public JObject? RequestClosure(string projectId, string taskId)
    {
        var link = RequestRecord(projectId, taskId);
        if (link == null || !link.Flag("closePublicationId")) return null;
        var op = One("""
            SELECT o.value text,p.rowid pr,
              (SELECT s.state FROM requestOperations s WHERE s.publicationId=p.id AND s.kind='status') status
            FROM requestOperations o JOIN requestPublications p ON p.id=o.publicationId WHERE o.publicationId=? AND o.kind='reply'
            """, link["closePublicationId"]);
        if (op == null) return null;
        bool delivered = One("""
            SELECT 1 FROM requestOperations o JOIN requestPublications p ON p.id=o.publicationId
            WHERE p.projectId=? AND p.connectionId=? AND p.scopeId=? AND p.requestId=? AND p.rowid>=?
              AND o.kind='reply' AND o.state='succeeded' AND o.value=?
            """, projectId, link["connectionId"], link["scopeId"], link["requestId"], op["pr"], op["text"]) != null;
        return Obj(new { kind = link.Text("closeKind"), text = op.Text("text"), statusDone = op.Text("status") == "succeeded", delivered });
    }
}
