using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using static Desks.WorkspaceFiles;

namespace Desks;

internal static class ReviewInputs
{
    public static string? Proof(string? text)
    {
        if (text == null) return null;
        var ids = Regex.Matches(text, @"\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b", RegexOptions.IgnoreCase | RegexOptions.ECMAScript);
        return ids.Count == 1 ? ids[0].Value.ToLowerInvariant() : null;
    }

    public static bool Mentions(string? text, string name) => Regex.IsMatch((text ?? "").Replace('\\', '/'),
        """(^|[\s"'`(\[,;])""" + Regex.Escape(name) + """(?=$|[\s"'`)\],;:#])""");

    public static JObject Selected(JObject unit, JObject files, IEnumerable<string> submitted)
    {
        var criteria = unit.Rows("criteria").ToList();
        bool all = criteria.Any(c => !c.Flag("inputs") || c.Strings("inputs").Contains("*"));
        var paths = submitted.Union(all ? Paths(files).Where(n => files[n].Text("kind") == "file") :
            criteria.SelectMany(c => c.Strings("inputs")));
        var selection = new JObject();
        foreach (var name in paths.Order(StringComparer.Ordinal)) selection[name] = files[name];
        return Obj(new { all, files = selection, environment = new
        {
            platform = OperatingSystem.IsWindows() ? "win32" : OperatingSystem.IsMacOS() ? "darwin" : "linux",
            arch = RuntimeInformation.ProcessArchitecture.ToString().ToLowerInvariant(), dotnet = Environment.Version.ToString(),
            required = unit.Str("environment"), prepare = unit.ArrayOf("prepare"), artifacts = unit.ArrayOf("artifacts")
        } });
    }

    public static List<string> Gaps(JObject files) =>
        Paths(files).Where(n => Truth(files[n]) && !files[n].Flag("stored")).ToList();

    public static string GapSummary(List<string> gaps) =>
        gaps.Count + "개 (" + string.Join(", ", gaps.Take(3)) + (gaps.Count > 3 ? " 등" : "") + ")";

    public static void Check(JObject unit, JObject files)
    {
        var required = Obj(new { criteria = unit.Rows("criteria").Where(c => c.Flag("required")) });
        var gaps = Gaps(Selected(required, files, []).Child("files")!);
        if (gaps.Count != 0) throw new DeskError(unit.Str("title") + " · 필수 입력 본문을 보관할 수 없어요. " +
            GapSummary(gaps) + " · 필요한 파일과 검증 방법을 확인해 주세요.");
    }

    private static JToken? Definition(JObject? c) => c == null ? null : Token(new object?[]
    {
        c["expect"], c["required"], c["method"], c.Str("contains"), c.Text("method") == "command" ? c["argv"] : null,
        c.Flag("inputs") ? c.Strings("inputs").Distinct().Order(StringComparer.Ordinal) : new[] { "*" }.AsEnumerable()
    });

    public static JObject? Scope(Store store, string runId, JObject s, JObject input, JObject current)
    {
        int index = s.Int("unit");
        var parent = s.Child("followUpScope");
        var source = parent.At("units", index);
        var unit = s.At("units", index);
        var chosen = parent.Rows("items").Where(f => Equal(f["unit"], source["unit"]) || f["unit"]?.Type != JTokenType.Integer).ToList();
        var previous = s.Child("lastReview").Int("unit", -1) == index ? s.Child("lastReview") : null;
        string sourceRun = runId;
        if (previous == null && source.Child("definition").Text("title") == unit.Text("title") && source.Flag("definition"))
        {
            sourceRun = source.Str("sourceRun", parent.Str("runId"));
            var prior = store.BuildState(sourceRun);
            int number = source.Int("sourceUnit", source.Int("unit"));
            var archived = prior.Rows("approved").FirstOrDefault(a => a.Int("unit") == number && a.Flag("version") && a.Flag("input"))
                ?? (prior.Child("lastReview").Int("unit", -1) == number ? prior.Child("lastReview") : null);
            if (archived != null) previous = archived.With(new { criteria = archived["criteria"] ??
                prior.At("units", number)["criteria"] ?? source.Child("definition")!["criteria"] });
        }
        if (previous == null && s.ArrayOf("issues").Count == 0 && chosen.Count == 0) return null;
        var focus = Obj(new { open = s["issues"], selected = chosen, previousVersion = previous?["version"],
            previousInput = previous?["input"], wholeUnit = true });
        if (previous == null || !previous.Flag("version") || !previous.Flag("input") || !previous.Flag("criteria")) return focus;
        JObject old, baseline;
        try
        {
            JObject Record(string key) => store.BuildRecord(sourceRun, key).Child("body")!;
            old = Record(previous.Str("input"));
            if (Record(previous.Str("version")).Text("baseline") is not { } key || !old.Flag("files") ||
                Record(key).Child("files") is not { } stored) return focus;
            baseline = stored;
        }
        catch (DeskError e) when (e.Message == "이 공책의 구현 기록을 찾지 못했어요.") { return focus; }
        var priorFiles = old.Child("files")!;
        var paths = Paths(priorFiles).Union(Paths(input.Child("files"))).ToArray();
        var changedPaths = paths.Where(n => !Same(priorFiles[n] ?? baseline[n], current[n])).Order(StringComparer.Ordinal).ToList();
        var criteria = unit.Rows("criteria").ToList();
        var priorCriteria = previous.Rows("criteria").ToList();
        var ids = criteria.Concat(priorCriteria).Select(c => c.Str("id")).Distinct();
        var changedCriteria = ids.Where(id =>
        {
            var c = criteria.Find(c => c.Text("id") == id);
            var before = priorCriteria.Find(c => c.Text("id") == id);
            return !Same(Definition(c), Definition(before)) || c.Text("method") == "command" && !Same(input["environment"], old["environment"]);
        }).ToList();
        var targets = changedPaths.ToHashSet();
        var checks = changedCriteria.ToHashSet();
        foreach (var f in s.Rows("issues").Concat(chosen.SelectMany(f => f.Rows("issues").Prepend(f))))
        {
            if (f.Text("criterion") is { } id) checks.Add(id);
            if (f.Text("path") is { } name) targets.Add(name);
            if (f.Text("location") is { } location) targets.UnionWith(paths.Where(n => Mentions(location, n)));
        }
        foreach (var c in criteria.Where(c => c.Strings("inputs").Any(targets.Contains))) checks.Add(c.Str("id"));
        return focus.Assign(new { wholeUnit = targets.Count + checks.Count == 0, changedPaths, changedCriteria,
            paths = targets.Order(StringComparer.Ordinal), criteria = checks });
    }

    public static bool Scoped(JObject f, JObject? scope, JObject unit, List<JObject> verified, IEnumerable<JObject> checks)
    {
        if (scope == null || scope.Flag("wholeUnit") || scope.Rows("open").Any(o => f.Flag("id") && Equal(f["id"], o["id"])) ||
            scope.Strings("criteria").Contains(f.Text("criterion")) || scope.Strings("paths").Any(n => Mentions(f.Text("location"), n))) return true;
        var c = unit.Rows("criteria").FirstOrDefault(c => Equal(c["id"], f["criterion"]));
        if (c == null) return true;
        if (!c.Flag("required")) return false;
        return checks.Any(e => Equal(e["criterion"], c["id"]) && Equal(e["pass"], false)) ||
            verified.Any(e => Equal(e["criterion"], c["id"]) && (Equal(e["pass"], false) ||
                e.Text("method") == "inspect" && Mentions(f.Text("location"), e.Str("path"))));
    }
}
