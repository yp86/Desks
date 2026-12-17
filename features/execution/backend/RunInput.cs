namespace Desks;

internal sealed partial class WorkerPool
{
    private JObject SnapshotFor(JObject run, Job job, JObject? joint)
    {
        var snapshot = store.Snapshot(Obj(new { summaries = true, compact = true }));
        if (run.Text("requestId") == "request-intake/" + job.Desk && RequestIntake?.Invoke(run) is { } input)
            run["requestIntake"] = input;
        if (joint != null)
        {
            var referenceFolders = snapshot.Rows("projects").First(p => p.Text("id") == job.Project).ArrayOf("referenceFolders");
            var baseline = joint.Child("baseline")!;
            snapshot["projects"] = new JArray(baseline.Child("project")!.With(new { referenceFolders }));
            snapshot["tasks"] = new JArray(baseline["task"]!);
        }
        snapshot["decisions"] = new JArray(store.DecisionsAt(job.Project, run.Long("decisionVersion")));
        return snapshot;
    }

    // The auto pass releases the seat and queues the selected work mode. An
    // optional pattern-only pass can fail without losing the original request.
    private async Task<bool> Requeue(JObject run, JObject snapshot, Job job)
    {
        var ct = job.Controller.Token;
        if (Analysis(run) is { } inputs) run["workPatternMaterials"] = inputs;
        var pattern = run.Flag("workPatternVersion") && !run.Flag("workPatternMaterials") && !run.Flag("requestIntake")
            && !run.Flag("joint") && store.WorkPatternAllowed(run) ? store.WorkPattern(job.Project, run.Long("workPatternVersion")) : null;
        bool auto = run.Text("purpose") == "auto";
        if (pattern == null && !auto) return false;
        var candidates = pattern.Rows("items").Select(i => i.Pick("id", "text")).ToList();
        var allowed = candidates.Select(i => i.Str("id")).ToHashSet();
        JObject Selection(JToken? input)
        {
            if (input is not JArray list) return Obj(new { ids = new JArray(), failed = true });
            var ids = list.Select(v => v.StringValue()).OfType<string>().Where(allowed.Contains).Distinct().ToArray();
            return Obj(new { ids, failed = list.Count != 0 && ids.Length == 0 });
        }
        Task<JObject> Classify(bool patternOnly) => classify(Obj(new
        {
            run, snapshot, workPatternCandidates = candidates, patternOnly, provider = providers()[job.Provider]
        }), ct, Usage(job.Id, patternOnly ? "workPattern.selection" : "auto", null, "auto", job));
        if (auto)
        {
            var result = await Classify(false);
            var selection = pattern == null ? null : Selection(candidates.Count == 0 ? new JArray() : result["workPatternIds"]);
            lock (schedule.Gate)
            {
                ct.ThrowIfCancellationRequested();
                store.SetRunPurpose(run, result.Str("purpose"), result.Text("title"), result.Text("modelKind"), selection);
                schedule.Remove(job);
            }
            return true;
        }
        if (TryParse(run.Text("workPatternSelection")) is not JObject selected)
        {
            selected = Selection(new JArray());
            if (candidates.Count > 0)
            {
                try { selected = Selection((await Classify(true))["workPatternIds"]); }
                catch { ct.ThrowIfCancellationRequested(); selected = Selection(null); }
            }
            ct.ThrowIfCancellationRequested();
            store.SetWorkPatternSelection(job.Id, selected);
        }
        var selectedIds = selected.Strings("ids").ToHashSet();
        var items = candidates.Where(i => selectedIds.Contains(i.Str("id"))).Select(i => i.Str("text")).ToList();
        run["workPattern"] = Obj(new { applied = items.Count > 0, version = pattern!["version"], items });
        return false;
    }
}
