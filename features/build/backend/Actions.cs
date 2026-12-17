namespace Desks;

internal sealed partial class Store
{
    private const string SameRequest = "같은 요청 ID의 내용이 달라요.";
    private const string InvalidFollowUp = "확정할 항목을 확인해 주세요.";

    private bool PriorAction(string runId, JObject data, JObject s, bool recorded)
    {
        if (!data.Flag("requestId")) return false;
        if (recorded && One("SELECT body FROM buildRecords WHERE id=? AND runId=? AND kind='user'", data["requestId"], runId) is { } existing)
        {
            var saved = ParseObject(existing.Str("body"));
            var fields = new List<string> { "text", "action", "questionId", "criterionExpect" };
            if (data.Text("action") is "answer" or "userCheck") fields.Add("criterion");
            if (data.Text("action") == "userCheck") fields.AddRange(["pass", "stamp"]);
            if (fields.Any(k => !Equal(saved[k], data[k]))) throw new DeskError(SameRequest);
            return true;
        }
        if (data.Text("action") == "verifyFollowUp" &&
            s.Rows("followUps").FirstOrDefault(f => f.Child("manualCheck").Text("requestId") == data.Text("requestId")) is { } done)
        {
            var check = done.Child("manualCheck");
            if (!Equal(done["id"], data["followUpId"]) || check.Text("text") != data.Text("text")?.Trim() ||
                !SameFiles(check.Str("entryId"), data["files"])) throw new DeskError(SameRequest);
            return true;
        }
        return false;
    }

    public bool BuildAction(JObject data, JToken? retired = null, JObject? providers = null) => Tx(() =>
    {
        string id = data.Str("runId"), desk = data.Str("deskId"), action = data.Str("action");
        var run = Run(id);
        var s = BuildState(id);
        TaskOnDesk(run.Text("deskId"));
        var target = s.Pick("unit", "version", "input");
        if (run.Text("deskId") != desk || data.ContainsKey("files") && data["files"] is not JArray ||
            data.ArrayOf("files").Count > 0 && action != "verifyFollowUp") throw new DeskError("공책과 첨부를 확인해 주세요.");
        bool message = data.Flag("requestId") && action is "instruct" or "answer";
        bool recorded = message || action == "userCheck" && data.Flag("requestId");
        if (PriorAction(id, data, s, recorded)) return true;
        if (!message && !Equal(s["stamp"], data["stamp"])) throw new DeskError("현재 판본과 작업 상태를 다시 확인해 주세요.");
        bool running = run.Text("status") == "running";
        bool finished = s.Flag("cancelledFollowUps") && run.Text("status") == "cancelled" ||
            run.Text("status") == "completed" && s.Text("phase") is "done" or "unresolved";
        if (running && s.Flag("stopRequested") && action != "cancel") throw new DeskError("중단 요청의 종료 확인을 먼저 마쳐 주세요.");
        if (running) RunningAction(run, s, data, retired, providers);
        else if (finished && action == "verifyFollowUp") VerifyFollowUp(s, data, target);
        else if (finished && action is "confirmFollowUps" or "continueFollowUps") ConfirmFollowUps(s, data);
        else if (action is "extend" or "accept" && s.Text("phase") == "unresolved" && run.Text("status") == "completed")
            id = ExtendBuild(run, s, action);
        else throw new DeskError("현재 단계에서 사용할 수 없는 동작이에요.");

        string text = data.Str("text");
        if (message || action is "instruct" or "criteria" or "answer" &&
            (FileMention.NotebookTokens(text).Count != 0 || ReferencedIds(text).Any()))
        {
            string entryId = Entry(desk, "user", action == "answer" ? "answer" : "supplement", text, id);
            Items(s, "notebookReferenceEntryIds").Add(entryId);
            int count = s.ArrayOf("clarifications").Count;
            if (count > 0)
            {
                var ids = Items(s, "clarificationEntryIds");
                while (ids.Count < count) ids.Add(JValue.CreateNull());
                ids[count - 1] = entryId;
            }
        }
        var record = data.Pick("action", "text", "criterion", "criterionExpect", "questionId");
        if (action == "userCheck") record.Assign(data.Pick("pass", "stamp"));
        RecordBuild(id, "user", record.Assign(target), recorded ? data.Text("requestId") : null);
        s["queuedAt"] = Now();
        SaveBuild(id, s);
        return true;
    });

