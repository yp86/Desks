namespace Desks;

internal sealed partial class Store
{
    private int RecoverInterruptedRuns()
    {
        var interrupted = All("SELECT id,purpose FROM runs WHERE status='running'")
            .FindAll(run => !Staged(run.Text("purpose")) && run.Text("purpose") != "agreedBuild");
        foreach (var run in interrupted)
            CompleteRun(run.Str("id"), Obj(new
            {
                status = run.Text("purpose") == "implement" ? "uncertain" : "failed",
                text = Msg("앱 종료로 실행 결과를 받지 못했어요. 마지막 기록과 파일 상태를 확인해 주세요.")
            }));
        return interrupted.Count;
    }

    public JObject Finish(string runId, JObject result) => Tx(() => CompleteRun(runId, result));

    // The result, question, cursor and any follow-up must commit together. A late
    // reply may never reopen or advance a run that already reached a terminal state.
    private JObject CompleteRun(string runId, JObject result)
    {
        var run = Run(runId);
        string desk = run.Str("deskId"), purpose = run.Str("purpose");
        string? status = result.Text("status");
        if (run.Text("status") != "running" && !(run.Text("status") == "queued" && status == "cancelled")) return run;
        var flow = TaskFlowForRun(runId);
        var question = result.Child("question");
        if (flow.Flag("stopped") && question != null)
        {
            status = "cancelled";
            question = null;
        }
        status ??= question == null ? "completed" : "question";
        if (status is not ("completed" or "question" or "failed" or "uncertain" or "cancelled") ||
            (question != null) != (status == "question")) throw new DeskError("실행 결과 상태를 확인해 주세요.");
        if (flow != null && purpose == "implement" && status == "uncertain")
            Exec("UPDATE taskFlowRuns SET implementationInterrupted=1 WHERE firstRunId=?", flow["firstRunId"]);
        bool ok = status is "completed" or "question";
        string body = Required(!string.IsNullOrWhiteSpace(result.Text("text")) ? result.Text("text") : question.Text("text"), "결과 원문", 4000000);
        string note = GeneratedImageLinks(run, body, result.Rows("generatedImages"));
        if (status == "completed" && AcceptsGoals(run)) note += UpdateRunGoals(run, result);
        string time = Now();
        if (question != null) note = SaveQuestion(run, question, time, note);
        string author = result.Flag("author") ? result.Str("author") : run.Str("provider");
        string entryId = Entry(desk, author, question != null ? "question" : ok ? "result" : "error", note, runId, result.Child("artifacts"));
        string? session = result.Flag("sessionId") ? result.Text("sessionId") : run.Text("sessionId");
        Exec("UPDATE runs SET status=?,resultEntryId=?,sessionId=?,updatedAt=? WHERE id=?", status, entryId, session, time, runId);
        if (ok && !run.Flag("independentReview") && !Staged(purpose) && purpose != "agreedBuild")
            Exec("UPDATE seats SET cursor=?,decisionVersion=?,sessionId=?,contextHashes=? WHERE deskId=? AND provider=?",
                run["throughSeq"], run["decisionVersion"], session, Json(result["contextHashes"]), desk, run["provider"]);
        Exec("UPDATE tasks SET revision=revision+1 WHERE id=?", desk);
        var pending = All("""
            SELECT s.*,e.text FROM supplements s JOIN entries e ON e.id=s.entryId
            WHERE s.runId=? AND s.status='pending' ORDER BY s.rowid
            """, runId);
        var replacements = pending.FindAll(m => m.Text("mode") == "replace");
        List<JObject> ready = flow.Flag("stopped") ? [] : replacements.Count > 0 ?
            status is "cancelled" or "completed" ? replacements : [] : status == "completed" ? pending : [];
        Exec("UPDATE supplements SET status='held' WHERE runId=? AND status='pending'", runId);
        if (ready.Count > 0) QueueSupplements(run, flow, entryId, ready);
        else if (FlowRules.ResumeKind(flow, run.With(new { status })) == "next" && HeldIds(desk).Length == 0 && !Closing(desk))
            QueueNextStep(run, flow!, entryId);
        return Run(runId);
    }

    private string SaveQuestion(JObject run, JObject question, string time, string note)
    {
        string text = Required(question.Text("text"), "질문");
        var choices = question.Flag("options") ? question["options"] : new JArray();
        var groups = question["questions"].Missing() ? new JArray() : question["questions"];
        if (choices is not JArray options || options.Any(v => v.Type != JTokenType.String)
            || groups is not JArray items || items.Any(q => string.IsNullOrWhiteSpace(q.Text("question")) ||
                q["options"] is not JArray values || values.Any(o => string.IsNullOrWhiteSpace(o.StringValue()))))
            throw new DeskError("질문의 선택지를 확인해 주세요.");
        Exec("""
            INSERT INTO questions(id,deskId,provider,runId,text,options,questions,status,createdAt,updatedAt)
            VALUES(?,?,?,?,?,?,?,'open',?,?)
            """, Uid(), run["deskId"], run["provider"], run["id"], text, Json(options), Json(items), time, time);
        var titles = items.Select((q, i) => $"{i + 1}. {q["question"]}").ToList();
        string heading = string.Join("\n", titles);
        string details = string.Join("\n", items.Select((q, i) => string.Join("\n",
            q.ArrayOf("options").Select(o => "   - " + o).Prepend(titles[i]))));
        if (text != heading && !note.Contains(text) && !details.Contains(text)) note += "\n\n" + text;
        if (details.Length > 0 && !note.Contains(details))
        {
            int index = note.IndexOf(heading, StringComparison.Ordinal);
            note = index < 0 ? note + "\n\n" + details : note[..index] + details + note[(index + heading.Length)..];
        }
        return note;
    }

    public JObject Cancel(JObject data) => Tx(() =>
    {
        string id = data.Str("runId");
        if (Run(id).Text("status") != "queued") throw new DeskError("대기 중인 실행만 대기열에서 취소할 수 있어요.");
        return CompleteRun(id, Obj(new { status = "cancelled", text = Msg("대기 중인 요청을 취소했어요.") }));
    });

    public JObject Resolve(JObject data) => Tx(() =>
    {
        string id = data.Str("runId");
        var run = Run(id);
        if (run.Text("status") != "uncertain") throw new DeskError("종료 확인이 필요한 실행을 선택해 주세요.");
        RetireProcesses(WorkerGroup(id));
        Exec("UPDATE runs SET status='cancelled',updatedAt=? WHERE id=?", Now(), id);
        Entry(run.Str("deskId"), "user", "activity", Msg("이전 실행의 종료와 파일 상태를 확인했어요."), id);
        return Run(id);
    });
}
