namespace Desks;

internal sealed partial class Store
{
    private void RecoverSupplements() =>
        Exec("UPDATE supplements SET status='unconfirmed' WHERE status='sending'");

    public JObject Supplement(JObject data)
    {
        var source = Source(data.Pick("inputOrigin"), null);
        string runId = data.Str("runId"), text = Body(data.Text("text"), "추가 지시", 95000);
        string id = Required(data.Text("requestId"), "요청 ID", 256);
        string mode = data.ContainsKey("mode") ? data.Str("mode") : "next";
        if (mode is not ("next" or "replace" or "steer" or "append")) throw new DeskError("전달 방식을 확인해 주세요.");
        return Tx(() =>
        {
            var run = Run(runId);
            string desk = run.Str("deskId");
            TaskOnDesk(desk);
            var old = One("SELECT s.*,e.text FROM supplements s JOIN entries e ON e.id=s.entryId WHERE s.id=?", id);
            if (old != null)
            {
                if (old.Text("runId") != runId || old.Text("mode") != mode || old.Text("text") != text || !SameFiles(old.Str("entryId"), data["files"]))
                    throw new DeskError("같은 요청 ID의 내용이 달라요.");
                return old.Assign(new { duplicate = true });
            }
            string purpose = run.Str("purpose");
            if (purpose == "agreedBuild") throw new DeskError("구현 합의 카드에서 단계 지시를 확인해 주세요.");
            if (purpose == "blindChoice") throw new DeskError(Msg("가리고 고르기 카드에서 답을 고르거나 비교를 중단한 뒤 새 지시를 보내 주세요."));
            if (Staged(purpose)) throw new DeskError((purpose == "consensusReview" ? "합의 리뷰" : purpose == "consensus" ? "합의모드" : "방향 비교") + " 카드에서 해당 단계에 답변해 주세요.");
            if (run.Text("status") != (mode == "append" ? "queued" : "running")) throw new DeskError("실행 상태가 바뀌었어요. 전송할 차례를 다시 확인해 주세요.");
            if (mode == "replace" && One("SELECT id FROM supplements WHERE runId=? AND status='pending' AND mode='replace'", runId) != null)
                throw new DeskError("이미 중단 후 계속할 지시가 있어요.");
            if (mode == "next" && One("""
                SELECT coalesce(sum(length(e.text)+2),0) n FROM supplements s JOIN entries e ON e.id=s.entryId
                WHERE s.runId=? AND s.status='pending' AND mode='next'
                """, runId).Long("n") + text.Length > 190000) throw new DeskError("예약 지시가 너무 길어요. 내용을 줄여 주세요.");
            string entryId = Entry(desk, "user", "supplement", text, runId, input: source);
            Bind(desk, entryId, data["files"]);
            string status = mode == "append" ? "attached" : mode == "steer" ? "sending" : "pending";
            Exec("INSERT INTO supplements(id,runId,entryId,mode,status) VALUES(?,?,?,?,?)", id, runId, entryId, mode, status);
            if (mode == "append")
            {
                Exec("UPDATE runs SET workPatternSelection=NULL WHERE id=?", runId);
                if (run.Flag("autoPurpose")) Exec("UPDATE runs SET purpose='auto',modelKind='auto' WHERE id=?", runId);
            }
            return Obj(new { id, runId, entryId, mode, status });
        });
    }

    public void Delivered(string id, bool ok) =>
        Exec("UPDATE supplements SET status=? WHERE id=? AND status='sending'", ok ? "delivered" : "unconfirmed", id);

    public void Discard(JObject data) => Tx(() =>
    {
        var row = One("SELECT r.deskId FROM supplements s JOIN runs r ON r.id=s.runId WHERE s.id=?", data["id"]);
        if (row == null) return;
        TaskOnDesk(row.Text("deskId"));
        Exec("UPDATE supplements SET status='withdrawn',withdrawnSeq=? WHERE id=? AND status IN ('pending','held','unconfirmed')", Clock(), data["id"]);
    });

