using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class BuildRunner
{
    private string Instruction(string text, string? entry = null) =>
        SourceMaterial.MentionFiles(SourceMaterial.MentionBooks(text, notebooks, entry, language), folders);

    private void Context()
    {
        var decisions = store.DecisionsAt(run.Str("projectId"), s.Long("decisionVersion"));
        var parentGoal = s.ContainsKey("parentGoal") ? s.Child("parentGoal") : store.ParentGoalForTask(run.Str("deskId"));
        ctx.Assign(new { attempt = a, request = Instruction(run.Str("prompt"), s.Text("requestEntryId")),
            decisions = decisions.Select(d => d.With(new { text = Instruction(d.Str("text")) })),
            clarifications = s.Strings("clarifications").Select((t, i) =>
                Instruction(t, s.ArrayOf("clarificationEntryIds").ElementAtOrDefault(i).StringValue())),
            findings = s["issues"], message = s["message"], writer = s["writer"], reviewer = s["reviewer"] });
        ctx.Assign(s.Pick("issueTransitions"));
        ctx["claudeCommands"] = s["claudeCommands"].Missing() ? "아직 묻지 않음 · 필요한 테스트를 계획하세요" : s["claudeCommands"];
        if (parentGoal != null) ctx["parentGoal"] = parentGoal;
        if (planning) ctx["units"] = s["units"];
        if (unit.HasValues) ctx["unit"] = unit;
        if (s.Child("design").Flag("text")) ctx["reference"] = "index의 design 항목";
        if (references.Count != 0) ctx["references"] = "index의 references에서 이번 요청의 제안과 리뷰를 찾아 reference 도구로 읽으세요.";
        if (s.Flag("followUps")) ctx["assumptions"] = new JArray(s.Rows("followUps")
            .Where(f => f.Text("kind") == "assumption").Select(f => Obj(new { topic = f["title"], decided = f["detail"] })));
        if (s.Flag("criterionEdits")) ctx["criterionEdits"] = new JArray(s.Rows("criterionEdits")
            .Where(e => !e.Flag("superseded") && (planning || Equal(e["unit"], s["unit"]))));
        var held = s.Rows("followUps").Where(f => f.Text("kind") == "held" && Equal(f["unit"], s["unit"]) && f.Flag("path")).ToList();
        if (held.Count > 0) ctx["heldChanges"] = new JArray(held.Select(f => f["path"]));
        if (s.Child("originalFollowUpScope") is { } old && planning)
        {
            ctx["previousFollowUpItems"] = old["items"];
            ctx["followUpInstructions"] = "이전 선택 항목을 이어가되, 이후에 받은 추가 지시나 프로젝트 결정이 요구하는 범위만 계획에 반영하세요.";
        }
        if (s.Child("followUpScope") is { } scope)
        {
            if (planning)
            {
                ctx["followUpScope"] = scope.Pick("units", "items");
                ctx["followUpInstructions"] = "선택한 확인 항목과 관련 변경을 이어가세요. 원래 단위 번호(unit)는 0부터입니다. 단위가 연결되어 있으면 선택된 단위만 원래 이름과 순서대로 계획하고, dependsOn은 선택한 단위 안에서 1부터 다시 매기세요. 각 단위의 기존 필수 기준과 검증 방법을 유지하고 criterionEdits의 사용자 결정 문구를 적용하세요." +
                    (scope.Flag("decisionsChanged") ? " 이전 결과 이후 바뀐 프로젝트 결정이 기존 기준에 우선합니다. 바뀐 결정과 관련된 기준을 갱신해 두 좌석이 다시 대조하세요." : "");
            }
            else if (stage == "implement")
            {
                var sourceUnit = scope.At("units", s.Int("unit"))["unit"];
                ctx["followUpItems"] = new JArray(scope.Rows("items").Where(f => Equal(f["unit"], sourceUnit) || f["unit"]?.Type != JTokenType.Integer));
            }
        }
        if (SourceMaterial.Books(notebooks, language) is { Length: > 0 } books) ctx["notebookReferences"] = books;
    }

    private string? FollowUpKey() =>
        (s.Child("followUpScope") ?? s.Child("originalFollowUpScope")).Text("runId") is { } parent ?
        string.Join('/', parent, s.Flag("followUpScope") ? "selected" : "replanned", stage, s.Int("unit").ToString()) : null;

    private string InitialPrompt()
    {
        var current = Obj(ctx);
        if (delivery != null)
        {
            if (FollowUpKey() is { } key && delivery.Text("followUp") == key)
                foreach (var field in new[] { "followUpScope", "followUpItems", "previousFollowUpItems", "followUpInstructions" }) current.Remove(field);
            var fresh = SourceMaterial.Books(notebooks, language, delivery.Strings("notebookRefIds"));
            if (fresh.Length != 0) current["notebookReferences"] = fresh;
            else current.Remove("notebookReferences");
            bool refresh = delivery.Text("folderHash") != folderHash;
            if (!refresh || !run.Str("prompt").Contains("@[")) current.Remove("request");
            current["decisions"] = new JArray(ctx.Rows("decisions").Where(d => d.Long("version") > delivery.Long("decisions")));
            current["clarifications"] = new JArray(ctx.ArrayOf("clarifications").Where((_, i) =>
                i >= delivery.Int("clarifications") || refresh && s.ArrayOf("clarifications")[i].ToString().Contains("@[")));
            if (ctx.Flag("userChecks") && delivery.Flag("userChecks"))
                current["userChecks"] = new JArray(ctx.Rows("userChecks").Where(c => !delivery.Strings("userChecks").Contains(c.Str("recordId"))));
            if (Equal(delivery["criteria"], a["criteria"]) && Equal(delivery["unit"], s["unit"])) current.Remove("unit");
            if (planning && delivery.Text("unavailableHash") == unavailableHash) current.Remove("unavailableInputs");
        }
        bool send = (folders.Count != 0 || delivery.Flag("folderHash")) && delivery.Text("folderHash") != folderHash;
        return Prompt(current, send ? folderPrompt : null);
    }

    private void SaveSession(string session)
    {
        var receipt = Obj(new { unit = s["unit"], criteria = a["criteria"], decisions = s["decisionVersion"],
            clarifications = s.ArrayOf("clarifications").Count, folderHash });
        if (ctx.Flag("userChecks")) receipt["userChecks"] = new JArray(ctx.Rows("userChecks").Select(c => c["recordId"]));
        if (unavailableHash != null) receipt["unavailableHash"] = unavailableHash;
        if (FollowUpKey() is { } followUp) receipt["followUp"] = followUp;
        if (notebooks.Count > 0) receipt["notebookRefIds"] = new JArray(notebooks.Select(SourceMaterial.DeliveryKey));
        var sessions = Obj(s.Child("sessions") ?? new());
        sessions[sessionKey] = Obj(new { id = session, delivery = receipt });
        Patch(new { sessions });
    }

    private void ReviewContext()
    {
        source = InputFiles;
        outside = Paths(InputFiles).Where(n => !protectedPaths.Contains(n) && !FileNames.IsPrivate(n) && !Same(BaselineFiles[n], InputFiles[n])).Take(50).ToList();
        if (outside.Count != 0) ctx["outsideChanges"] = new JArray(outside);
        ctx.Assign(new { submitted = protectedPaths, report = version!["report"], merges = version.ArrayOf("merges"),
            userChecks = store.BuildUserChecks(id, s.Str("version"), s.Str("input")) });
        if (ReviewInputs.Scope(store, id, s, input, CurrentFiles) is { } scope) ctx["reviewScope"] = scope;
        if (unit.Rows("criteria").Any(c => c.Text("method") == "userCheck"))
            ctx["userCheckInstructions"] = "직접 확인은 현재 판본과 검증 입력의 기준별 최신 사용자 관찰을 따르세요. 같은 세션에서는 새 기록만 전달합니다. 필수 기준이 실패하면 관찰을 근거로 수정을 요청하세요. 기록이 없는 기준은 사용자에게 요청하지 말고 판정에서 제외한 채 나머지 기준만 검토하세요. 제외한 기준은 구현이 끝난 뒤 사용자에게 따로 보고합니다.";
    }

    private JObject? Drift(JObject? response)
    {
        var driftPaths = protectedPaths.Where(n => !Same(version!.Child("files")?[n], CurrentFiles[n])).ToArray();
        var data = new JObject();
        if (response != null) data["response"] = response;
        if (driftPaths.Length > 0) return data.Assign(new { drift = "submission", driftPaths,
            message = Message("v{number}을 제출했을 때와 지금의 프로젝트 파일이 달라요.", new { number = version!["number"] }) });
        var selected = ReviewInputs.Selected(unit, CurrentFiles, protectedPaths);
        var changes = Changes(InputFiles, selected.Child("files")!);
        bool same = Same(input["environment"], selected["environment"]);
        if (changes.Count == 0 && same) return null;
        var named = unit.Rows("criteria").SelectMany(c => c.Strings("inputs")).ToHashSet();
        bool unrelated = same && !changes.Any(named.Contains);
        data.Assign(new { drift = "input", message = Message("검증 입력이 달라졌어요."), changedPaths = changes.Take(200), unrelated });
        if (unrelated ? s.Int("autoInputs") < 5 : !s.Flag("autoInputs"))
            data["newInput"] = Save("input", selected.With(new { version = s["version"], criteria = a["criteria"] }));
        return data;
    }
}
