namespace Desks;

internal sealed partial class Store
{
    public JObject? ClaimDesign() => Tx(() =>
    {
        var step = One($"""
            SELECT s.* FROM designSteps s JOIN runs r ON r.id=s.runId
            JOIN tasks t ON t.id=r.deskId WHERE s.status='queued' AND r.status='running' AND t.deferredAt IS NULL
            AND NOT {MergeBusy("r")} ORDER BY s.rowid LIMIT 1
            """);
        if (step == null) return null;
        Exec("UPDATE designSteps SET status='running',attempt=attempt+1 WHERE id=?", step["id"]);
        string id = step.Str("runId"), stage = step.Str("stage");
        var run = Run(id);
        var group = Group(id);
        var baseline = ParseObject(group.Str("baseline"));
        var seat = baseline.Rows("seats").First(s => s.Text("provider") == step.Text("provider"));
        var joint = step.Pick("id", "round", "stage").Assign(new { attempt = step.Int("attempt") + 1 });
        run["sessionId"] = null;
        run["joint"] = joint;
        if (run.Text("purpose") == "consensusReview")
            return run.Assign(ModelRules.StageSeat(seat, "review")).Assign(LoadReviewTurn(step, group, baseline));
        bool consensus = run.Text("purpose") == "consensus";
        var answers = (JArray)Parse(step.Str("answers"));
        bool mustRevise = stage == "response" && answers.Count > 0;
        if (mustRevise && group.Int("maxTurns") <= step.Int("turn"))
        {
            group["maxTurns"] = step.Int("turn") + 1;
            Exec("UPDATE jointDesigns SET maxTurns=? WHERE runId=?", group["maxTurns"], id);
        }
        List<JObject> sources = stage == "draft" ? [] : All("""
            SELECT id,turn,stage,provider,targetId,text,answers FROM designSteps
            WHERE runId=? AND round=? AND status='completed' AND (id=? OR ?='synthesis' OR (? AND stage='draft')) ORDER BY rowid
            """, id, step["round"], step["targetId"], stage, consensus);
        joint.Assign(new
        {
            mode = run.Text("purpose") == "blindChoice" ? "blind" : consensus ? "consensus" : "joint",
            baseline, sources, answers, clarifications = Parse(group.Str("clarifications"))
        });
        if (consensus && stage != "draft")
        {
            string feedback = "";
            if (step.Flag("attempt") && answers.Last.Int("attempt") != step.Int("attempt"))
            {
                feedback = step.Str("text");
                foreach (string language in new[] { "ko", "en" }) feedback = feedback.Split("\n\n" + Messages.Format(language, "받은 응답:"), 2)[0];
            }
            joint.Assign(new
            {
                turn = step["turn"], maxTurns = group["maxTurns"], targetId = step["targetId"], mustRevise, retryFeedback = feedback.Clip(4000),
                ledger = RoundLedger(id, group), versions = All("""
                    SELECT turn,provider FROM designSteps WHERE runId=? AND round=?
                    AND status='completed' AND (stage='version' OR verdict='revise') ORDER BY turn
                    """, id, step["round"])
            });
        }
        string kind = stage == "review" ? "review" : "design";
        return run.Assign(ModelRules.StageSeat(seat, kind)).Assign(new { purpose = kind, cursor = 0 });
    });

