namespace Desks;

internal sealed partial class Store
{
    private const string ClosingMessage = "요청을 원본에 반영하는 중이에요. 처리가 끝난 뒤 다시 시도해 주세요.";
    private const string OpenWork = "열린 질문과 진행 중인 실행을 먼저 처리해 주세요.";
    private const string Active = "status IN ('queued','running','uncertain')";
    private static bool Staged(string? purpose) => purpose is "jointDesign" or "consensus" or "consensusReview" or "blindChoice";
    private long Clock() => One("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='entries'),0) n").Long("n");
    private bool Closing(string id) => One("SELECT 1 FROM requestLinks WHERE taskId=? AND closePending=1", id) != null;
    private JObject? OpenQuestion(string id) => One("SELECT id FROM questions WHERE deskId=? AND status='open'", id);
    private JObject? ActiveRun(string id) => One($"SELECT id,purpose,status FROM runs WHERE deskId=? AND {Active}", id);
    private bool Summarizing(string id) => One("SELECT 1 FROM buildSummaries s JOIN runs r ON r.id=s.runId WHERE r.deskId=? AND s.status IN ('queued','running') LIMIT 1", id) != null;

    private static void CheckBook(JObject? task, JObject data)
    {
        if (task == null || task.Flag("done") || !Equal(task["revision"], data["revision"]) || !Equal(task["owner"], data["expectedOwner"]))
            throw new DeskError("공책 상태가 바뀌었어요. 수신자를 다시 확인해 주세요.");
    }

    private string[] HeldIds(string id) => All("""
        SELECT s.id FROM supplements s JOIN runs r ON r.id=s.runId WHERE r.deskId=? AND s.status='held' ORDER BY s.rowid
        """, id).Select(s => s.Str("id")).ToArray();

    private void CancelHeld(string id, JToken? ids)
    {
        var held = HeldIds(id);
        if (!Equal(Token(held), ids ?? new JArray())) throw new DeskError("보류된 지시를 확인한 뒤 공책을 옮기거나 작업을 완료해 주세요.");
        foreach (string item in held) Exec("UPDATE supplements SET status='withdrawn',withdrawnSeq=? WHERE id=?", Clock(), item);
    }

    private string? DeferReason(JObject task)
    {
        if (task.Flag("deferredAt")) return null;
        if (task.Flag("done")) return Msg("완료한 작업을 다시 열어 주세요.");
        string id = task.Str("id");
        if (Closing(id)) return Msg("요청 반영 처리가 끝난 뒤 서랍에 넣을 수 있어요.");
        var run = ActiveRun(id);
        if (run.Text("status") == "uncertain") return Msg("실행 종료를 확인한 뒤 서랍에 넣을 수 있어요.");
        if (run.Text("status") == "queued") return Msg("실행 차례를 기다리는 중이에요.");
        if (run.Text("purpose") == "agreedBuild") return Msg("구현 합의가 끝난 뒤 서랍에 넣을 수 있어요.");
        if (run != null)
        {
            if (!Staged(run.Text("purpose"))) return Msg("현재 응답이 끝난 뒤 서랍에 넣을 수 있어요.");
            var steps = All("SELECT s.status FROM designSteps s JOIN jointDesigns j ON j.runId=s.runId AND j.round=s.round WHERE s.runId=?", run["id"]);
            bool busy = steps.Any(s => s.Text("status") is "queued" or "running");
            if (run.Text("purpose") == "blindChoice")
            {
                if (busy) return Msg("두 답을 받는 중이에요. 답을 다 받거나 비교를 중단하면 서랍에 넣을 수 있어요.");
            }
            else if (busy || !steps.Any(s => s.Text("status") is "question" or "failed"))
                return Msg("진행 중인 설계 단계가 끝난 뒤 서랍에 넣을 수 있어요.");
        }
        return Summarizing(id) ? Msg("합의 과정 요약이 끝난 뒤 서랍에 넣을 수 있어요.") : null;
    }

    public JObject Defer(JObject data) => Tx(() =>
    {
        string deskId = data.Str("deskId");
        bool deferred = data.Flag("deferred");
        long revision = data.Long("revision", -1);
        if (data["deferred"]?.Type != JTokenType.Boolean || revision is < 0 or > 9007199254740991)
            throw new DeskError("공책 상태를 다시 확인해 주세요.");
        var task = One("SELECT * FROM tasks WHERE id=?", deskId).Require("작업을 찾을 수 없어요.");
        task["done"] = task.Flag("done");
        if (task.Flag("deferredAt") == deferred) return task;
        if (task.Long("revision") != revision) throw new DeskError("공책 상태를 다시 확인해 주세요.");
        if (deferred && DeferReason(task) is { } reason) throw new DeskError(reason);
        string note = deferred && data.Flag("drawerNote") ? Required(data.Text("drawerNote"), "서랍 사유", 10000) : "";
        Exec("UPDATE requestLinks SET drawerNote=? WHERE taskId=?", note, deskId);
        string? deferredAt = deferred ? Now() : null;
        Exec("UPDATE tasks SET deferredAt=?,revision=revision+1 WHERE id=?", deferredAt, deskId);
        Entry(deskId, "user", "defer", Msg(deferred ? "공책을 서랍에 넣었어요." : "공책을 책상에 꺼냈어요."));
        return task.Assign(new { deferredAt, revision = revision + 1 });
    });

    public JObject Move(JObject data) => Tx(() =>
    {
        string id = data.Str("deskId"), provider = data.Str("provider");
        var task = TaskOnDesk(id);
        CheckBook(task, data);
        if (!Provider(provider)) throw new DeskError("좌석을 확인해 주세요.");
        if (task.Text("owner") == provider) return task!;
        if (ActiveRun(id) != null) throw new DeskError("실행이 끝난 뒤 공책을 옮겨 주세요.");
        CancelHeld(id, data["cancelHeld"]);
        var open = OpenQuestion(id);
        if (open.Text("id") != (data.Flag("cancelQuestionId") ? data.Text("cancelQuestionId") : null))
            throw new DeskError("열린 질문을 먼저 확인해 주세요.");
        if (open != null) Exec("UPDATE questions SET status='cancelled',updatedAt=? WHERE id=?", Now(), open["id"]);
        Entry(id, "user", "move", Msg("{provider} 좌석에 공책을 놓았어요.", new { provider }));
        Exec("UPDATE tasks SET owner=?,revision=revision+1 WHERE id=?", provider, id);
        return TaskOnDesk(id)!;
    });

    public JObject Complete(JObject data) => Tx(() =>
    {
        string id = data.Str("deskId");
        if (data.ContainsKey("done") && data["done"]?.Type != JTokenType.Boolean) throw new DeskError("완료 상태를 확인해 주세요.");
        bool done = !data.ContainsKey("done") || data.Flag("done");
        var task = TaskOnDesk(id).Require("작업을 찾을 수 없어요.");
        if (Closing(id)) throw new DeskError(ClosingMessage);
        if (done)
        {
            if (OpenQuestion(id) != null || ActiveRun(id) != null) throw new DeskError(OpenWork);
            CancelHeld(id, data["cancelHeld"]);
            if (task.Flag("parentTaskId")) SetGoal(task, task.Text("parentGoalId"), true);
        }
        Exec("UPDATE tasks SET done=? WHERE id=?", done, id);
        return task.Assign(new { done });
    });
}
