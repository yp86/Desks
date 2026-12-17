using System.Text;
using static Desks.WorkspaceFiles;

namespace Desks;

internal static class SubmissionScope
{
    private static async Task<string?> Content(string dir, JToken? file, CancellationToken ct) =>
        file.Missing() ? "" : file.Flag("stored") ? Decode(await Blob(dir, file, ct)) : null;

    public static async Task<bool> KeepsExternal(string dir, JToken? before, JToken? external, JToken? current,
        JToken? proposal, CancellationToken ct)
    {
        if (Same(current, proposal)) return true;
        if (!external.Flag("stored") || !proposal.Flag("stored") || !current.Flag("stored")) return false;
        return await Content(dir, before, ct) is { } b && await Content(dir, external, ct) is { } d &&
            await Content(dir, current, ct) is { } c && await Content(dir, proposal, ct) is { } p &&
            EditProtection.Preserves(b, d, c, p);
    }

    // Null token = unknown attribution. JSON null = known absent file.
    private static async Task<JToken?> Baseline(string dir, JToken before, JToken previous, JToken current, CancellationToken ct)
    {
        if (Same(previous, current)) return before;
        if (Same(before, current) || previous.Missing() || current.Missing()) return current;
        if (await Content(dir, before, ct) is not { } original || await Content(dir, previous, ct) is not { } submitted ||
            await Content(dir, current, ct) is not { } edited) return null;
        var external = LineDiff.Ranges(submitted, edited);
        var undo = LineDiff.Ranges(submitted, original);
        if (external.Any(e => undo.Any(u => e.Start == u.Start || e.Start < u.End && u.Start < e.End))) return null;
        var oldLines = LineDiff.Lines(original);
        var newLines = LineDiff.Lines(edited);
        var result = new StringBuilder();
        int consumed = 0;
        foreach (var edit in external)
        {
            int start = EditProtection.Boundary(edit.Start, undo, true);
            int end = edit.Start == edit.End ? start : EditProtection.Boundary(edit.End, undo, false);
            for (int i = consumed; i < start; i++) result.Append(oldLines[i]);
            for (int i = edit.Next; i < edit.Next + edit.Inserted; i++) result.Append(newLines[i]);
            consumed = Math.Max(consumed, Math.Max(start, end));
        }
        for (int i = consumed; i < oldLines.Length; i++) result.Append(oldLines[i]);
        var text = result.ToString();
        return text == edited ? current : text == original ? before : await Text(dir, text, ct);
    }

    public static IEnumerable<JObject> Applied(JObject intent, IEnumerable<string> paths) =>
        paths.Select(path => Obj(new { path, before = intent.Child("before")?[path], after = intent.Child("after")?[path] }));

    private sealed record Layer(JToken Before, JToken After, JObject? Proposal, bool Uncertain);

    public static async Task<JObject> Collect(string dir, JArray? declared, JObject? version, IEnumerable<JObject> edits,
        JObject files, bool unknownHistory, CancellationToken ct)
    {
        var states = new Dictionary<string, Layer>();
        foreach (string key in new[] { "writerBefore", "uncertainBefore" })
            foreach (var p in version.Child(key)?.Properties() ?? [])
                states[p.Name] = new(p.Value, Token(version.Child("files")?[p.Name]),
                    version.Child("writerProposals").Child(p.Name), key == "uncertainBefore");
        foreach (var edit in edits)
        {
            string path = edit.Str("path");
            states.TryGetValue(path, out var prior);
            var before = prior == null ? Token(edit["before"]) : prior.Uncertain ? prior.Before :
                await Baseline(dir, prior.Before, prior.After, Token(edit["before"]), ct);
            var uncertain = before == null || prior?.Uncertain == true && !Same(prior.Before, edit["before"]);
            states[path] = new(before ?? prior!.Before, Token(edit["after"]), edit.Pick("before", "after"), uncertain);
        }
        var writerBefore = new JObject();
        var uncertainBefore = new JObject();
        var writerProposals = new JObject();
        foreach (var (path, state) in states)
        {
            var current = Token(files[path]);
            if (Same(state.Before, current)) continue;
            var origin = state.Uncertain ? null : await Baseline(dir, state.Before, state.After, current, ct);
            if (origin == null) uncertainBefore[path] = state.Before;
            else if (!Same(origin, current)) writerBefore[path] = origin;
            else continue;
            writerProposals[path] = state.Proposal ?? Obj(new { before = state.Before, after = state.After });
        }
        bool unknown = unknownHistory || version != null && (!version.Flag("writerBefore") || version.Flag("unknownEditHistory"));
        string[] Outside(JObject items) => Paths(items).Except(declared!.Values<string>()).OfType<string>().ToArray();
        var result = Obj(new { writerBefore, uncertainBefore, writerProposals, editPaths = declared,
            outsidePaths = declared != null && !unknown ? Outside(writerBefore) : null,
            uncertainPaths = declared != null && !unknown ? Outside(uncertainBefore) : [] });
        if (unknown) result["unknownEditHistory"] = true;
        return result;
    }
}
