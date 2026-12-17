using System.Text.RegularExpressions;

namespace Desks;

internal static partial class Review
{
    public const int RoundLimit = 5;
    public static string Label(string? type) => type switch
    {
        "implementation" => "구현", "design" => "설계", "idea" => "아이디어",
        _ => throw new DeskError("합의 리뷰의 유형, 요청, 판본, 자료를 확인해 주세요.")
    };

    public static JObject Fields(JObject result, JObject review, JObject? turn)
    {
        bool Evidence(JToken? value, bool bounded) => value is JArray evidence && (!bounded || evidence.Count <= 4) &&
            evidence.All(e => e.Text("source") is { } name && review.Child("sources")!.ContainsKey(name) &&
                !string.IsNullOrWhiteSpace(e.Text("location")) && (!bounded || e.Str("location").Length <= 250));
        int count = result.Text("status") == "decision" || turn.Flag("round") ? 0 : 3;
        if (result["answers"] is not JArray answers || answers.Count != count ||
            answers.Any(a => a is not JObject obj || string.IsNullOrWhiteSpace(a.Text("judgment")) ||
                string.IsNullOrWhiteSpace(a.Text("reason")) || !Evidence(obj["evidence"], false)))
            throw Agreement.Invalid("합의 리뷰의 질문별 판단과 근거를 확인해 주세요.", result);
        if (turn == null) return result.Pick("status", "answers");
        var known = turn.Rows("issues").Select(i => i.Str("id")).ToHashSet();
        bool completed = result.Text("status") == "completed";
        if (completed && !Equal(result["targetId"], turn["targetId"]) || result["issues"] is not JArray issues ||
            !completed && issues.Count != 0 || !Equal(result["noIssues"], completed && issues.Count == 0) || issues.Count > known.Count + 8)
            throw Agreement.Invalid("합의 리뷰의 대상과 쟁점 목록을 확인해 주세요.", result);
        var seen = new HashSet<string>();
        var validated = new JArray();
        static bool Within(string? text) => !string.IsNullOrWhiteSpace(text) && text.Length <= 800;
        foreach (var value in issues)
        {
            string? id = value.Text("id"), same = value.Text("sameAs"), verdict = value.Text("verdict");
            if (value is not JObject item || id == null || same == null || id != "" && (!known.Contains(id) || !seen.Add(id)) ||
                same != "" && (id == "" || same == id || !known.Contains(same)) || !Within(item.Text("topic")) ||
                !Within(item.Text("condition")) || !Within(item.Text("reason")) || verdict is not ("change" or "keep" or "withdraw") ||
                (verdict == "change" ? !Within(item.Text("direction")) : item.Text("direction") != "") || id == "" && verdict == "withdraw" ||
                !Evidence(item["evidence"], true))
                throw Agreement.Invalid("합의 리뷰의 쟁점 ID, 판단, 수정 방향과 근거를 확인해 주세요.", result);
            validated.Add(item.Pick("id", "sameAs", "topic", "condition", "verdict", "direction", "reason")
                .Assign(new { evidence = item.Rows("evidence").Select(e => e.Pick("source", "location")) }));
        }
        if (completed && seen.Count != known.Count) throw Agreement.Invalid("빠진 쟁점을 확인하고 각각 판단을 남겨 주세요.", result);
        return result.Pick("status", "answers", "targetId", "noIssues").Assign(new { issues = validated });
    }

    // Merge aliases only when both reviewers report the same pair. Preserve
    // every origin and withdrawal through transitive merges and new rounds.
    public static List<JObject> Update(List<JObject> ledger, List<JObject> replies, int turn)
    {
        var indexes = ledger.Select((i, index) => (i, index)).ToDictionary(p => p.i.Str("id"), p => p.index);
        int[] parents = Enumerable.Range(0, ledger.Count).ToArray();
        int Root(int index)
        {
            while (index != parents[index]) index = parents[index];
            return index;
        }
        IEnumerable<(int, int)> Pairs(JObject reply) => reply.Rows("issues").Where(i => i.Flag("sameAs")).Select(i =>
        {
            int a = indexes[i.Str("id")], b = indexes[i.Str("sameAs")];
            return (Math.Min(a, b), Math.Max(a, b));
        });
        foreach (var (left, right) in Pairs(replies[0]).Intersect(Pairs(replies[1])))
        {
            int a = Root(left), b = Root(right);
            parents[Math.Max(a, b)] = Math.Min(a, b);
        }
        var additions = new List<JObject>();
        var positions = new Dictionary<(string Id, string Provider), JObject>();
        foreach (var reply in replies)
        {
            int index = 0;
            string provider = reply.Str("provider");
            foreach (var item in reply.Rows("issues"))
            {
                index++;
                var position = item.Pick("topic", "condition", "verdict", "direction", "reason", "evidence");
                if (item.Flag("id")) positions[(item.Str("id"), provider)] = position;
                else
                {
                    string id = $"{provider}-{turn}-{index}";
                    var origin = Obj(new { id, provider, turn }).Assign(position);
                    additions.Add(Obj(new
                    {
                        id, topic = position["topic"], state = "open", origins = new[] { origin },
                        positions = new JObject { [provider] = new JArray(position) }
                    }));
                }
            }
        }
        var merged = new Dictionary<int, JObject>();
        for (int i = 0; i < ledger.Count; i++)
        {
            var issue = ledger[i];
            int key = Root(i);
            if (!merged.TryGetValue(key, out var entry))
                merged[key] = entry = issue.Pick("id", "topic").Assign(new
                {
                    state = "open", origins = new JArray(), positions = new { codex = new JArray(), claude = new JArray() }
                });
            foreach (var origin in issue.Rows("origins")) entry.ArrayOf("origins").Add(origin);
            foreach (var withdrawal in issue.Rows("withdrawals")) ((JArray)(entry["withdrawals"] ??= new JArray())).Add(withdrawal);
            foreach (string provider in Providers)
                entry.Child("positions").ArrayOf(provider).Add(positions[(issue.Str("id"), provider)]);
        }
        static string Direction(JObject position) => Regex.Replace(position.Str("direction").Trim(), @"\s+", " ");
        foreach (var issue in merged.Values)
        {
            var all = Providers.SelectMany(p => issue.Child("positions").Rows(p)).ToList();
            if (all.All(p => p.Text("verdict") == "change" && Direction(p) == Direction(all[0])))
                issue.Assign(new { state = "agreed", direction = all[0]["direction"] });
            else if (all.All(p => p.Text("verdict") is "keep" or "withdraw"))
            {
                var withdrawals = issue.ArrayOf("withdrawals");
                foreach (var p in issue.Rows("origins").Select(o => o.Str("provider")).Distinct())
                {
                    var withdrawal = issue.Child("positions").Rows(p).FirstOrDefault(v => v.Text("verdict") == "withdraw");
                    if (withdrawal != null && !withdrawals.Any(w => w.Text("provider") == p))
                        withdrawals.Add(Obj(new { provider = p }).Assign(withdrawal));
                }
                issue["state"] = withdrawals.Count > 0 ? "withdrawn" : "agreed";
                if (withdrawals.Count > 0) issue["withdrawals"] = withdrawals;
            }
        }
        return [.. merged.Values, .. additions];
    }
}
