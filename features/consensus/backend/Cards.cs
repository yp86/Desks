namespace Desks;

internal sealed partial class Store
{
    private static readonly string[] BlindCodes = ["quota", "connection", "timeout", "temporary", "login", "model", "long", "format", "identity", "unknown"];

    public List<JObject> BlindChoices(string? deskId, string? runId = null)
    {
        var groups = All("""
            SELECT r.id runId,r.deskId,r.status,s.outcome selected,json_extract(s.baseline,'$.blindFirst') first
            FROM runs r JOIN jointDesigns s ON s.runId=r.id WHERE r.purpose='blindChoice'
            AND (r.id=? OR ? IS NULL AND (r.status='running' OR r.deskId=?)) ORDER BY r.rowid
            """, runId, runId, deskId);
        return groups.Select(g =>
        {
            var steps = All("SELECT provider,status,text,attempt FROM designSteps WHERE runId=? ORDER BY provider<>?", g["runId"], g["first"]);
            int received = steps.Count(s => s.Text("status") == "completed");
            int failed = steps.Count(s => s.Text("status") == "failed");
            string status = g.Text("status") == "cancelled" ? "cancelled" : g.Flag("selected") ? "revealed" :
                received == 2 ? "ready" : received + failed == 2 ? "failed" : "writing";
            var cards = new JArray();
            if (status is "ready" or "revealed" && g.Text("deskId") == deskId)
            {
                foreach (var step in steps)
                {
                    string text = step.Str("text");
                    var lines = text.Split('\n', 2);
                    var card = Obj(new { slot = cards.Count == 0 ? "A" : "B", text, title = lines[0], reason = lines.ElementAtOrDefault(1)?.Trim() ?? "" });
                    if (g.Flag("selected")) card["provider"] = step["provider"];
                    cards.Add(card);
                }
            }
            var failureReasons = steps.Where(s => s.Text("status") == "failed")
                .Select(s => BlindCodes.Contains(s.Text("text")) ? s.Str("text") : "unknown").Distinct().Order(StringComparer.Ordinal);
            return g.Pick("runId", "deskId", "selected").Assign(new
            {
                status, received, failed, cards, failureReasons, attentionVersion = steps.Sum(s => s.Int("attempt"))
            });
        }).ToList();
    }

    private List<JObject> StoredLedger(string runId, JObject group)
    {
        var ledger = Parse(group.Str("ledger", "[]")).OfType<JObject>().ToList();
        var missing = ledger.Where(i => !i.Str("id").StartsWith("Q:", StringComparison.Ordinal) && !i.ContainsKey("lastMove"))
            .ToDictionary(i => i.Str("id"));
        if (missing.Count == 0) return ledger;
        var seen = new HashSet<string>();
        foreach (var issue in missing.Values) issue["lastMove"] = null;
        foreach (var step in All("SELECT turn,provider,issues FROM designSteps WHERE runId=? AND round=? AND issues IS NOT NULL ORDER BY turn,rowid",
            runId, group["round"]))
        {
            string provider = step.Str("provider");
            int turn = step.Int("turn"), order = 0;
            foreach (var item in Parse(step.Str("issues")).OfType<JObject>())
            {
                string id = item.Str("id"), move = item.Str("move");
                if (missing.TryGetValue(id, out var issue) && seen.Contains(id) && move is "change" or "concede" &&
                    issue.Child("stance").Child(provider).Int("turn", -1) >= turn)
                    issue["lastMove"] = Obj(new { provider, move, turn, order });
                seen.Add(id);
                order++;
            }
        }
        return ledger;
    }

    private JObject LedgerSummary(JObject group)
    {
        var result = group.Pick("runId", "maxTurns");
        if (group.Text("purpose") != "consensus") return result;
        return result.Assign(Agreement.Summary(StoredLedger(group.Str("runId"), group)));
    }
}
