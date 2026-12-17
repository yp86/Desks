namespace Desks;

internal sealed partial class Store
{
    private static void ReopenPlan(JObject s)
    {
        if (s.Child("followUpScope") is not { } scope) return;
        s["originalFollowUpScope"] = scope;
        s.Remove("followUpScope");
    }

    internal static void RequestEdit(JObject s, int unit, JObject? criterion, string? expect, JObject? source = null)
    {
        if (criterion == null) throw new DeskError("수정할 기준을 확인해 주세요.");
        string after = Required(expect, "새 기준 문구", 20000);
        if (after == criterion.Text("expect")) throw new DeskError("바꿀 기준 문구를 입력해 주세요.");
        var edits = Items(s, "criterionEdits");
        foreach (var e in edits.OfType<JObject>())
            if (e.Int("unit") == unit && e.Text("criterion") == criterion.Text("id")) e["superseded"] = true;
        edits.Add(Obj(new { unit, criterion = criterion["id"], before = criterion["expect"], after }).Assign(source ?? new JObject()));
    }

    private void PinCriterionEdit(JObject s, JArray ids, JObject change)
    {
        var scope = s.Child("followUpScope");
        string? itemId = change.Text("itemId");
        if (scope == null || !ids.Any(v => v.StringValue() == itemId)) throw new DeskError("수정할 기준을 확인해 주세요.");
        var parent = BuildState(scope.Str("runId"));
        var item = parent.Rows("followUps").FirstOrDefault(f => f.Text("id") == itemId && f.Text("kind") == "criterion");
        int unit = scope.Rows("units").ToList().FindIndex(u => u.Int("unit") == item.Int("unit"));
        if (item == null || unit < 0) throw new DeskError("수정할 기준을 확인해 주세요.");
        var definition = Unit(parent, item.Int("unit")).Rows("criteria").FirstOrDefault(c => c.Text("id") == item.Text("criterion"));
        RequestEdit(s, unit, definition, change.Text("expect"), Obj(new { sourceRun = scope["runId"], sourceItem = itemId }));
        s["requestedCriterionEdit"] = change.Pick("itemId", "expect");
    }

    // Only the immediately preceding build with the same inputs is unambiguous
    // enough to continue without a selection. A changed decision invalidates it.
    private void ContinueBuild(JObject run, JObject s, JObject data, JObject? latest, JArray ids)
    {
        bool same = latest != null && latest.Text("purpose") == "agreedBuild" && latest.Text("folder") == run.Text("folder") &&
            (latest.Text("status") == "completed" || latest.Text("status") == "cancelled" && BuildState(latest.Str("id")).Flag("cancelledFollowUps"));
        bool selected = same && latest.Text("resultEntryId") == run.Text("refId");
        if (ids.Count > 0 && !selected) throw new DeskError("같은 작업 폴더의 최근 구현 결과에서 이어갈 항목을 선택해 주세요.");
        if (latest == null || !same) return;
        bool repeated = run.Text("prompt") == latest.Text("prompt") && data.Text("scope") == "implement" && data.ArrayOf("files").Count == 0 &&
            (latest.Text("refId") == run.Text("refId") || selected) && One("""
                SELECT 1 FROM attachments a JOIN entries e ON e.id=a.entryId
                WHERE e.runId=? AND (?<>'cancelled' OR e.kind='request') LIMIT 1
                """, latest["id"], latest["status"]) == null;
        if (ids.Count == 0 && !repeated) return;

        var previous = BuildState(latest.Str("id"));
        bool decisionsChanged = !Equal(previous["decisionVersion"], s["decisionVersion"]);
        var open = previous.Rows("followUps").Where(f => !f.Flag("confirmed") && !f.Flag("continued")).ToList();
        var items = ids.Count > 0 ? data.ArrayOf("followUpIds").Select(id =>
            open.Find(f => Equal(f["id"], id)).Require("이어갈 확인 항목을 다시 선택해 주세요.")).ToList() :
            open.FindAll(f => !decisionsChanged && (f.Flag("recoveredSelection") || f["unit"]?.Type == JTokenType.Integer &&
                f.Text("kind") is "unresolved" or "criterion" or "environment" or "external" or "held"));
        if (previous.Flag("cancelledFollowUps") && repeated && !decisionsChanged && items.Count == 0)
            throw new DeskError(Msg("자동으로 이어갈 항목이 없어요. 확인할 항목을 선택하거나 새 지시를 입력해 주세요."));
        if (items.Count == 0) return;
        var numbers = items.Where(f => f["unit"]?.Type == JTokenType.Integer && Unit(previous, f.Int("unit")) != null)
            .Select(f => f.Int("unit")).Distinct().Order().ToList();
        var units = new List<JObject>();
        foreach (int unit in numbers)
        {
            var definition = Unit(previous, unit)!;
            var record = Obj(new { unit, definition });
            bool local = previous.Rows("approved").Any(a => a.Int("unit") == unit && a.Flag("version") && a.Flag("input")) ||
                previous.Child("lastReview").Int("unit", -1) == unit;
            if (!local && previous.Child("cancelledSources").Child(unit.ToString()) is { } source) record.Assign(source.Pick("sourceRun", "sourceUnit"));
            units.Add(record);
            foreach (int n in definition.ArrayOf("dependsOn").Values<int>())
            {
                int dep = n - 1;
                if (numbers.Contains(dep) || !open.Any(f => f.Int("unit", -1) == dep && f.Text("kind") == "unresolved")) continue;
                var accepted = previous.Rows("approved").FirstOrDefault(a => a.Int("unit") == dep);
                if (accepted != null ? accepted.Text("reviewer") == "held" : previous.Child("cancelledSources").Child(dep.ToString()).Flag("held"))
                    throw new DeskError(Msg("먼저 해결할 단위도 함께 선택해 주세요: {title}", new { title = Unit(previous, dep).Text("title") }));
            }
        }
        s["followUpScope"] = Obj(new
        {
            runId = latest["id"], units, decisionsChanged, requestedIds = ids,
            items = items.Select(f => f.Pick("id", "unit", "kind", "criterion", "title", "detail", "issues", "path", "location"))
        });
        if (previous.Flag("cancelledFollowUps"))
        {
            s["criterionEdits"] = new JArray(previous.Rows("criterionEdits").Where(e => !e.Flag("superseded") && numbers.Contains(e.Int("unit")))
                .Select(e => e.With(new { unit = numbers.IndexOf(e.Int("unit")), appliedCriteriaVersion = (int?)null })));
            foreach (string key in new[] { "clarifications", "clarificationEntryIds", "attachmentIds" })
                s[key] = previous.ArrayOf(key);
            if (latest.Text("prompt") != run.Text("prompt") && !s.ArrayOf("clarifications").Any(c => c.StringValue() == latest.Text("prompt")))
            {
                s.ArrayOf("clarifications").Add(latest.Str("prompt"));
                s.ArrayOf("clarificationEntryIds").Add(Token(previous["requestEntryId"]));
            }
        }
        foreach (var item in items) item["continued"] = true;
        SaveBuild(latest.Str("id"), previous);
    }
}
