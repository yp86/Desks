namespace Desks;

internal sealed partial class Store
{
    internal JObject ReadBuildState(string json, HashSet<string>? chain = null)
    {
        var s = ParseObject(json);
        int index = 0;
        foreach (var item in s.Rows("followUps"))
        {
            if (!item.Flag("id")) item["id"] = "legacy-" + Archive.Digest(Json(new object?[] { index, item["kind"], item["title"], item["detail"] }));
            index++;
        }
        var scope = s.Child("followUpScope") ?? s.Child("originalFollowUpScope");
        if (s.Text("phase") == "cancelled" && !s.Flag("cancelledFollowUps") && scope != null)
        {
            chain ??= [];
            if (chain.Count > 256 || !chain.Add(scope.Str("runId"))) throw new DeskError("구현 합의를 찾지 못했어요.");
            RestoreCancelled(s, scope, ReadBuildState(StoredBuild(scope.Str("runId")), chain));
        }
        return s;
    }

    private string StoredBuild(string id) => One("SELECT state FROM buildRuns WHERE runId=?", id).Text("state")
        ?? throw new DeskError("구현 합의를 찾지 못했어요.");
    public JObject BuildState(string id) => ReadBuildState(StoredBuild(id));

    // A free replan may reorder or replace selected units. Recover only unambiguous matches.
    private void RestoreCancelled(JObject s, JObject scope, JObject parent)
    {
        var list = (JArray)(s["followUps"] ??= new JArray());
        var units = s.Rows("units").ToList();
        var sources = scope.Rows("units").ToList();
        int next = units.Count;
        var mapped = sources.Select((u, index) =>
        {
            if (s.Flag("followUpScope")) return index;
            var def = u.Child("definition")!;
            var matches = Enumerable.Range(0, units.Count).Where(i => units[i].Text("title") == def.Text("title") &&
                Equal(units[i]["criteria"], def["criteria"])).ToList();
            return matches.Count == 1 ? matches[0] : next++;
        }).ToList();
        var cancelledUnits = new JObject();
        var cancelledSources = new JObject();
        s["cancelledUnits"] = cancelledUnits;
        s["cancelledSources"] = cancelledSources;
        for (int i = 0; i < sources.Count; i++)
        {
            var u = sources[i];
            var def = u.Child("definition")!;
            int unit = u.Int("unit");
            string key = mapped[i].ToString();
            if (mapped[i] >= units.Count)
                cancelledUnits[key] = def.With(new { dependsOn = sources.Select((v, j) => (v, j))
                    .Where(x => def.ArrayOf("dependsOn").Any(n => (int)n == x.v.Int("unit") + 1)).Select(x => mapped[x.j] + 1) });
            var approval = parent.Rows("approved").FirstOrDefault(a => a.Int("unit") == unit);
            cancelledSources[key] = Obj(new
            {
                sourceRun = u.Text("sourceRun") ?? scope.Text("runId"), sourceUnit = u.Int("sourceUnit", unit),
                held = approval != null ? approval.Text("reviewer") == "held" : parent.Child("cancelledSources").Child(unit.ToString()).Flag("held")
            });
        }
        static bool HasIssue(JObject item, JObject old) => item.Rows("issues").Any(issue =>
            issue.Text("criterion") == old.Text("criterion") && issue.Text("actual") == old.Text("actual") && issue.Text("location") == old.Text("location"));
        foreach (var selected in scope.Rows("items"))
        {
            var prior = parent.Rows("followUps").FirstOrDefault(f => f.Text("id") == selected.Text("id")) ?? selected;
            int unit = mapped[sources.FindIndex(u => Equal(u["unit"], selected["unit"]))];
            var approved = s.Rows("approved").FirstOrDefault(a => a.Int("unit") == unit);
            if (prior.Flag("confirmed") || approved != null && approved.Text("reviewer") != "held" ||
                list.Any(f => f.Text("id") == prior.Text("id") || prior.Flag("problemKey") && f.Int("unit") == unit && f.Text("problemKey") == prior.Text("problemKey"))) continue;
            if (approved.Text("reviewer") == "held" && prior.Text("kind") == "unresolved" &&
                list.OfType<JObject>().Any(f => f.Int("unit") == unit && f.Text("kind") == "unresolved" &&
                    (prior.Rows("issues").Any() ? prior.Rows("issues").All(old => HasIssue(f, old)) : approved.Flag("skipped")))) continue;
            var pending = prior.With(new { unit, sourceRun = prior.Text("sourceRun") ?? scope.Text("runId"), recoveredSelection = true });
            pending.Remove("continued");
            list.Add(pending);
        }
        var current = s.Rows("issues").Where(issue => !list.OfType<JObject>().Any(f =>
            f.Int("unit") == s.Int("unit") && HasIssue(f, issue))).ToList();
        if (current.Count > 0)
            list.Add(Obj(new
            {
                id = "cancelled-" + Archive.Digest(Json(new object?[] { s["unit"], s["version"], current })),
                kind = "unresolved", unit = s["unit"], version = s["version"], input = s["input"], number = s["number"],
                title = Msg("{title} · 중단할 때 열린 지적", new { title = Unit(s, s.Int("unit")).Text("title") }),
                issues = current,
                detail = string.Join("\n", current.Select(f => $"{f["criterion"]} · {f["actual"]} → {f["expected"]} ({f["location"]})"))
            }));
        s["cancelledFollowUps"] = true;
    }
}
