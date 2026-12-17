using System.Text.RegularExpressions;

namespace Desks;

internal static class Agreement
{
    private static bool Closed(string? state) => state is "agreed" or "conceded" or "userDecided";
    internal static DeskError Invalid(string message, JObject result) =>
        new(message, details: result.Text("text") is { } responseText ? Obj(new { responseText }) : null);

    public static JObject Fields(JObject result, string stage, bool mustRevise = false)
    {
        if (result.Text("status") != "completed" || stage is not ("version" or "response")) return new JObject();
        static bool Content(string? text) => !string.IsNullOrWhiteSpace(text) && text.Length <= 20000;
        var answer = result.Rows("issues").FirstOrDefault(i => i.Str("id").StartsWith("Q:", StringComparison.Ordinal));
        if (answer != null) throw Invalid(answer.Str("id").Clip(64) + "은 일반 질문의 답변 ID예요. issues에서 빼고 사용자 결정을 판본에 반영해 주세요.", result);
        var ids = new HashSet<string>();
        if (result["issues"] is not JArray items || items.Count > 40 || items.Any(i =>
            i is not JObject item || !Regex.IsMatch(item.Str("id"), @"^[a-zA-Z0-9_-]{1,32}\z") || !ids.Add(item.Str("id")) ||
            !Content(item.Text("topic")) || !Content(item.Text("position")) ||
            item.Text("move") is not ("keep" or "change" or "agree" or "concede" or "needsUser") ||
            item.Text("reason") is not { Length: <= 20000 } || item["evidence"] is not JArray evidence ||
            evidence.Count > 40 || evidence.Any(e => e.StringValue() is not { Length: <= 4000 })))
            throw Invalid("합의 응답의 쟁점 형식을 확인해 주세요.", result);
        if (items.Any(i => i.Text("move") == "concede" && i.Str("reason").Trim() == "")) throw Invalid("양보한 쟁점에는 이유가 필요해요.", result);
        if (stage == "version") return result.Pick("issues");
        if (result.Text("verdict") is not ("agree" or "revise") || result.Text("targetId") == null)
            throw Invalid("합의 응답에 판정과 대상 판본이 없어요.", result);
        if (mustRevise && result.Text("verdict") != "revise") throw Invalid("사용자 결정을 반영한 새 판본 전문을 revise로 제출해 주세요.", result);
        return result.Pick("issues", "verdict", "targetId");
    }

    internal static JObject? LastConcession(JObject issue)
    {
        var last = issue.Child("stance")?.Properties().Where(p => p.Value.Text("move") == "concede")
            .OrderByDescending(p => p.Value.Long("turn")).FirstOrDefault();
        return last == null ? null : Obj(new { provider = last.Name, reason = last.Value.Text("reason"), turn = last.Value["turn"] });
    }

    // A repeated position without new evidence on consecutive turns is a deadlock.
    // Only the freshly loaded round is modified. Invalid replies roll back the entire transaction.
    public static void Merge(List<JObject> ledger, JObject fields, string provider, int turn)
    {
        int order = ledger.Select(i => i.Child("lastMove")).Where(m => m.Int("turn", -1) == turn)
            .Select(m => m.Int("order") + 1).DefaultIfEmpty().Max();
        string? verdict = fields.Text("verdict");
        foreach (var item in fields.Rows("issues"))
        {
            int index = order++;
            string id = item.Str("id"), move = item.Str("move");
            var existing = ledger.Find(i => i.Text("id") == id);
            var current = existing ?? Obj(new
            {
                id, topic = item.Str("topic").Trim(), state = "open", stance = new JObject(),
                evidence = new JArray(), lastTurn = turn, lastMove = (JObject?)null
            });
            bool closed = Closed(current.Text("state"));
            if (verdict == "agree" && (move == "change" || move == "keep" && !closed))
                throw new DeskError("동의 응답에 아직 다투는 쟁점이 있어요. 고칠 점이 있으면 수정으로 응답해야 해요.");
            if (current.Text("state") == "userDecided")
            {
                if (move is "change" or "needsUser") throw new DeskError(id + "은 사용자가 이미 결정한 쟁점이에요.");
                continue;
            }
            var evidence = current.ArrayOf("evidence");
            var added = item.ArrayOf("evidence").Values<string>().Select(e => e!.Trim()).Where(e => e.Length > 0)
                .Distinct().Where(e => !evidence.Any(v => v.StringValue() == e)).ToList();
            if (closed && move == "keep" && (added.Count == 0 || verdict == "agree")) continue;
            if (closed && move is "change" or "needsUser" && added.Count == 0) throw new DeskError(id + "을 다시 열려면 새 근거가 필요해요.");
            if (existing == null) ledger.Add(current);
            bool firm = move == "keep" && existing != null && added.Count == 0;
            var stance = current.Child("stance")!;
            var other = stance.Child(Other(provider));
            if (move == "agree" && current.Text("state") == "conceded" && !current.Flag("concession")) current["concession"] = LastConcession(current);
            string position = item.Str("position").Trim(), reason = item.Str("reason").Trim();
            stance[provider] = Obj(new { position, move, reason, turn, firm, opened = existing == null });
            if (existing != null && move is "change" or "concede") current["lastMove"] = Obj(new { provider, move, turn, order = index });
            foreach (string value in added) evidence.Add(value);
            current["lastTurn"] = turn;
            if (move == "agree" && closed) continue;
            current["state"] = move switch { "agree" => "agreed", "concede" => "conceded", "needsUser" => "needsUser", _ => "open" };
            if (Closed(current.Text("state")))
            {
                if (!closed) current["acceptedPosition"] = position;
                if (move == "concede") current["concession"] = Obj(new { provider, reason, turn });
            }
            else
            {
                current.Remove("acceptedPosition");
                current.Remove("concession");
            }
            current["deadlock"] = firm && other.Flag("firm") && other.Int("turn") == turn - 1;
            if (current.Flag("deadlock")) current["state"] = "needsUser";
        }
    }

    public static void Accept(List<JObject> ledger, string provider)
    {
        foreach (var issue in ledger.Where(i => i.Text("state") == "open"))
            issue.Assign(new { state = "agreed", acceptedPosition = issue.Child("stance").Child(provider).Text("position") });
    }

    public static JObject Summary(IEnumerable<JObject> ledger)
    {
        var counts = Obj(new { agreed = 0, conceded = 0, open = 0, needsUser = 0, userDecided = 0 });
        JObject? lastMove = null;
        foreach (var issue in ledger)
        {
            var key = issue.Str("state");
            counts[key] = counts.Int(key) + 1;
            if (issue.Child("lastMove") is { } move && (lastMove == null || move.Int("turn") > lastMove.Int("turn") ||
                (move.Int("turn") == lastMove.Int("turn") && move.Int("order") >= lastMove.Int("order"))))
                lastMove = move.With(issue.Pick("id", "topic"));
        }
        return Obj(new { counts, lastMove });
    }

    internal static JObject? Question(List<JObject> ledger, string language)
    {
        var needsUser = ledger.FindAll(i => i.Text("state") == "needsUser");
        return needsUser.Count == 0 ? null : Obj(new
        {
            text = Messages.Format(language, "두 AI가 정하지 않고 사용자에게 넘긴 쟁점이에요."), options = new JArray(),
            issues = needsUser.Select(i => new
            {
                id = i["id"], topic = i["topic"], deadlock = i.Flag("deadlock"),
                stances = i.Child("stance")!.Properties().Select(s => new { provider = s.Name, position = s.Value["position"], reason = s.Value["reason"] })
            })
        });
    }
}
