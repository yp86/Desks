namespace Desks;

internal sealed partial class Store
{
    public void FinishBuild(JObject run, JObject result) => Tx(() =>
    {
        string id = run.Str("id");
        var attempt = run.Child("build").Require("종료된 구현 시도예요.");
        var s = BuildState(id);
        long version = DecisionVersion(run.Str("projectId"));
        bool current = s.Child("attempt").Text("id") == attempt.Text("id");
        if (current && version != s.Long("decisionVersion") && !result.Flag("interrupted") && !result.Flag("holdsLease"))
        {
            RecordBuild(id, "outdatedDecision", new
            {
                attempt, response = result.Flag("raw") ? result["raw"] : result["report"], decisionVersion = s["decisionVersion"], current = version
            });
            s["needsPlan"] = true;
        }
        bool mismatch = attempt.Text("stage") is "implement" or "review" && !AgreedPlan(id, s);
        if (result.Child("publication") is { } publication && !mismatch && current && s.Text("phase") == "implement")
            result = Publish(id, s, result, publication);
        if (current) s["terminationPending"] = result.Flag("holdsLease");
        string? disposition = Settle(id, s, attempt, result, mismatch);
        if (disposition is null or "late" or "conflict") return;
        string phase = s.Str("phase");
        if (phase == "review" && attempt.Text("stage") == "implement" && !s.Flag("attempt") && result.Flag("version"))
        {
            Reserve(s);
            s["dispatch"] = true;
        }
        if (phase == "start" || attempt.Text("stage") == "checkPlan" && phase == "implement") s["lease"] = false;
        if (ExecutionRules.HoldAfterStop(s)) s["lease"] = true;
        if (phase == "unresolved" && s.ArrayOf("partialIntents").Count > 0)
        {
            s["lease"] = false;
            s["message"] = s.Str("message") + " " + Msg("원본에 남은 변경은 부분 적용 대조 기록에서 확인해 주세요.");
        }
        if (!s.Flag("attempt") && phase is "implement" or "review" && !s.Flag("lease")) s["queuedAt"] = Now();
        SaveBuild(id, s);
        if (Run(id).Text("status") == "running" && phase is "done" or "unresolved" or "cancelled")
            CompleteRun(id, Obj(new { status = phase == "cancelled" ? "cancelled" : "completed", text = BuildReport(s) }));
    });

    private JObject Publish(string id, JObject s, JObject result, JObject publication)
    {
        var body = publication.Child("versionBody");
        string? version = body == null ? s.Text("version") : RecordBuild(id, "version", body);
        var nextInput = (publication.Child("inputBody") ?? new JObject()).With(new { version, criteria = s["criteriaVersion"] });
        bool unchanged = s.Flag("input") && version == s.Text("version") && Json(BuildRecord(id, s.Str("input"))["body"]) == Json(nextInput);
        string input = unchanged ? s.Str("input") : RecordBuild(id, "input", nextInput);
        if (body != null) s.Assign(new { outsidePaths = body["outsidePaths"], uncertainPaths = body.ArrayOf("uncertainPaths") });
        if (!publication["externalOrigins"].Missing()) s["externalOrigins"] = publication["externalOrigins"];
        s.Assign(new
        {
            partialIntents = new JArray(), partialEdits = new JArray(), expected = RecordBuild(id, "applied", publication["archive"]!),
            externalPaths = new JArray(), merges = new JObject(), requiredMerges = new JArray(), mergeApprovals = new JArray(), mergeChoice = (JObject?)null
        });
        return Obj(new { version, input }).Assign(result.Pick("report"));
    }

    private string? Settle(string id, JObject s, JObject attempt, JObject result, bool planMismatch)
    {
        string fingerprint = Archive.Digest(Json(result));
        if (One("SELECT 1 FROM buildReceipts WHERE attempt=? AND fingerprint=?", attempt["id"], fingerprint) != null) return null;
        string disposition = ExecutionRules.Disposition(s, attempt, result, planMismatch);
        if (disposition == "late" && Equal(s["phase"], attempt["stage"]) && Equal(s["version"], attempt["version"]) &&
            Equal(s["input"], attempt["input"]) && One("""
                SELECT 1 FROM buildRecords WHERE runId=? AND kind='receipt' AND json_extract(body,'$.attempt.id')=?
                  AND json_extract(body,'$.disposition')='accepted'
                """, id, attempt["id"]) != null) disposition = "conflict";
        var receipt = Obj(new { attempt, result, disposition });
        var next = Obj(s);
        if (disposition == "superseded") Replan(next);
        else if (disposition == "drift") ResolveDrift(next, attempt, result);
        else if (disposition == "accepted")
        {
            try { AcceptResult(id, next, attempt, result, receipt); }
            catch (DeskError e)
            {
                receipt["disposition"] = "invalid";
                next = Obj(s);
                Pause(next, "blocked", Msg(e.Message));
            }
        }
        if (disposition == "accepted" && next.Flag("needsPlan") && next.Text("phase") == "review" && !next.Flag("pending")) Replan(next);
        string recordId = RecordBuild(id, "receipt", receipt);
        Exec("INSERT INTO buildReceipts VALUES(?,?,?)", attempt["id"], fingerprint, recordId);
        s.Assign(next);
        return receipt.Text("disposition");
    }

    private static JArray Absorb(JObject s, JArray paths) =>
        new(s.ArrayOf("absorbed").Values<string>().Concat(paths.Values<string>()).Distinct().TakeLast(500));

