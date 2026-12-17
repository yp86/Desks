namespace Desks;

internal sealed partial class Store
{
    internal static bool AcceptsGoals(JObject run) => !run.Flag("joint") && !run.Flag("build") && !run.Flag("independentReview")
        && run.Text("purpose") is "chat" or "design" or "implement";

    private string UpdateRunGoals(JObject run, JObject result)
    {
        if (result.ArrayOf("addedTaskGoals").Count + result.ArrayOf("completedTaskGoals").Count == 0) return "";
        var task = One("SELECT * FROM tasks WHERE id=?", run["deskId"]).Require("작업을 찾을 수 없어요.");
        var local = Goals(task);
        var parent = ParentGoals(task);
        var shared = LinkedGoal(task, parent);
        // Only goals present before this result may be marked done.
        var existing = NotebookGoals(task, [.. local], parent);
        var known = existing.Select(g => g.Text("text")).ToHashSet();
        var additions = result.ArrayOf("addedTaskGoals").Select(t => t.StringValue()?.Trim() ?? "")
            .Where(t => t.Length is > 0 and <= 500 && t.IndexOfAny(['\r', '\n']) < 0 && known.Add(t)).Take(20);
        bool localChanged = false, sharedChanged = false;
        foreach (var text in additions)
        {
            local.Add(Obj(new { id = Uid(), text, done = false, addedBy = run["provider"] }));
            localChanged = true;
        }
        var lines = new List<string>();
        foreach (var item in result.Rows("completedTaskGoals"))
        {
            var goal = existing.Find(g => g.Text("id") == item.Text("id"));
            string reason = item.Str("reason").Trim();
            if (goal == null || goal.Flag("done") || reason.Length is 0 or > 300 || reason.IndexOfAny(['\r', '\n']) >= 0) continue;
            goal.Assign(new { done = true, checkedBy = new { runId = run["id"], provider = run["provider"], reason, at = Now() } });
            if (goal == shared) sharedChanged = true;
            else localChanged = true;
            lines.Add("\n\n✓ " + goal.Str("text").Split('\n')[0] + " — " + reason);
        }
        if (sharedChanged) SaveGoals(task.Str("parentTaskId"), parent);
        if (localChanged) SaveGoals(task.Str("id"), local);
        return string.Concat(lines);
    }
}