    private void RunningAction(JObject run, JObject s, JObject data, JToken? retired, JObject? providers)
    {
        string action = data.Str("action"), phase = s.Str("phase"), id = run.Str("id");
        int unit = s.Int("unit");
        string? text = data.Text("text");
        var definition = Unit(s, unit).Rows("criteria").FirstOrDefault(c => c.Text("id") == data.Text("criterion"));
        void CheckSeats(bool swap) => CheckBuildFast(s.Rows("seats").ToList(), providers,
            s.Str(swap ? "reviewer" : "writer"), s.Str(swap ? "writer" : "reviewer"), true, "running");
        switch (action)
        {
            case "swap" when unit + 1 < s.ArrayOf("units").Count:
                if (!s.Flag("nextRole")) CheckSeats(true);
                s["nextRole"] = s.Flag("nextRole") ? null : s["reviewer"];
                break;
            case "instruct":
                bool merge = ActiveMerge(s) != null;
                ReopenPlan(s);
                s.ArrayOf("clarifications").Add(Body(text, "추가 지시"));
                s["needsPlan"] = true;
                if (!s.Flag("pending") && (merge || !s.Flag("attempt") && phase is "plan" or "checkPlan" or "implement" or "review" or "start" || s.Flag("dispatch")))
                    Replan(s);
                break;
            case "criteria" when !s.Flag("attempt") && phase is "question" or "blocked" or "drift" or "start":
                if (data.Flag("criterion")) RequestEdit(s, unit, definition, text);
                else ReopenPlan(s);
                s.ArrayOf("clarifications").Add(Required(text, "바뀐 기준"));
                Replan(s);
                break;
            case "allow" or "deny" when phase == "question" && s.Text("questionKind") == "reviewPermission" && s["claudeCommands"].Missing():
                s.Assign(new { claudeCommands = action == "allow", phase = "implement", message = "" });
                CheckReviewer(s);
                break;
            case "assign" when !s.Flag("base") && phase == "question" && s.Text("questionKind") == "reviewPermission":
                CheckSeats(true);
                s.Assign(new
                {
                    questionKind = (string?)null, agreedCriteriaVersion = (int?)null, writer = s["reviewer"], reviewer = Other(s.Str("reviewer")),
                    phase = "checkPlan", message = Msg("역할이 바뀌었어요. 같은 기준을 확인해 주세요.")
                });
                break;
            case "continue" when phase == "start":
                CheckSeats(false);
                s.Assign(new { started = true, phase = "implement" });
                break;
            case "retry" when phase is "blocked" or "question" or "drift":
            case "answer" when data.Flag("requestId") && data.Flag("questionId") && phase == "question" && !s.Flag("questionKind") &&
                data.Text("questionId") == (s.Text("questionId") ?? s.Text("attentionId")):
                string? answer = phase == "question" ? Body(text, "답변") : text?.Trim();
                bool include = phase == "drift" && text == "include";
                var lines = new List<string> { s.Str("message") };
                if (phase == "drift") lines.AddRange(s.ArrayOf("driftPaths").Select(v => "- " + v));
                if (!include && !string.IsNullOrEmpty(answer)) lines.Add(Msg("사용자 답변 · {answer}", new { answer }));
                s.ArrayOf("clarifications").Add(string.Join("\n", lines.Where(l => l != "")));
                if (phase == "drift" && s.Text("driftKind") == "input") s["autoInputs"] = 0;
                if (action == "answer" && (data.Flag("criterion") || data.Flag("criterionExpect")))
                {
                    RequestEdit(s, unit, definition, data.Text("criterionExpect"));
                    Replan(s);
                }
                else if (include) s.Assign(new { includeExternal = true, phase = "implement" });
                else s["phase"] = s["resume"];
                s["message"] = "";
                s["attempt"] = null;
                break;
            case "merge" when ActiveMerge(s) is { } choice:
                Items(s, "mergeApprovals").Add(choice["signature"]!);
                s.Assign(new { message = "", phase = "implement" });
                break;
            case "userCheck" when CanUserCheck(s) && definition.Text("method") == "userCheck":
                if (data["pass"]?.Type != JTokenType.Boolean) throw new DeskError("직접 확인 결과의 통과 또는 실패를 선택해 주세요.");
                RecordBuild(id, "userCheck", s.Pick("version", "input").Assign(new
                {
                    criterion = data["criterion"], method = "userCheck", provider = "user", explicitResult = true,
                    pass = data["pass"], observation = Required(text, "확인한 결과")
                }));
                s.Assign(new { phase = "review", message = "" });
                break;
            case "cancel" when !s.Flag("attempt") && (Truth(retired) || !s.Flag("pending") && !s.Flag("terminationPending")):
                CancelBuild(run, s, retired as JObject);
                break;
            default: throw new DeskError("현재 단계에서 사용할 수 없는 동작이에요.");
        }
    }
}
