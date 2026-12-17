namespace Desks;

internal sealed partial class Store
{
    public JObject ConsensusReview(string runId) => Read(() =>
    {
        var group = One("""
            SELECT j.*,r.status FROM jointDesigns j JOIN runs r ON r.id=j.runId
            WHERE r.id=? AND r.purpose='consensusReview'
            """, runId).Require("합의 리뷰를 찾을 수 없어요.");
        var baseline = ParseObject(group.Str("baseline"));
        var review = baseline.Child("review")!;
        int completedRounds = One("""
            SELECT coalesce(max(turn),0) n FROM (
                SELECT turn FROM designSteps WHERE runId=? AND stage='reviewExchange' AND status='completed'
                GROUP BY turn HAVING count(*)=2)
            """, runId).Int("n");
        return group.Pick("status", "outcome").Assign(review.Pick("type", "request", "revision")).Assign(new
        {
            fingerprint = baseline["fingerprint"], materials = review.Rows("materials").Select(m => m.Pick("name", "hash")),
            completedRounds, maxRounds = group["maxTurns"], issues = Parse(group.Str("ledger"))
        });
    });

    private JObject LoadReviewTurn(JObject step, JObject group, JObject baseline)
    {
        var review = baseline.Child("review")!;
        var sources = new JObject();
        void Add(string name, string text)
        {
            if (sources.ContainsKey(name) || string.IsNullOrWhiteSpace(name))
                throw new DeskError("합의 리뷰 자료에는 서로 다른 이름과 텍스트 본문이 필요해요.");
            sources[name] = text;
        }
        foreach (var item in review.Rows("materials")) Add(item.Str("name"), item.Str("text"));
        var previous = new List<JObject>();
        int round = step.Int("turn");
        if (round > 0)
        {
            foreach (var s in All("""
                SELECT id,provider,turn,text,issues FROM designSteps
                WHERE runId=? AND round=? AND turn=? AND status='completed' ORDER BY provider
                """, step["runId"], step["round"], round - 1))
            {
                string source = $"@review:{s["provider"]}:{s["turn"]}";
                Add(source, s.Str("text"));
                previous.Add(s.Pick("id", "provider", "turn").Assign(new { source }).Assign(ParseObject(s.Str("issues"))));
            }
        }
        return Obj(new
        {
            consensusReview = review.Pick("type", "request", "revision").Assign(new { sources }),
            reviewTurn = new
            {
                round, targetId = step.Str("targetId"), issues = Parse(group.Str("ledger")), previous,
                answers = step["answers"] as JArray ?? Parse(step.Str("answers")),
                feedback = step.Text("status") == "queued" && step.Flag("attempt") ? step.Str("text").Clip(2000) : ""
            }
        });
    }

    private void SettleReview(JObject step, JObject result)
    {
        string runId = step.Str("runId");
        int turn = step.Int("turn"), round = step.Int("round");
        var group = Group(runId);
        var baseline = ParseObject(group.Str("baseline"));
        var inputs = LoadReviewTurn(step, group, baseline);
        var reviewTurn = inputs.Child("reviewTurn")!;
        var reply = Review.Fields(result, inputs.Child("consensusReview")!, reviewTurn);
        Exec("UPDATE designSteps SET issues=? WHERE id=?", Json(reply.Pick("answers", "issues")), step["id"]);
        var peers = All("""
            SELECT id,provider,text,issues,status FROM designSteps WHERE runId=? AND round=? AND turn=? AND stage=? ORDER BY provider
            """, runId, round, turn, step["stage"]);
        if (peers.Count != 2 || peers.Any(p => p.Text("status") != "completed")) return;
        foreach (var peer in peers) peer["issues"] = ParseObject(peer.Str("issues"))["issues"];
        var ledger = Review.Update(reviewTurn.Rows("issues").ToList(), peers, turn);
        Exec("UPDATE jointDesigns SET ledger=? WHERE runId=?", Json(ledger), runId);
        bool agreed = turn > 0 && ledger.All(i => i.Text("state") != "open");
        if (!agreed && turn < group.Int("maxTurns"))
        {
            foreach (var peer in peers) DesignStep(runId, round, "reviewExchange", Other(peer.Str("provider")), peer.Text("id"), turn + 1);
            return;
        }
        var opening = All("SELECT provider,text FROM designSteps WHERE runId=? AND stage='reviewOpening' ORDER BY provider", runId);
        Exec("UPDATE jointDesigns SET outcome=? WHERE runId=?", agreed ? "agreed" : "unresolved", runId);
        CompleteRun(runId, Obj(new { author = "system", text = ReviewReport(baseline.Child("review")!, ledger, opening, turn, agreed) }));
    }