    public void FinishDesign(JObject step, JObject result) => Tx(() =>
    {
        string id = step.Str("id");
        var current = DesignDetail(id);
        if (current.Text("status") != "running" || !Equal(current["attempt"], step["attempt"])) return;
        string runId = current.Str("runId"), stage = current.Str("stage");
        var run = Run(runId);
        if (run.Text("purpose") == "blindChoice")
        {
            string answer = result.Str("text").Trim().Replace("\r\n", "\n").Replace('\r', '\n');
            string? failure = Blind.Failure(result, answer);
            Exec("UPDATE designSteps SET status=?,text=? WHERE id=?", failure == null ? "completed" : "failed", failure ?? answer, id);
            return;
        }
        string status = result.Text("status") == "failed" ? "failed" : result.Flag("question") ? "question" : "completed";
        string? raw = result.Flag("text") ? result.Text("text") : result.Child("question").Text("text");
        bool review = run.Text("purpose") == "consensusReview";
        string body = Required(raw, "단계 결과", review && status == "completed" ? 500000 : 4000000);
        string text = review ? raw! : GeneratedImageLinks(run, body, result.Rows("generatedImages"));
        Exec("UPDATE designSteps SET status=?,text=?,question=? WHERE id=?", status, text, result.Flag("question") ? Json(result["question"]) : null, id);
        if (status != "completed") return;
        if (review) { SettleReview(current, result.With(new { text, status })); return; }
        if (stage is "version" or "response") { Agree(current, result.With(new { text, status })); return; }
        long round = current.Long("round");
        var peers = All("SELECT id,provider,status FROM designSteps WHERE runId=? AND round=? AND stage=?", runId, round, stage);
        if (peers.Any(p => p.Text("status") != "completed")) return;
        if (stage == "draft" && run.Text("purpose") == "consensus") DesignStep(runId, round, "version", run.Str("provider"));
        else if (stage == "draft")
            foreach (var peer in peers) DesignStep(runId, round, "review", Other(peer.Str("provider")), peer.Text("id"));
        else if (stage == "review") DesignStep(runId, round, "synthesis", run.Str("provider"));
        else CompleteRun(runId, Obj(new { text }));
    });

    private void Agree(JObject step, JObject result)
    {
        string id = step.Str("id"), runId = step.Str("runId"), provider = step.Str("provider"), stage = step.Str("stage");
        int round = step.Int("round"), turn = step.Int("turn");
        var group = Group(runId);
        var fields = Agreement.Fields(result, stage, stage == "response" && step.ArrayOf("answers").Count > 0);
        string? verdict = fields.Text("verdict");
        var ledger = RoundLedger(runId, group);
        Agreement.Merge(ledger, fields, provider, turn);
        var target = stage == "response" ? DesignDetail(step.Str("targetId")) : null;
        if (target != null)
        {
            var latest = One("""
                SELECT id FROM designSteps WHERE runId=? AND round=? AND status='completed' AND id<>?
                AND (stage='version' OR verdict='revise') ORDER BY turn DESC LIMIT 1
                """, runId, round, id);
            if (fields.Text("targetId") != step.Text("targetId") || latest.Text("id") != fields.Text("targetId"))
                throw new DeskError("최신 판본에 대한 응답이 아니에요. 다시 시도해 주세요.");
            if (target.Text("provider") == provider) throw new DeskError("판본을 쓴 좌석은 그 판본에 응답할 수 없어요.");
        }
        var question = Agreement.Question(ledger, Language);
        if (verdict == "agree" && question == null) Agreement.Accept(ledger, target!.Str("provider"));
        Exec("UPDATE designSteps SET verdict=?,issues=? WHERE id=?", verdict, Json(fields["issues"]), id);
        Exec("UPDATE jointDesigns SET ledger=? WHERE runId=?", Json(ledger), runId);
        if (verdict == "agree")
        {
            if (question != null)
            {
                Exec("UPDATE designSteps SET status='question',verdict=NULL,question=? WHERE id=?", Json(question), id);
                return;
            }
            Exec("UPDATE jointDesigns SET outcome=? WHERE runId=?", ledger.Any(i => i.Text("state") == "userDecided") ? "userDecided" : "agreed", runId);
            CompleteRun(runId, Obj(new { author = target!["provider"], text = AgreedText(target, provider, turn, ledger) }));
        }
        else if (question != null || turn < group.Int("maxTurns")) DesignStep(runId, round, "response", Other(provider), id, turn + 1, question);
        else
        {
            Exec("UPDATE jointDesigns SET outcome='unresolved' WHERE runId=?", runId);
            CompleteRun(runId, Obj(new { author = provider, text = UnresolvedText(result.Str("text"), provider, turn, ledger) }));
        }
    }
}
