namespace Desks;

internal sealed partial class Store
{
    private static void AddFollowUps(JObject s, IEnumerable<JObject> items)
    {
        var list = Items(s, "followUps");
        string[] match = ["unit", "version", "input", "criteriaVersion", "kind", "title", "detail", "criterion", "issueId", "repro", "location"];
        foreach (var item in items)
        {
            var current = item.With(s.Pick("unit", "version", "input", "number", "criteriaVersion"));
            var repeated = current.Flag("problemKey") ? list.OfType<JObject>().FirstOrDefault(f =>
                Equal(f["unit"], s["unit"]) && Equal(f["problemKey"], current["problemKey"])) : null;
            if (repeated != null)
            {
                if (repeated.Flag("proofRecord") && Equal(repeated["proofRecord"], current["proofRecord"]) ||
                    new[] { "version", "input", "attempt", "detail" }.All(k => Equal(repeated[k], current[k]))) continue;
                var previous = Obj(repeated);
                previous.Remove("history");
                previous.Remove("id");
                repeated.Remove("confirmed");
                repeated.Remove("continued");
                repeated.Remove("manualCheck");
                repeated.Assign(current);
                Items(repeated, "history").Add(previous);
            }
            else if (!list.OfType<JObject>().Any(f => match.All(k => Equal(f[k], current[k]))))
                list.Add(current.Assign(new { id = Uid() }));
        }
    }

    private void Advance(JObject s, string reviewer)
    {
        var approved = s.ArrayOf("approved");
        approved.Add(s.Pick("unit", "criteriaVersion", "version", "input", "number", "writer").Assign(new
        {
            reviewer, outsidePaths = s["outsidePaths"], uncertainPaths = s.ArrayOf("uncertainPaths")
        }));
        s["unit"] = s.Int("unit") + 1;
        foreach (string key in new[] { "attempt", "version", "input", "base", "expected", "workspace", "pending", "mergeChoice" }) s[key] = null;
        s.Assign(new
        {
            number = 0, issues = new JArray(), verdicts = 0, autoInputs = 0, autoIncludes = 0, lease = false, externalPaths = new JArray(),
            merges = new JObject(), mergeApprovals = new JArray(), includeExternal = false, message = ""
        });
        var held = approved.Where(a => a.Text("reviewer") == "held").Select(a => a.Int("unit")).ToHashSet();
        while (s.Int("unit") < s.ArrayOf("units").Count && Unit(s, s.Int("unit")).ArrayOf("dependsOn").Any(n => held.Contains((int)n - 1)))
        {
            int unit = s.Int("unit");
            AddFollowUps(s, [Obj(new
            {
                kind = "unresolved", title = Msg("{title} · 앞 단위 미합의로 보류", new { title = Unit(s, unit).Text("title") }),
                detail = Msg("앞 단위가 미합의로 넘어가 이 단위는 시작하지 않았어요. 앞 단위를 정리한 뒤 이어서 구현해 주세요.")
            })]);
            approved.Add(s.Pick("unit", "criteriaVersion", "version", "input", "number", "writer").Assign(new { reviewer = "held", skipped = true }));
            held.Add(unit);
            s["unit"] = unit + 1;
        }
        s["phase"] = s.Int("unit") == s.ArrayOf("units").Count ? "done" : "implement";
        if (s.Flag("nextRole")) s.Assign(new { writer = s["nextRole"], reviewer = Other(s.Str("nextRole")), nextRole = (string?)null });
        s.Assign(new
        {
            issueSerial = 0, externalOrigins = new JObject(), originHistoryLoaded = false, partialIntents = new JArray(), partialEdits = new JArray(),
            outsidePaths = (JArray?)null, uncertainPaths = new JArray(), issueTransitions = new JArray()
        });
        if (s.Text("phase") == "implement") CheckReviewer(s);
    }

    private int PlanRejections(string id, JObject s)
    {
        if (s.ContainsKey("planRejections") || !s.Flag("planReviews")) return s.Int("planRejections");
        return One("""
            SELECT count(*) AS n FROM (
              SELECT json_extract(body,'$.result.agree') AS agreed FROM buildRecords
              WHERE runId=? AND kind='receipt' AND json_extract(body,'$.attempt.stage')='checkPlan'
                AND json_extract(body,'$.disposition')='accepted' AND json_type(body,'$.result.agree') IN ('true','false')
              ORDER BY rowid DESC LIMIT ?) WHERE agreed=0
            """, id, s["planReviews"]).Int("n");
    }