    private string ReviewReport(JObject review, List<JObject> ledger, List<JObject> opening, int turn, bool agreed)
    {
        static string Evidence(JObject item) => string.Join(", ", item.Rows("evidence").Select(e => e.Str("source") + " " + e.Str("location")));
        static string Suffix(JObject item) => Evidence(item) is { Length: > 0 } note ? " (" + note + ")" : "";
        string Issue(JObject issue)
        {
            string title = Msg(issue.Text("state") switch
            {
                "open" => "이견 남음", "withdrawn" => "철회", _ => issue.Flag("direction") ? "수정 필요" : "수정 사항 없음"
            });
            var lines = new List<string> { $"### {issue["id"]} {issue["topic"]} · {title}" };
            foreach (var origin in issue.Rows("origins"))
                lines.Add("- " + Msg("제안 {who}", new { who = ProviderLabel(origin.Text("provider")) }) +
                    $" · {origin["topic"]} · {origin["condition"]} · {origin["reason"]}" + Suffix(origin));
            if (issue.Flag("direction")) lines.AddRange(["", Msg("합의한 수정 방향") + " · " + issue.Str("direction"), ""]);
            var positions = issue.Child("positions");
            foreach (var w in issue.Rows("withdrawals"))
            {
                string p = w.Str("provider");
                if (!positions.Rows(p).Any(s => s.Text("verdict") == "withdraw" && s.Text("reason") == w.Text("reason")))
                    lines.Add($"- {ProviderLabel(p)} · {Msg("철회")} · {w["reason"]}" + Suffix(w));
            }
            foreach (string provider in Providers)
            {
                string prefix = "- " + ProviderLabel(provider) + " · ";
                if (positions?[provider] == null) lines.Add(prefix + Msg("검토 대기"));
                foreach (var pos in positions.Rows(provider))
                {
                    string verdict = Msg(pos.Text("verdict") switch { "change" => "수정 필요", "keep" => "수정 사항 없음", _ => "철회" });
                    lines.Add(prefix + string.Join(" · ", new[] { verdict, pos.Text("condition"), pos.Text("direction"),
                        pos.Text("reason"), Evidence(pos) }.Where(s => !string.IsNullOrEmpty(s))));
                }
            }
            return string.Join("\n", lines);
        }
        string Issues(bool open)
        {
            string text = string.Join("\n\n", ledger.Where(i => (i.Text("state") == "open") == open).Select(Issue));
            return text.Length > 0 ? text : Msg("없음");
        }
        var parts = new List<string>
        {
            "# " + Msg("합의 리뷰") + " · " + Msg(agreed ? "합의 완료" : "미합의 종료"),
            Msg(Review.Label(review.Text("type"))) + " · " + review.Str("revision") + " · " + Msg("{turn}왕복", new { turn })
        };
        if (review.Rows("materials").Any()) parts.Add(Msg("고정 자료") + " · " + string.Join(", ", review.Rows("materials").Select(m => m.Text("name"))));
        parts.Add("## " + Msg("합의하거나 철회한 쟁점") + "\n\n" + Issues(false));
        parts.Add("## " + Msg("남은 쟁점") + "\n\n" + Issues(true));
        parts.AddRange(opening.Select(p => $"## {ProviderLabel(p.Text("provider"))} · {Msg("첫 독립 리뷰")}\n\n{p["text"]}"));
        return string.Join("\n\n", parts);
    }
}
