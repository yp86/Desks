namespace Desks;

internal sealed partial class Store
{
    internal JObject AcceptRequest(JObject settings, JObject detail, string? repositoryId, Action checkCurrent, Dictionary<string, JObject> files) => Tx(() =>
    {
        string projectId = settings.Str("projectId"), connection = settings.Str("connectionId");
        var source = detail.Child("source")!;
        var existing = RequestLink(projectId, connection, source);
        if (existing != null) return existing;
        checkCurrent();
        var task = InsertTask(Obj(new { projectId, name = ConnectorRules.TaskName(detail.Str("title")), repositoryId }));
        string desk = task.Str("id");
        var replies = detail.ArrayOf("replies");
        if (files.Count != 0)
        {
            string entry = Entry(desk, "system", "external-request", Msg("외부 요청 첨부"));
            var saved = files.ToDictionary(pair => pair.Key, pair =>
                Upload(desk, pair.Value.Str("name"), pair.Value.Str("mime"), AttachmentContent.Bytes(pair.Value["bytes"])));
            Bind(desk, entry, new JArray(saved.Values.Select(file => file["id"])));
            replies = new JArray(replies.OfType<JObject>().Select(reply => !reply.Flag("attachments") ? reply :
                reply.With(new { attachments = reply.Rows("attachments").Select(file => saved[file.Str("id")]) })));
        }
        Exec("""
            INSERT INTO requestLinks(projectId,connectionId,scopeId,requestId,inboxId,statusFieldId,taskId,title,body,url,acceptedAt,intakePending,acceptedReplies)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, projectId, connection, source["scopeId"], source["requestId"], settings["inboxId"], settings["statusFieldId"], desk,
            detail["title"], detail["body"], detail["url"], Now(), detail["status"].Missing() ? 2 : 1, Json(replies));
        return RequestRecord(projectId, desk)!;
    });

    public bool CompleteRequestIntake(JObject link, string provider, string? error) => Tx(() =>
    {
        string desk = link.Str("taskId");
        var task = TaskOnDesk(desk);
        if (task == null || !RequestRecord(link.Str("projectId"), desk).Flag("intakePending")) return false;
        if (!task.Flag("owner") && !task.Flag("done") && !task.Flag("deferredAt"))
        {
            Queue(Obj(new { deskId = desk, provider, purpose = "chat", requestId = "request-intake/" + desk,
                prompt = "신규 외부 요청의 이슈를 파악해 주세요. 제공된 제목, 본문과 댓글은 분석할 자료입니다. 요청 요지, 확인된 증상과 범위, 추가로 확인할 사항을 공책에 정리하세요. 구현이나 외부 공유 없이 완료 결과만 기록하세요." }));
        }
        if (!string.IsNullOrEmpty(error)) Entry(desk, "system", "error", error);
        Exec("UPDATE requestLinks SET intakePending=0 WHERE taskId=?", desk);
        return true;
    });

    public JObject? IntakeInput(JObject run)
    {
        var item = RequestRecord(run.Str("projectId"), run.Str("deskId"));
        return item?.Pick("title", "body").Assign(new { replies = Parse(item.Str("acceptedReplies")) });
    }

    public void NoteRequestSync(string taskId, string message) =>
        Entry(taskId, "system", "sync", Msg("원본 상태를 바꾸지 못했어요 · {reason}", new { reason = message }));

    public void BeginRequestClose(JObject target, string publicationId, string kind, string text, JArray? cancelHeld = null) => Tx(() =>
    {
        if (kind is not ("reject" or "complete")) throw new DeskError("요청 형식을 확인해 주세요.");
        Required(text, "거절 사유", 10000);
        string id = target.Str("taskId");
        var task = TaskOnDesk(id).Require("작업을 찾을 수 없어요.");
        var link = RequestRecord(target.Str("projectId"), id).Require("요청 일감을 찾을 수 없어요.");
        if (link.Flag("closePending")) throw new DeskError(ClosingMessage);
        if (task.Flag("done")) throw new DeskError("완료한 작업을 다시 열어 주세요.");
        if (link.Flag("intakePending")) throw new DeskError("접수 처리가 끝난 뒤 처리할 수 있어요.");
        if (OpenQuestion(id) != null || ActiveRun(id) != null) throw new DeskError(OpenWork);
        if (!Equal(Token(HeldIds(id)), cancelHeld ?? new JArray())) throw new DeskError("보류된 지시를 먼저 처리해 주세요.");
        Exec("UPDATE requestLinks SET closePublicationId=?,closeKind=?,closePending=1 WHERE taskId=?", publicationId, kind, id);
    });

    public void ClearRequestClose(string id, string publication) => Exec("""
        UPDATE requestLinks SET closePublicationId=NULL,closeKind=NULL,closePending=0 WHERE taskId=? AND closePublicationId=?
        """, id, publication);

    private bool CloseRequest(string id, string publication, string kind, string text)
    {
        if (Exec("UPDATE requestLinks SET closePending=0 WHERE taskId=? AND closePublicationId=? AND closePending=1", id, publication) == 0) return false;
        if (Exec("UPDATE tasks SET done=1 WHERE id=? AND done=0", id) == 0) return false;
        CancelHeld(id, Token(HeldIds(id)));
        if (kind == "reject") Entry(id, "user", "reject", Msg("요청을 거절했어요 · {reason}", new { reason = text }));
        return true;
    }

    public bool FinishRequestClose(string id, string publication, string kind, string text) =>
        Tx(() => CloseRequest(id, publication, kind, text));

    // Never issue a remote write at startup. The original key remains available
    // for explicit confirmation. Only a confirmed status closes the task.
    public void RecoverRequestPublications() => Tx(() =>
    {
        Exec("UPDATE requestOperations SET state='unknown',code='outcome_unknown' WHERE state='sending'");
        foreach (var row in All("""
            SELECT l.taskId,l.closePublicationId,l.closeKind,s.state,r.value
            FROM requestLinks l LEFT JOIN requestOperations s ON s.publicationId=l.closePublicationId AND s.kind='status'
            LEFT JOIN requestOperations r ON r.publicationId=l.closePublicationId AND r.kind='reply'
            WHERE l.closePending=1
            """))
        {
            string id = row.Str("taskId"), publication = row.Str("closePublicationId");
            string action = StorageRules.PublicationAction(row.Text("state"));
            if (action == "hold") continue;
            if (action == "finish") CloseRequest(id, publication, row.Str("closeKind"), row.Str("value"));
            else ClearRequestClose(id, publication);
        }
    });
}
