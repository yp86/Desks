namespace Desks;

internal sealed partial class Server
{
    private JObject State(string? desk)
    {
        var state = store.AddMergeState(store.Snapshot(Obj(new { summaries = true, compact = true, deskId = desk })));
        var totals = store.UsageTotalsForDesk(desk ?? "").ToDictionary(t => t.Str("runId"));
        var active = pool.Active();
        var tasks = state.Rows("tasks").FirstOrDefault(t => t.Text("id") == desk);
        if (tasks != null && !tasks.Flag("deleteReason") && active.Any(job => job.Desk == desk))
            tasks["deleteReason"] = Messages.Format(Language, WorkerPool.StillStopping);
        // ConcurrentDictionary iteration order must not reorder seats in the UI.
        var order = Providers;
        var jobs = active.OrderBy(job => Array.IndexOf(order, job.Provider)).ToLookup(job => job.Id);
        foreach (var run in state.Rows("runs"))
        {
            string id = run.Str("id");
            bool blind = run.Text("purpose") == "blindChoice";
            if (totals.TryGetValue(id, out var usage) && (!blind || run.Text("status") is "completed" or "cancelled"))
            {
                usage.Remove("runId");
                run["usageTotals"] = usage;
            }
            if (blind) continue;
            if (rechecks.Status(id) is { } check) run["recheck"] = check;
            var contexts = new JArray();
            var models = new JObject();
            if (run.Text("status") == "running" && jobs.Contains(id))
            {
                foreach (var job in jobs[id].Where(j => !j.Stopping))
                {
                    if (job.Retry is { Length: > 0 } notice) run["codexRetry"] = notice;
                    var context = job.Context;
                    if (!context["percent"].Missing() || context.Flag("compacting")) contexts.Add(context.DeepClone());
                    if (job.Desk == desk && job.Model is { } model) models[job.Provider] = model;
                }
            }
            else if (!run["contextPercent"].Missing())
                contexts.Add(Obj(new { provider = run["provider"], percent = run["contextPercent"], compacting = false }));
            if (models.Count > 0) run["workModels"] = models;
            run["contextStates"] = contexts;
            run.Remove("contextPercent");
            var current = pool.Find(id);
            run["canSteer"] = current is { Steer: not null, Stopping: false };
            run["stopping"] = current?.Stopping ?? false;
        }
        state["providers"] = providers.DeepClone();
        if (startupWarning != null) state["startupWarning"] = startupWarning.DeepClone();
        return state;
    }
}
