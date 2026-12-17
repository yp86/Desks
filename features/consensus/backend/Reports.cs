using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    private string IssueLine(JObject issue)
    {
        var concession = issue.Child("concession") ?? Agreement.LastConcession(issue);
        string? detail = issue.Text("decision") ?? issue.Text("acceptedPosition");
        if (!issue.Flag("decision") && issue.Text("state") == "conceded" && concession != null)
        {
            string note = Msg("{provider} 양보: {reason}", new { provider = ProviderLabel(concession.Text("provider")), reason = concession.Text("reason") });
            detail = string.IsNullOrEmpty(detail) ? note : detail + " · " + note;
        }
        string title = issue.Str("id") + " " + issue.Str("topic");
        if (issue.Str("id").StartsWith("Q:", StringComparison.Ordinal))
        {
            string question = Regex.Replace(issue.Str("topic"), @"\s+", " ").Trim();
            title = Regex.Replace(question.Length > 100 ? question.Clip(99) + "…" : question, @"[\\\x60*_\[\]<>]", @"\$&");
        }
        string state = issue.Text("state") switch
        {
            "agreed" => "합의", "conceded" => "양보", "userDecided" => "사용자 결정", "open" => "남은 쟁점", _ => "결정 필요"
        };
        return $"- **{title}** ({Msg(state)})" + (string.IsNullOrEmpty(detail) ? "" : ": " + detail);
    }

    internal string AgreedText(JObject target, string provider, int turn, List<JObject> ledger)
    {
        var note = Msg("v{version} 작성 {author} · 동의 {responder} · 응답 {turn}턴", new
        {
            version = target.Int("turn") + 1, author = ProviderLabel(target.Text("provider")), responder = ProviderLabel(provider), turn
        });
        return string.Join("\n\n", target.Str("text"), "---", "## " + Msg("합의 기록"), note) +
            (ledger.Count > 0 ? "\n\n" + string.Join("\n", ledger.Select(IssueLine)) : "");
    }

    private string UnresolvedText(string text, string provider, int turn, List<JObject> ledger)
    {
        static bool Open(JObject issue) => issue.Text("state") is "open" or "needsUser";
        int version = turn + 1;
        var positions = new List<string>();
        foreach (var issue in ledger.Where(Open))
        {
            var lines = new List<string> { $"### {issue["id"]} {issue["topic"]}" };
            foreach (var s in issue.Child("stance")!.Properties())
                lines.Add($"- **{ProviderLabel(s.Name)}**: {s.Value["position"]}" +
                    (s.Value.Flag("reason") ? " (" + Msg("이유: {reason}", new { reason = s.Value["reason"] }) + ")" : ""));
            if (issue.ArrayOf("evidence").Count > 0) lines.Add("- " + Msg("근거: {evidence}", new { evidence = string.Join(" · ", issue.ArrayOf("evidence").Values<string>()) }));
            positions.Add(string.Join("\n", lines));
        }
        var done = ledger.FindAll(i => !Open(i));
        var parts = new List<string>
        {
            "# " + Msg("미합의 보고"),
            Msg("응답 {turn}턴 안에 합의하지 못했어요. 아래 v{version}({author} 작성)은 상대가 동의하지 않은 문안이에요.",
                new { turn, version, author = ProviderLabel(provider) }),
            "## " + Msg("남은 쟁점"), positions.Count != 0 ? string.Join("\n\n", positions) :
                Msg("원장에 남은 쟁점은 없지만 마지막 수정본에 상대가 동의하지 않았어요.")
        };
        if (done.Count != 0) parts.AddRange(["## " + Msg("정리된 쟁점"), string.Join("\n", done.Select(IssueLine))]);
        parts.AddRange(["## " + Msg("최신 판본 v{version} (미합의)", new { version }), text]);
        return string.Join("\n\n", parts);
    }
}