    private void ResolveDrift(JObject s, JObject attempt, JObject result)
    {
        if (result.Text("drift") == "input" && result.Flag("newInput") && s.Int("autoInputs") < (result.Flag("unrelated") ? 5 : 1))
        {
            s.Assign(new
            {
                input = result["newInput"], autoInputs = s.Int("autoInputs") + 1, attempt = (JObject?)null,
                absorbed = Absorb(s, result.ArrayOf("changedPaths"))
            });
        }
        else if (result.Text("drift") == "submission" && attempt.Text("stage") is "implement" or "review" && s.Int("autoIncludes") < 2)
        {
            s.Assign(new
            {
                absorbed = Absorb(s, result.ArrayOf("driftPaths")), autoIncludes = s.Int("autoIncludes") + 1,
                includeExternal = true, phase = "implement", attempt = (JObject?)null, message = ""
            });
            s.ArrayOf("clarifications").Add(string.Join("\n", result.ArrayOf("driftPaths").Select(v => "- " + v)
                .Prepend(result.Str("message")).Where(v => v.Length != 0)));
        }
        else
        {
            Pause(s, "drift", result.Flag("message") ? result.Str("message") : Msg("원본이 바뀌었어요."), attempt.Str("stage"));
            s.Assign(new { driftKind = result["drift"], driftPaths = result.ArrayOf("driftPaths") });
        }
    }

    private void AcceptResult(string id, JObject s, JObject attempt, JObject result, JObject receipt)
    {
        if (result.Child("question") is { } q)
        {
            Pause(s, "question", q.Str("text"), attempt.Str("stage"));
            if (q.ArrayOf("questions").Count > 0) s["questions"] = q["questions"];
            if (attempt.Text("stage") == "implement" && result.Child("mergeChoice") is { } merge && merge.Flag("recordId") && merge.Flag("signature"))
                s.Assign(new { questionKind = "merge", mergeChoice = merge });
        }
        else if (result.Flag("error")) Pause(s, "blocked", result.Str("error"));
        else switch (s.Text("phase"))
        {
            case "plan": ProposePlan(s, result); break;
            case "checkPlan": CheckPlan(id, s, attempt, result); break;
            case "implement":
                if (!result.Flag("version") || !result.Flag("input")) throw new DeskError("보관된 제출 판본과 검증 입력이 필요해요.");
                if (!Equal(s["version"], result["version"])) s.Assign(new { number = s.Int("number") + 1, autoInputs = 0 });
                s.Assign(new
                {
                    version = result["version"], input = result["input"], phase = "review", attempt = (JObject?)null, message = "", pending = (string?)null
                });
                break;
            case "review": ReviewSubmission(id, s, attempt, result, receipt); break;
        }
    }

    private string BuildReport(JObject s)
    {
        var lines = new List<string>();
        string Title(JObject a) => Unit(s, a.Int("unit")).Str("title");
        foreach (var a in s.Rows("approved"))
        {
            string approval = DeferredLabel(a);
            if (approval == "") approval = a.Text("reviewer") switch
            {
                "user" => Msg("사용자 인수"), "held" => Msg("미합의 진행"), _ => Msg("승인 {reviewer}", a)
            };
            lines.Add(a.Flag("skipped") ? Msg("{title} · 앞 단위 미합의로 보류", new { title = Title(a) }) :
                Msg("{title} · v{number} 제출 {writer} / {approval}", new { title = Title(a), number = a["number"], writer = a["writer"], approval }));
        }
        foreach (var a in s.Rows("approved").Where(a => a.Flag("version")))
        {
            void Scope(string scope) => lines.Add(Msg("{title} · {scope}", new { title = Title(a), scope }));
            if (!a.Flag("outsidePaths")) Scope(Msg("편집 범위 미지정"));
            else if (a.ArrayOf("outsidePaths").Count > 0)
                Scope(Msg("편집 범위 밖 변경 · {paths}", new { paths = string.Join(", ", a.ArrayOf("outsidePaths").Values<string>()) }));
            if (a.ArrayOf("uncertainPaths").Count > 0)
                Scope(Msg("범위 밖 파일의 편집 주체 확인 필요 · {paths}", new { paths = string.Join(", ", a.ArrayOf("uncertainPaths").Values<string>()) }));
        }
        var kinds = s.Rows("approved").Select(a => a.Text("reviewer")).ToHashSet();
        bool done = s.Text("phase") == "done";
        string heading = done ? Msg(kinds.Contains("held") ? "일부 단위 미합의 포함" :
            kinds.Overlaps(["criterion", "environment", "deferred"]) ? "확인이 필요한 기준이 남았어요" :
            kinds.Contains("external") ? "일부 단위는 작업 밖 원인으로 넘김" : kinds.Contains("user") ? "사용자 인수 포함" : "전 단위 합의 완료") : BuildLabel(s);
        int count = s.ArrayOf("followUps").Count;
        if (count > 0)
        {
            if (done) heading += " · " + Msg("확인 필요 {count}건", new { count });
            lines.Add(Msg("확인 필요"));
            lines.AddRange(s.Rows("followUps").Select(f => "- " + FollowUpTitle(f) + " · " + f.Str("detail")));
        }
        if (s.Flag("message")) lines.Add(s.Str("message"));
        return string.Join("\n", lines.Prepend(heading));
    }
}
