namespace Desks;

internal sealed partial class Store
{
    private static JObject? Unit(JObject state, int index) =>
        state.ArrayOf("units").ElementAtOrDefault(index) as JObject ?? state.Child("cancelledUnits").Child(index.ToString());

    private static JObject? ActiveMerge(JObject s) =>
        s.Text("phase") == "question" && s.Text("questionKind") == "merge" && s.Text("resume") == "implement"
        && !s.Flag("needsPlan") && Equal(s["agreedCriteriaVersion"], s["criteriaVersion"]) && s.Child("mergeChoice").Flag("signature")
            ? s.Child("mergeChoice") : null;

    internal static bool CanUserCheck(JObject s) => !s.Flag("stopRequested") && s.Flag("version") && !s.Flag("pending")
        && s.Text("resume") == "review" && s.Text("phase") is "question" or "blocked"
        && Unit(s, s.Int("unit")).Rows("criteria").Any(c => c.Text("method") == "userCheck");

    private bool AgreedPlan(string runId, JObject s)
    {
        if (Unit(s, s.Int("unit")) == null || s.Int("criteriaVersion") < 1) return false;
        if (s.ContainsKey("agreedCriteriaVersion")) return Equal(s["agreedCriteriaVersion"], s["criteriaVersion"]);
        return One("""
            WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT json_extract(b.state,'$.parentRun')
              FROM buildRuns b JOIN chain ON chain.id=b.runId)
            SELECT json_extract(body,'$.result.agree') AS agreed FROM buildRecords WHERE runId IN (SELECT id FROM chain)
              AND kind='receipt' AND json_extract(body,'$.disposition')='accepted' AND json_extract(body,'$.attempt.stage')='checkPlan'
              AND json_extract(body,'$.attempt.criteria')=? AND json_type(body,'$.result.agree') IN ('true','false')
            ORDER BY rowid DESC LIMIT 1
            """, runId, s["criteriaVersion"]).Int("agreed") == 1;
    }

    private bool CanAcceptBuild(string runId, JObject s)
    {
        if (s.Text("phase") != "unresolved" || s.Text("resume") != "implement" || s.Int("verdicts") != 3 ||
            !s.Flag("version") || !s.Flag("input") || s.Flag("needsPlan") || ExecutionRules.HoldAfterStop(s) || !AgreedPlan(runId, s)) return false;
        long current = One("SELECT coalesce(max(d.version),0) AS current FROM decisions d JOIN runs r ON r.projectId=d.projectId WHERE r.id=?", runId)
            .Long("current");
        if (s.Long("decisionVersion", -1) != current) return false;
        var row = One("""
            SELECT json_extract(body,'$.attempt') AS attempt FROM buildRecords
            WHERE runId=? AND kind='receipt' AND json_extract(body,'$.disposition')='accepted'
              AND json_extract(body,'$.attempt.stage')='review' AND json_extract(body,'$.result.verdict')='revise'
            ORDER BY rowid DESC LIMIT 1
            """, runId);
        return TryParse(row.Text("attempt")) is JObject a && Equal(a["unit"], s["unit"]) && Equal(a["criteria"], s["criteriaVersion"])
            && Equal(a["version"], s["version"]) && Equal(a["input"], s["input"]) && Equal(a["provider"], s["reviewer"]);
    }

    private string BuildLabel(JObject s) => Msg(s.Text("phase") switch
    {
        "plan" => "단위 계획 작성", "checkPlan" => "단위 기준 검토", "implement" => "구현", "review" => "검토",
        "start" => "구현 시작 대기", "question" => "사용자 결정 대기", "blocked" => "다시 확인 필요", "drift" => "외부 편집 확인",
        "unresolved" => s.Text("resume") == "plan" ? "계획 미합의" : "제출 판본 미합의",
        "done" => "완료", "cancelled" => "중단", _ => ""
    });