    private JObject QueueSupplements(JObject run, JObject? flow, string refId, List<JObject> instructions)
    {
        var next = Queue(Obj(new
        {
            deskId = run["deskId"], provider = run["provider"], purpose = run.Flag("autoPurpose") ? "auto" : run.Text("purpose"), refId,
            independentReview = run.Flag("independentReview"),
            workPatternVersion = run.Flag("workPatternVersion") && WorkPatternAllowed(run) ? run["workPatternVersion"] : null,
            requestId = "follow:" + instructions[0].Str("id"), prompt = string.Join("\n\n", instructions.Select(m => m.Str("text"))),
            blindReferenceRunId = run["blindReferenceRunId"]
        }), sources: instructions.Select(m => m.Str("entryId")), continuedKind: run.Text("modelKind") ?? ModelRules.Role(run.Str("purpose"), "chat"));
        foreach (var item in instructions) Exec("UPDATE supplements SET status='scheduled',nextRunId=? WHERE id=?", next["id"], item["id"]);
        AdvanceFlow(flow, next);
        return next;
    }

    public JObject Answer(JObject data)
    {
        string text = Body(data.Text("text"), "답변");
        if (data.ContainsKey("purpose") && data.Text("purpose") is not ("chat" or "implement")) throw new DeskError(InvalidSeat);
        return Tx(() =>
        {
            var q = One("SELECT * FROM questions WHERE id=?", data["questionId"]).Require("질문을 찾을 수 없어요.");
            TaskOnDesk(q.Text("deskId"));
            var run = Run(q.Text("runId"));
            string purpose = StorageRules.NotebookPurpose(data.Text("purpose") ?? run.Str("purpose"))!;
            var flow = TaskFlowForRun(run.Str("id"));
            if (flow != null && purpose != run.Text("purpose")) throw new DeskError("흐름에서 결정에 답하면 같은 AI가 현재 단계를 이어가요.");
            string kind = run.Text("modelKind") ?? ModelRules.Role(run.Str("purpose"), "chat");
            string? continued = data.ContainsKey("purpose") ? null : kind;
            if (q.Text("status") == "answered" && q.Text("answerText") == text)
            {
                var old = Run(q.Text("nextRunId"));
                if (StorageRules.NotebookPurpose(old.Text("purpose")) == purpose && (!old.Flag("modelKind") ||
                    old.Text("modelKind") == ModelRules.Role(purpose, continued)) &&
                    SameFiles(One("SELECT id FROM entries WHERE runId=? AND kind='answer'", q["nextRunId"]).Str("id"), data["files"])) return old;
            }
            if (q.Text("status") != "open") throw new DeskError("이미 답변했거나 취소한 질문이에요.");
            Exec("UPDATE questions SET status='answered',answerText=?,updatedAt=? WHERE id=?", text, Now(), q["id"]);
            var input = data.Pick("files", "inputOrigin").Assign(new
            {
                deskId = q["deskId"], provider = q["provider"], purpose, refId = run["resultEntryId"], prompt = text,
                requestId = "answer:" + q.Str("id"), independentReview = run.Flag("independentReview") && purpose == run.Text("purpose"),
                workPatternVersion = run.Flag("workPatternVersion") && WorkPatternAllowed(run) ? run["workPatternVersion"] : null,
                blindReferenceRunId = run["blindReferenceRunId"]
            });
            var next = Queue(input, answer: true, continuedKind: continued);
            if (next.Flag("workPatternVersion") && purpose == run.Text("purpose") && next.Text("modelKind") == kind && run.Flag("workPatternSelection"))
            {
                Exec("UPDATE runs SET workPatternSelection=? WHERE id=?", run["workPatternSelection"], next["id"]);
                next["workPatternSelection"] = run["workPatternSelection"];
            }
            Exec("UPDATE questions SET nextRunId=? WHERE id=?", next["id"], q["id"]);
            AdvanceFlow(flow, next);
            return next;
        });
    }
}
