namespace Desks;

internal sealed partial class Store
{
    private string? PendingTitle(string id) => One("""
        SELECT c.taskId FROM runs r JOIN conversations c ON c.taskId=r.deskId
        WHERE r.id=? AND r.status='running' AND c.titlePending=1
        """, id).Text("taskId");
    public bool NeedsConversationTitle(string id) => PendingTitle(id) != null;
    private void ApplyConversationTitle(string id, string? title, bool finalAttempt)
    {
        if (PendingTitle(id) is not { } desk) return;
        string name = title?.Trim() ?? "";
        if (name.Length is > 0 and <= 160 && !name.Any(char.IsControl) && name != Msg("새 일감"))
            Exec("UPDATE tasks SET name=? WHERE id=?", name, desk);
        else if (!finalAttempt) return; // Ask again with the first answer, never with a later topic.
        Exec("UPDATE conversations SET titlePending=0 WHERE taskId=?", desk);
    }
    public void SetConversationTitle(string id, string? title) => Tx(() => ApplyConversationTitle(id, title, finalAttempt: true));
    public void SetRunPurpose(JObject run, string purpose, string? title = null, string? chatKind = null, JToken? patternSelection = null)
    {
        if (purpose is not ("chat" or "implement" or "review" or "projectReview"))
            throw new DeskError("작업 종류를 판단하지 못했어요. 지시를 다시 보내 주세요.");
        if (purpose == "review" && !run.Flag("refId")) purpose = "projectReview";
        string kind = ModelRules.Role(purpose, chatKind == "design" ? "design" : "chat");
        var pair = run.Child("modelSettings").Child(kind) ?? run;
        Tx(() =>
        {
            ApplyConversationTitle(run.Str("id"), title, finalAttempt: false);
            Exec("""
                UPDATE runs SET purpose=?,modelKind=?,model=?,effort=?,workPatternSelection=?,status='queued',pid=NULL
                WHERE id=? AND status='running' AND purpose='auto'
                """, purpose, kind, pair["model"], pair["effort"], patternSelection.Missing() ? null : Json(patternSelection), run["id"]);
        });
    }
    public void SetWorkPatternSelection(string id, JToken selection) =>
        Exec("UPDATE runs SET workPatternSelection=? WHERE id=? AND status='running'", Json(selection), id);
    public void RecordWorkPatternSent(string id, JToken items) =>
        Exec("UPDATE runs SET workPatternSent=? WHERE id=? AND status='running' AND workPatternSent IS NULL", Json(items), id);
    public bool WorkPatternAllowed(JObject run)
    {
        if (run.Flag("independentReview")) return false;
        if (run.Flag("autoPurpose") || run.Text("purpose") is not ("review" or "implement") ||
            run.Str("requestId").StartsWith("follow:", StringComparison.Ordinal) || run.Str("requestId").StartsWith(FlowRules.Prefix, StringComparison.Ordinal)) return true;
        return One("""
            SELECT 1 FROM entries e LEFT JOIN entries ref ON ref.id=? AND ref.deskId=e.deskId
            WHERE e.runId=? AND e.kind='request' AND (e.inputAction IS NOT NULL OR ref.author=?)
            """, run["refId"], run["id"], Other(run.Str("provider"))) == null;
    }
}