    private string DeferredLabel(JObject unit)
    {
        var causes = unit.ArrayOf("causes");
        if (causes.Count == 0) causes = new JArray(unit.Str("reviewer"));
        return string.Join(" · ", causes.Select(c => c.StringValue() switch
        {
            "external" => Msg("작업 밖 원인으로 넘김"), "criterion" => Msg("기준 문구 확인 필요"),
            "environment" => Msg("실행 환경 확인 필요"), _ => null
        }).Where(s => s != null));
    }

    private string FollowUpTitle(JObject item) => string.Join(" · ", new[]
    {
        item["unit"]?.Type == JTokenType.Integer ? Msg("단위 {unit}", new { unit = item.Int("unit") + 1 }) : null,
        item.Int("number") > 0 ? Msg("제출 v{number}", new { number = item.Int("number") }) : null,
        item.Text("title")
    }.Where(s => !string.IsNullOrEmpty(s)));

    private JObject BuildCard(JObject row)
    {
        var s = ReadBuildState(row.Str("state"));
        var merge = ActiveMerge(s);
        string runId = row.Str("runId"), phase = s.Str("phase");
        var card = s.Pick("phase", "unit", "writer", "reviewer", "number", "version", "input", "verdicts", "questionKind",
            "claudeCommands", "message", "stamp", "nextRole");
        if (Unit(s, s.Int("unit"))?.Text("title") is { } title) card["title"] = title;
        if (phase == "unresolved") card["planUnresolved"] = s.Text("resume") == "plan";
        if (s.Child("followUpScope") is { } scope)
            card["followUpUnits"] = new JArray(scope.Rows("units").Select(u => u.Child("definition").Text("title")));
        if (phase == "drift") card.Assign(new { driftKind = s.Text("driftKind"), driftPaths = s.ArrayOf("driftPaths") });
        if ((s.Text("questionId") ?? s.Text("attentionId")) is { } question) card["questionId"] = question;
        var followUps = s.Rows("followUps").Select(f =>
        {
            var follow = f.With(new { label = FollowUpTitle(f) });
            if (f.Text("kind") == "criterion") follow["currentCriterionExpect"] = Unit(s, f.Int("unit")).Rows("criteria")
                .FirstOrDefault(c => c.Text("id") == f.Text("criterion")).Text("expect");
            return follow;
        });
        var approved = s.Rows("approved").Select(a => a.With(new
        {
            title = Unit(s, a.Int("unit")).Text("title"), deferredLabel = DeferredLabel(a)
        }));
        return card.Assign(new
        {
            runId, label = BuildLabel(s), total = s.ArrayOf("units").Count, outsidePaths = s["outsidePaths"],
            uncertainPaths = s.ArrayOf("uncertainPaths"),
            summary = row.Flag("summaryStatus") ? new
            {
                status = row.Text("summaryStatus"), model = row.Text("summaryModel"), effort = row.Text("summaryEffort"),
                result = TryParse(row.Text("summaryResult")), resultModel = row.Text("resultModel"),
                resultEffort = row.Text("resultEffort"), error = row.Text("summaryError")
            } : null,
            planPending = phase is "plan" or "checkPlan" || (phase is "question" or "blocked" or "unresolved" && s.Text("resume") is "plan" or "checkPlan"),
            canAccept = CanAcceptBuild(runId, s), questions = s.ArrayOf("questions"), criterionEdits = s.ArrayOf("criterionEdits"),
            permissionPending = s.Text("questionKind") == "reviewPermission" && s["claudeCommands"].Missing(),
            open = s.ArrayOf("issues").Count, cancelledFollowUps = s.Flag("cancelledFollowUps"), followUps,
            absorbed = s.ArrayOf("absorbed").Count, attentionId = s.Text("attentionId") ?? s.Text("stamp"),
            approved, mergeChoice = merge != null, mergeChoiceId = merge.Text("recordId"),
            canAssign = s.Text("questionKind") == "reviewPermission" && !s.Flag("base"),
            canUserCheck = CanUserCheck(s), stopRequested = s.Flag("stopRequested")
        });
    }
}