    private void ProposePlan(JObject s, JObject result)
    {
        var proposed = PlanRules.Validate(result["units"], Language, s);
        int unit = s.Int("unit");
        for (int i = 0; i < Math.Min(unit, proposed.Count); i++)
        {
            var scope = proposed[i].ArrayOf("editPaths");
            if (s.ArrayOf("units")[i]["editPaths"] == null && (scope.Count == 0 || scope.Any(v => v.StringValue() == "*")))
                ((JObject)proposed[i]).Remove("editPaths");
        }
        if (unit > 0 && (proposed.Count <= unit || !proposed.Take(unit).SequenceEqual(s.ArrayOf("units").Take(unit), JToken.EqualityComparer)))
            throw new DeskError("이미 인수한 앞 단위의 기준을 보존해 주세요.");
        s["issueTransitions"] = PlanRules.Transitions(s, proposed, result["issueChanges"], Language);
        foreach (var transition in s.Rows("issueTransitions"))
        {
            var issue = s.Rows("issues").First(f => Equal(f["id"], transition["issue"]));
            issue.Assign(new { criteriaVersion = transition["from"], criteriaDefinition = transition["before"] });
        }
        s.Assign(new
        {
            units = proposed, criteriaVersion = s.Int("criteriaVersion") + 1, agreedCriteriaVersion = (int?)null,
            phase = "checkPlan", attempt = (JObject?)null, message = s.Str("preflightError")
        });
        foreach (var edit in s.Rows("criterionEdits").Where(e => !e.Flag("superseded") && !e.Flag("appliedCriteriaVersion")))
            edit["appliedCriteriaVersion"] = s["criteriaVersion"];
    }

    private void CheckPlan(string id, JObject s, JObject attempt, JObject result)
    {
        if (result["agree"]?.Type != JTokenType.Boolean) throw new DeskError("계획에 대한 동의 여부가 필요해요.");
        s["attempt"] = null;
        s["message"] = result.Str("reason");
        var unit = Unit(s, s.Int("unit")).Require("검토할 단위 계획을 먼저 작성해 주세요.");
        bool forced = !result.Flag("agree");
        if (forced)
        {
            s["agreedCriteriaVersion"] = null;
            s["planRejections"] = PlanRejections(id, s) + 1;
            if (s.Int("planRejections") < 2) { s["phase"] = "plan"; return; }
            string reason = result.Flag("reason") ? result.Str("reason") : Msg("이유를 남기지 않았어요.");
            bool reviewerOwns = OwnerOf(id) == attempt.Text("provider");
            AddFollowUps(s, [Obj(new
            {
                kind = "unresolved", title = Msg("{title} · 계획 미합의", new { title = unit["title"] }),
                detail = Msg(reviewerOwns ? "계획 검토 AI가 두 번 반대했어요: {reason} · 공책 담당 AI의 의견이라 반대 이유를 구현 지시에 더해 진행했어요." :
                    "계획 검토 AI가 두 번 반대했어요: {reason} · 공책 담당 AI의 계획으로 진행했어요.", new { reason })
            })]);
            if (reviewerOwns) s.ArrayOf("clarifications").Add(Msg("계획 검토자가 반대한 이유를 구현에 반영하세요: {reason}", new { reason }));
        }
        foreach (var change in s.Rows("issueTransitions"))
        {
            var issue = s.Rows("issues").First(f => Equal(f["id"], change["issue"]));
            if (change.Child("after") is { } after) issue.Assign(new { criterion = after["id"], criteriaVersion = change["to"], criteriaDefinition = after });
            else issue.Remove();
            var record = change.With(new { unit = s["unit"], reviewer = attempt["provider"] });
            if (forced) record["forced"] = true;
            RecordBuild(id, "issueTransition", record);
        }
        s.Assign(new
        {
            agreedCriteriaVersion = s["criteriaVersion"], planRejections = 0, issueTransitions = new JArray(),
            phase = s.Text("scope") == "plan" && !s.Flag("started") && !s.Flag("unit") && !s.Flag("base") ? "start" : "implement",
            message = s.Str("preflightError")
        });
        if (s.Text("phase") != "implement") return;
        if (s.Flag("preflightError")) Pause(s, "blocked", s.Str("preflightError"), "implement");
        else CheckReviewer(s);
    }
}
