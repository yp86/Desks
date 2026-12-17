namespace Desks;

internal sealed partial class Store
{
    private static string? TrimSummary(string? value, int limit) => value?.Length > limit ? value[..limit] + "…" : value;

    private static JArray Bounded(IEnumerable<JObject> items, int budget)
    {
        var list = items.ToArray();
        if (Json(list).Length <= budget) return new JArray(list);
        int first = 0, last = list.Length - 1;
        while (first <= last)
        {
            bool front = first <= list.Length - last - 1;
            budget -= Json(list[front ? first : last]).Length + 1;
            if (budget < 0) break;
            if (front) first++;
            else last--;
        }
        return new JArray(list[..first], Obj(new { omitted = last - first + 1 }), list[(last + 1)..]);
    }

    private static JObject SummaryFlow(JObject e)
    {
        string state = e.Str("disposition");
        var row = Obj(new { stage = e.Text("stage") ?? e.Text("userAction"), by = e.Str("actor", "user") });
        if (!e["unit"].Missing()) row["unit"] = e.Int("unit") + 1;
        if (!e["versionNumber"].Missing()) row["version"] = e["versionNumber"];
        if (state == "accepted")
        {
            if (e.Flag("verdict")) row["decision"] = e.Str("verdict");
            else if (!e["agreed"].Missing()) row["decision"] = e.Flag("agreed") ? "agree" : "revise";
            if (TryParse(e.Text("findings")) is JArray findings)
                row["issues"] = new JArray(findings.Take(6).Select(f => TrimSummary(f.Text("actual"), 240)));
        }
        if (state is "drift" or "superseded" or "invalid")
            row["unapplied"] = state == "drift" ? "원본이나 검증 입력 변경" : state == "superseded" ? "추가 지시로 재검토" : "증거 확인 필요";
        if (e.Flag("criterion")) row["criterion"] = e["criterion"];
        if (!e["pass"].Missing()) row["pass"] = e.Flag("pass");
        if (state is not ("invalid" or "superseded") && e.Text("note") is { Length: > 0 } note)
            row["note"] = TrimSummary(e.Text("kind") == "user" ? FileMention.Map(note, f => f.Label) : note, 900);
        return row;
    }

    private static JObject SummaryUnit(JObject s, JObject unit, int index)
    {
        var approved = s.Rows("approved").FirstOrDefault(a => a.Int("unit") == index);
        var checks = approved.Rows("checks").Select(check =>
        {
            var item = check.Pick("id", "method", "pass", "cause");
            item["by"] = check.Flag("provider") ? check["provider"] : "미실행";
            if (check.ContainsKey("expect")) item["expect"] = TrimSummary(check.Text("expect"), 180);
            if (check.ContainsKey("observation")) item["observation"] = TrimSummary(check.Text("observation"), 350);
            return item;
        });
        var result = Obj(new { unit = index + 1, title = TrimSummary(unit.Text("title"), 240), checks = Bounded(checks, 2400) });
        if (approved != null)
        {
            if (approved.ContainsKey("number")) result["version"] = approved["number"];
            if (approved.ContainsKey("writer")) result["writer"] = approved["writer"];
            if (approved.ContainsKey("causes")) result["deferredCauses"] = approved["causes"];
            if (approved.ArrayOf("causes").Count == 0 && approved.ContainsKey("reviewer")) result["acceptedBy"] = approved["reviewer"];
            foreach (string key in new[] { "outsidePaths", "uncertainPaths" })
                if (approved.ArrayOf(key).Count > 0) result[key] = approved[key];
        }
        return result;
    }

    // Never send file bytes, full command logs or attachments to the summary provider.
    public JObject SummarySource(string runId) => Read(() =>
    {
        var row = One("SELECT state,prompt FROM buildRuns JOIN runs ON runs.id=buildRuns.runId WHERE runId=?", runId)
            .Require("구현 합의를 확인해 주세요.");
        var s = ParseObject(row.Str("state"));
        var events = All("""
            WITH RECURSIVE chain(id) AS (
                SELECT ? UNION SELECT json_extract(b.state,'$.parentRun') FROM buildRuns b JOIN chain ON b.runId=chain.id)
                SELECT kind,coalesce(json_extract(body,'$.attempt.unit'),json_extract(body,'$.unit')) unit,
                  json_extract(body,'$.attempt.stage') stage,json_extract(body,'$.attempt.provider') actor,
                  json_extract(body,'$.disposition') disposition,json_extract(body,'$.result.agree') agreed,json_extract(body,'$.result.verdict') verdict,
                  (SELECT json_extract(v.body,'$.number') FROM buildRecords v WHERE v.id=coalesce(json_extract(event.body,'$.result.version'),
                    json_extract(event.body,'$.attempt.version'),json_extract(event.body,'$.version')) AND v.kind='version') versionNumber,
                  json_extract(body,'$.action') userAction,json_extract(body,'$.criterion') criterion,json_extract(body,'$.pass') pass,
                  coalesce(json_extract(body,'$.result.reason'),json_extract(body,'$.result.question.text'),json_extract(body,'$.result.error'),json_extract(body,'$.result.message'),
                    json_extract(body,'$.result.report'),json_extract(body,'$.text')) note,
                  json_extract(body,'$.result.findings') findings
                FROM buildRecords event WHERE runId IN (SELECT id FROM chain)
                  AND (kind='user' OR (kind='receipt' AND json_extract(body,'$.disposition') IN ('accepted','drift','superseded','invalid'))) ORDER BY rowid
            """, runId);
        var followUps = s.Rows("followUps").Where(f => !f.Flag("confirmed") && !f.Flag("continued")).Select(f =>
        {
            var item = f.Pick("kind", "criterion").Assign(new { title = TrimSummary(f.Text("title"), 200), detail = TrimSummary(f.Text("detail"), 400) });
            if (f["unit"]?.Type == JTokenType.Integer) item["unit"] = f.Int("unit") + 1;
            if (f.Flag("number")) item["version"] = f["number"];
            return item;
        }).ToArray();
        var result = Obj(new { request = TrimSummary(FileMention.Map(row.Str("prompt"), f => f.Label), 1800),
            outcome = s["phase"], message = TrimSummary(s.Text("message"), 800),
            units = Bounded(s.Rows("units").Select((u, i) => SummaryUnit(s, u, i)), 20000),
            flow = Bounded(events.Select(SummaryFlow), 36000) });
        if (followUps.Length > 0) result["followUps"] = new JArray(followUps);
        return result;
    });
}
