namespace Desks;

internal sealed partial class Store
{
    private void CancelBuild(JObject run, JObject s, JObject? retired)
    {
        string id = run.Str("id");
        var lines = new List<string> { Msg("구현 합의를 중단했어요.") };
        if ((s.Flag("pending") || s.ArrayOf("partialIntents").Count > 0) && !retired.Flag("files"))
            throw new DeskError("적용 중인 원본을 먼저 대조해 주세요.");
        if (s.Flag("version") || s.Flag("workspace") || retired.ArrayOf("files").Count > 0)
        {
            var version = s.Flag("version") ? Obj(new { id = s["version"], number = s["number"] }) : null;
            var comparison = Obj(new { files = new JArray() }).Assign(retired ?? new JObject()).Assign(new
            {
                projectFolder = run["folder"], workspace = retired.Text("workspace") ?? s.Text("workspace"), version
            });
            RecordBuild(id, "cancelComparison", comparison);
            lines.Add(version != null ? Msg("현재 단위 제출 판본 · v{number} ({id})", version) : Msg("현재 단위에 발행된 제출 판본이 없어요."));
            if (comparison.Flag("workspace")) lines.Add(Msg("작업본 위치 · {folder}", new { folder = comparison["workspace"] }));
            if (comparison.ArrayOf("files").Count > 0)
            {
                lines.Add(Msg("비교 기준 · 취소한 적용 제안의 전후 내용과 원본 프로젝트의 현재 파일 ({folder})", run));
                lines.Add(Msg("대조 시각 · {time}", new { time = comparison["comparedAt"] }));
            }
            foreach (var f in comparison.Rows("files"))
            {
                string label = Msg(f.Text("status") switch
                {
                    "applied" => "제안과 일치", "remaining" => "이전 내용과 일치", "changed" => "추가 변경 · 확인 필요", _ => "대조 제외 · 확인 필요"
                });
                lines.Add(label + " · " + f.Str("path") + (f["current"]?.Type == JTokenType.Null ? Msg(" (현재 없는 파일)") : "") +
                    (f.Flag("intent") ? " · " + Msg("적용 제안 {id}", new { id = f["intent"] }) : ""));
            }
        }
        s.Assign(new { phase = "cancelled", lease = false, terminationPending = false });
        var scope = s.Child("followUpScope") ?? s.Child("originalFollowUpScope");
        if (scope != null && !s.Flag("cancelledFollowUps")) RestoreCancelled(s, scope, BuildState(scope.Str("runId")));
        if (s.Flag("cancelledFollowUps"))
            lines.AddRange(s.Rows("followUps").Where(f => !f.Flag("confirmed") && !f.Flag("continued")).Select(f => FollowUpTitle(f) + " · " + f.Str("detail")));
        s["message"] = string.Join("\n", lines);
        CompleteRun(id, Obj(new { status = "cancelled", text = s["message"] }));
    }

    private void VerifyFollowUp(JObject s, JObject data, JObject target)
    {
        var item = s.Rows("followUps").FirstOrDefault(f => Equal(f["id"], data["followUpId"]));
        if (item == null || item.Flag("confirmed") || item.Flag("continued") || item.Text("kind") is not ("criterion" or "environment" or "external" or "userCheck"))
            throw new DeskError(InvalidFollowUp);
        if (data.Text("text") is not { Length: <= 20000 } input || input.Trim() == "" && data.ArrayOf("files").Count == 0)
            throw new DeskError("직접 확인한 내용이나 근거 파일을 추가해 주세요.");
        string text = input.Trim();
        string note = string.Join("\n", new[] { Msg("직접 확인 기록"), FollowUpTitle(item), text }.Where(v => v.Length != 0));
        string entryId = Entry(data.Str("deskId"), "user", "activity", note, data.Text("runId"));
        Bind(data.Str("deskId"), entryId, data["files"]);
        item["confirmed"] = true;
        item["manualCheck"] = Obj(new { entryId, text, verifiedAt = Now() }).Assign(data.Pick("requestId"));
        target.Assign(item.Pick("unit", "version", "input", "criteriaVersion")).Assign(new { followUpId = data["followUpId"], entryId });
    }

    private static void ConfirmFollowUps(JObject s, JObject data)
    {
        bool confirm = data.Text("action") == "confirmFollowUps";
        if (data.Text("text") is not { Length: <= 100000 } text || TryParse(text) is not JArray keys || keys.Count == 0)
            throw new DeskError(InvalidFollowUp);
        foreach (var key in keys)
        {
            if (key.Type != JTokenType.String) throw new DeskError(InvalidFollowUp);
            var matches = s.Rows("followUps").Where(f => Equal(f["id"], key) || f.Str("kind") + "\n" + f.Str("title") == key.StringValue()).ToList();
            if (matches.Count != 1 || matches[0].Flag(confirm ? "continued" : "confirmed")) throw new DeskError(InvalidFollowUp);
            matches[0][confirm ? "confirmed" : "continued"] = true;
        }
    }

    private string ExtendBuild(JObject run, JObject s, string action)
    {
        string id = run.Str("id"), desk = run.Str("deskId");
        if (One("SELECT 1 FROM runs WHERE deskId=? AND rowid>(SELECT rowid FROM runs WHERE id=?)", desk, id) != null)
            throw new DeskError("최신 공책에서 이어가 주세요.");
        if (action == "accept" && !CanAcceptBuild(id, s)) throw new DeskError("합의된 기준으로 세 번째 수정 요청을 받은 현재 제출 판본만 인수할 수 있어요.");
        var task = One("SELECT * FROM tasks WHERE id=?", desk).Require("작업을 찾을 수 없어요.");
        CheckBook(task, Obj(new { revision = task["revision"], expectedOwner = run["provider"] }));
        string source = s.Text("requestEntryId") ?? One("SELECT id FROM entries WHERE runId=? AND kind='request'", id).Str("id");
        var next = Queue(run.Pick("deskId", "provider", "prompt").Assign(new
        {
            purpose = "agreedBuild", refId = run["resultEntryId"], requestId = "continue:" + s.Str("stamp")
        }), joint: true, sources: [source]);
        s["requestEntryId"] = One("SELECT id FROM entries WHERE runId=? AND kind='request'", next["id"]).Text("id");
        Items(s, "notebookReferenceEntryIds").Add(s["requestEntryId"]!);
        s["parentRun"] = id;
        id = next.Str("id");
        s["initialPermission"] = s["claudeCommands"] = Project(run.Text("projectId")).Flag("claudeCommands") ? true : null;
        Exec("INSERT INTO buildRuns VALUES(?,?)", id, Json(s));
        Exec("UPDATE runs SET status='running',decisionVersion=? WHERE id=?", s["decisionVersion"], id);
        if (action == "accept")
        {
            Advance(s, "user");
            if (s.Text("phase") == "done") CompleteRun(id, Obj(new { text = Msg("사용자 인수 포함 · 구현 종료") }));
        }
        else
        {
            s.Assign(new { phase = s["resume"], verdicts = 0, planRejections = 0 });
            if (s.Text("phase") == "implement") CheckReviewer(s);
        }
        return id;
    }
}
