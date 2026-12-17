namespace Desks;

internal static class PlanRules
{
    public static bool Content(string? text) => !string.IsNullOrWhiteSpace(text);
    private static bool Arguments(JToken? value) => value is JArray args && args.Count > 0 && args.All(v => Content(v.StringValue()));

    public static JArray Validate(JToken? raw, string language, JObject? s = null)
    {
        string Message(string text, object? args = null) => Messages.Format(language, text, args);
        if (raw is not JArray units || units.Count == 0) throw new DeskError(Message("하나 이상의 작업 단위가 필요해요."));
        for (int i = 0; i < units.Count; i++)
        {
            string label = Message("단위 {unit}", new { unit = i + 1 }) +
                (Content(units[i].Text("title")) ? " · " + units[i].Text("title") : "");
            DeskError Invalid(string reason, string? criterion = null, object? args = null) =>
                new(string.Join(" · ", new[] { label, criterion, Message(reason, args) }.Where(Content)));
            if (units[i] is not JObject unit || !Content(unit.Text("title")) || unit.ArrayOf("criteria").Count == 0)
                throw Invalid("단위 이름과 인수 기준이 필요해요.");
            if (unit.ContainsKey("prepare") && (unit["prepare"] is not JArray prep || prep.Any(argv => !Arguments(argv))))
                throw Invalid("준비 명령과 인수를 확인해 주세요.");
            if (unit.ContainsKey("editPaths"))
            {
                if (unit["editPaths"] is not JArray paths || paths.Any(v => v.StringValue() == "*") && paths.Count != 1)
                    throw Invalid("편집 경로는 파일 목록 또는 * 하나로 적어 주세요.");
                if (paths.Any(v => v.StringValue() != "*" && !FileNames.IsValid(v.StringValue())))
                    throw Invalid("편집할 파일의 프로젝트 상대 경로를 확인해 주세요.");
            }
            if (unit.ContainsKey("dependsOn") && (unit["dependsOn"] is not JArray deps ||
                deps.Any(n => n.Type != JTokenType.Integer || (double)n < 1 || (double)n > i)))
                throw Invalid("먼저 끝나야 하는 앞 단위의 번호를 확인해 주세요.");
            var ids = new HashSet<string>();
            foreach (var value in unit.ArrayOf("criteria"))
            {
                string id = value.Str("id");
                if (value is not JObject c || !Content(id) || !ids.Add(id) || !Content(c.Text("expect")) ||
                    c["required"]?.Type != JTokenType.Boolean || c.Text("method") is not ("inspect" or "command" or "userCheck"))
                    throw Invalid("기준 ID·방법·필수 여부·기대 결과를 확인해 주세요.", id);
                if (c.Text("method") == "command" && !Arguments(c["argv"])) throw Invalid("검증 명령과 인수를 지정해 주세요.", id);
                if (c.ContainsKey("inputs") && c["inputs"] is not JArray) throw Invalid("검증할 입력 경로를 확인해 주세요.", id);
                if (c.ArrayOf("inputs").Count == 0) c["inputs"] = new JArray("*");
                if (c.ArrayOf("inputs").Any(n => n.StringValue() != "*" && !FileNames.IsValid(n.StringValue())))
                    throw Invalid("지원하지 않는 파일 경로예요.", id);
            }
            if (!unit.Rows("criteria").Any(c => c.Flag("required")))
                throw Invalid("완료를 판단할 필수 검증 기준이 하나도 없어요. 제출된 기준은 {criteria}입니다.",
                    args: new { criteria = string.Join(", ", unit.Rows("criteria").Select(c => c.Text("id"))) });
        }
        var edits = s.Rows("criterionEdits").Where(e => !e.Flag("superseded")).ToList();
        foreach (var edit in edits)
        {
            int unit = edit.Int("unit");
            string? criterion = edit.Text("criterion");
            var target = units.ElementAtOrDefault(unit).Rows("criteria").FirstOrDefault(c => c.Text("id") == criterion);
            if (target.Text("expect") != edit.Text("after")) throw new DeskError(Message("단위 {unit} · {criterion}에 사용자 결정 문구를 적용해 주세요: {expect}",
                new { unit = unit + 1, criterion, expect = edit["after"] }));
        }
        var scope = s.Child("followUpScope");
        var previous = scope.Rows("units").ToList();
        if (previous.Count == 0 || !scope.Rows("items").All(f => previous.Any(u => Equal(u["unit"], f["unit"])))) return units;
        var titles = previous.Select(u => u.Child("definition").Text("title")).ToList();
        if (!titles.SequenceEqual(units.Select(u => u.Text("title"))))
            throw new DeskError(Message("이어가는 단위의 이름과 순서를 유지해 주세요: {titles}", new { titles = string.Join(", ", titles) }));
        static HashSet<string?> Inputs(JObject c) => c.ArrayOf("inputs").Count == 0 ? ["*"] : c.ArrayOf("inputs").Values<string>().ToHashSet();
        for (int i = 0; i < previous.Count; i++)
        {
            var def = previous[i].Child("definition")!;
            string title = def.Str("title");
            var deps = previous.Select((u, index) => (u, index)).Where(x =>
                def.ArrayOf("dependsOn").Any(n => (int)n == x.u.Int("unit") + 1)).Select(x => x.index + 1);
            if (!units[i].ArrayOf("dependsOn").Values<int>().Order().SequenceEqual(deps))
                throw new DeskError(Message("{title} 단위가 의존하는 선택 항목을 확인해 주세요.", new { title }));
            if (scope.Flag("decisionsChanged")) continue;
            foreach (var prior in def.Rows("criteria").Where(c => c.Flag("required")))
            {
                string id = prior.Str("id");
                var current = units[i].Rows("criteria").FirstOrDefault(c => c.Text("id") == id);
                var edit = edits.Find(e => e.Int("unit") == i && e.Text("criterion") == id);
                if (current == null || !current.Flag("required") || current.Text("method") != prior.Text("method") ||
                    current.Text("expect") != (edit.Text("after") ?? prior.Text("expect")) || current.Str("contains") != prior.Str("contains") ||
                    !Inputs(current).SetEquals(Inputs(prior)) || current.Text("method") == "command" && !Equal(current["argv"], prior["argv"]))
                    throw new DeskError(Message("{title} · {id}의 합의된 필수 기준과 검증 방법을 유지해 주세요.", new { title, id }));
            }
        }
        return units;
    }

