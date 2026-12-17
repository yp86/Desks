namespace Desks;

internal sealed partial class Store
{
    private JObject PinAnswer(string desk, JObject answer)
    {
        if (FileMention.NotebookTokens(answer.Str("text")).Count > 0)
        {
            string id = Uid();
            answer["referenceInputId"] = id;
            PinReferences(desk, id, answer.Str("text"), null);
        }
        return answer;
    }

    private List<JObject> AnswerIssues(string desk, JObject step, JObject? answers, bool common)
    {
        if (answers == null) throw new DeskError("쟁점 답변을 확인해 주세요.");
        var clarified = new List<JObject>();
        var decided = new Dictionary<string, string>();
        string runId = step.Str("runId");
        foreach (var field in answers.Properties())
        {
            string issueId = field.Name;
            var issue = step.Child("question").Rows("issues").FirstOrDefault(i => i.Text("id") == issueId)
                .Require("쟁점 상태가 바뀌었어요. 공책을 다시 확인해 주세요.");
            string text = Required(field.Value.StringValue(), "답변", 20000);
            decided[issueId] = text;
            clarified.Add(PinAnswer(desk, step.Pick("attempt", "provider", "stage").Assign(new
            {
                issueId, question = issueId + " " + issue.Str("topic"), text
            })));
        }
        if (clarified.Count == 0) throw new DeskError("답변할 쟁점을 하나 이상 적어 주세요.");
        var all = step.Rows("answers").Concat(clarified).ToList();
        Exec("UPDATE designSteps SET answers=? WHERE id=?", Json(all), step["id"]);
        if (common) return all.FindAll(a => !a.ContainsKey("attempt") || Equal(a["attempt"], step["attempt"]));
        var group = Group(runId);
        var ledger = Parse(group.Str("ledger")).OfType<JObject>().ToList();
        foreach (var issue in ledger)
            if (decided.TryGetValue(issue.Str("id"), out var decision))
                issue.Assign(new { state = "userDecided", deadlock = false, decision, decidedTurn = step["turn"] });
        var question = Agreement.Question(ledger, Language);
        int maxTurns = question == null ? Math.Max(group.Int("maxTurns"), step.Int("turn") + 1) : group.Int("maxTurns");
        Exec("UPDATE jointDesigns SET ledger=?,maxTurns=? WHERE runId=?", Json(ledger), maxTurns, runId);
        Exec("UPDATE designSteps SET status=?,question=? WHERE id=?", question == null ? "queued" : "question",
            question == null ? null : Json(question), step["id"]);
        return clarified;
    }

    public JObject? ResumeDesign(JObject data) => Tx<JObject?>(() =>
    {
        string id = data.Str("id");
        var step = DesignDetail(id);
        string runId = step.Str("runId");
        var run = Run(runId);
        string desk = run.Str("deskId");
        if (run.Text("purpose") == "blindChoice") throw new DeskError(Msg("가리고 고르기 카드에서 다시 받기를 눌러 주세요."));
        TaskOnDesk(desk);
        if (step.Text("status") is not ("question" or "failed") || !Equal(step["attempt"], data["attempt"]) || run.Text("status") != "running")
            throw new DeskError("단계 상태가 바뀌었어요. 공책을 다시 확인해 주세요.");
        if (step.Text("status") == "failed")
        {
            Exec("UPDATE designSteps SET status='queued',question=NULL WHERE id=?", id);
            return null;
        }
        bool common = data.Text("scope") == "common";
        if (data.ContainsKey("scope") && data.Text("scope") is not ("step" or "common") || common && run.Text("purpose") == "consensusReview")
            throw new DeskError("답변 적용 범위를 선택해 주세요.");
        bool issues = step.Child("question").Flag("issues");
        var responses = new List<(JObject Asked, string? Text)>();
        if (!issues) responses.Add((step, data.Text("text")));
        if (data.Child("peerAnswer") is { } peerAnswer)
        {
            var peer = DesignDetail(peerAnswer.Str("id"));
            if (peer.Text("runId") != runId || !Equal(peer["round"], step["round"]) || peer.Text("stage") != step.Text("stage") ||
                peer.Text("id") == id || peer.Text("status") != "question" || !Equal(peer["attempt"], peerAnswer["attempt"]))
                throw new DeskError("상대 좌석의 질문이 바뀌었어요. 다시 확인해 주세요.");
            responses.Add((peer, peerAnswer.Text("text")));
        }
        List<JObject> clarified = issues ? AnswerIssues(desk, step, data.Child("answers"), common) : [];
        foreach (var (asked, value) in responses)
        {
            var answer = asked.Pick("provider", "stage").Assign(new { question = asked.Child("question").Text("text"), text = Required(value, "답변") });
            if (asked.Child("question").ArrayOf("questions").Count > 0) answer["questions"] = asked.Child("question")!["questions"];
            if (asked.Text("stage") is "version" or "response") answer["attempt"] = asked["attempt"];
            clarified.Add(PinAnswer(desk, answer));
            Exec("UPDATE designSteps SET answers=? WHERE id=?", Json(asked.Rows("answers").Append(answer)), asked["id"]);
            if (!common) Exec("UPDATE designSteps SET status='queued',question=NULL WHERE id=?", asked["id"]);
        }
        var group = Group(runId);
        if (!common && responses.Count != 0 && step.Text("stage") is "version" or "response")
            Exec("UPDATE jointDesigns SET ledger=?,maxTurns=? WHERE runId=?", Json(RoundLedger(runId, group)),
                Math.Max(group.Int("maxTurns"), step.Int("turn") + 1), runId);
        if (!common) return null;
        Exec("UPDATE jointDesigns SET round=round+1,clarifications=?,ledger='[]',maxTurns=? WHERE runId=?",
            Json(Parse(group.Str("clarifications")).OfType<JObject>().Concat(clarified)), ParseObject(group.Str("baseline"))["maxTurns"], runId);
        StopDesignSteps(runId);
        Drafts(runId, group.Long("round") + 1);
        return step.Pick("runId", "round");
    });

    private void StopDesignSteps(string id) =>
        Exec("UPDATE designSteps SET status='cancelled' WHERE runId=? AND status IN ('queued','running','question','failed')", id);

    public bool CancelDesign(string runId) => Tx(() =>
    {
        var run = Run(runId);
        TaskOnDesk(run.Text("deskId"));
        string purpose = run.Str("purpose");
        if (!Staged(purpose)) return false;
        if (run.Text("status") == "running")
        {
            StopDesignSteps(runId);
            string text = Msg(purpose switch
            {
                "blindChoice" => "가리고 고르기를 중단했어요.", "consensusReview" => "합의 리뷰를 중단했어요.",
                "consensus" => "합의모드를 중단했어요.", _ => "방향 비교를 중단했어요."
            });
            var result = Obj(new { status = "cancelled", text });
            if (purpose == "blindChoice") result["author"] = "system";
            CompleteRun(runId, result);
        }
        return true;
    });
}
