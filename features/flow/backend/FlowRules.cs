namespace Desks;

internal static class FlowRules
{
    public const string Prefix = "task-flow/";
    public const int NoteLimit = 4000;

    public static string? ResumeKind(JObject? flow, JObject run)
    {
        if (flow is null || flow.Flag("stopped")) return null;
        if (run.Text("status") is "failed" or "cancelled") return "retry";
        return run.Text("status") == "completed" && !flow.Flag("stopAfterStep") &&
            flow.Int("stepIndex") + 1 < flow.ArrayOf("steps").Count ? "next" : null;
    }
}