    public static JArray Transitions(JObject s, JArray units, JToken? changes, string language)
    {
        var choices = (changes as JArray ?? []).OfType<JObject>().ToList();
        if (changes != null && (changes is not JArray items || items.Count != choices.Count ||
            choices.Select(c => c.Text("issue")).Distinct().Count() != choices.Count ||
            choices.Any(c => !s.Rows("issues").Any(i => i.Text("id") == c.Text("issue")) || !Content(c.Text("reason")))))
            throw new DeskError("열린 지적마다 한 가지 기준 변경과 이유를 지정해 주세요.");
        int unit = s.Int("unit");
        var result = new JArray();
        foreach (var issue in s.Rows("issues"))
        {
            string id = issue.Str("id");
            var before = issue.Child("criteriaDefinition") ?? s.ArrayOf("units")[unit].Rows("criteria").FirstOrDefault(c => c.Text("id") == issue.Text("criterion"));
            var criteria = units[unit].Rows("criteria");
            bool same = criteria.Any(c => c.Text("id") == issue.Text("criterion") && Equal(c, before));
            var choice = choices.Find(c => c.Text("issue") == id);
            if (!same && choice == null) throw new DeskError(id + "의 새 기준 또는 폐기 이유를 계획에 적어 주세요.");
            var target = choice == null ? issue["criterion"] : choice["criterion"];
            var after = criteria.FirstOrDefault(c => Equal(c["id"], target));
            if (target?.Type != JTokenType.Null && after == null) throw new DeskError(id + "에 연결할 기준이 없어요.");
            result.Add(Obj(new
            {
                issue = id, from = issue.Long("criteriaVersion", s.Long("criteriaVersion")), to = s.Long("criteriaVersion") + 1,
                before, after, reason = choice.Text("reason") ?? Messages.Format(language, "동일 기준 유지")
            }));
        }
        return result;
    }
}
