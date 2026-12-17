namespace Desks;

internal static class ExecutionRules
{
    public static bool CanDispatch(JObject state) => !state.Flag("stopRequested") &&
        (!state.Flag("attempt") || state.Flag("dispatch")) &&
        state.Text("phase") is "plan" or "checkPlan" or "implement" or "review";

    public static bool NeedsWorkspace(JObject state) =>
        state.Flag("pending") || state.Flag("terminationPending") || state.ArrayOf("partialIntents").Count > 0;

    public static bool HoldAfterStop(JObject state) => state.Flag("stopRequested") || NeedsWorkspace(state);

    public static string FailureStatus(bool uncertain, bool aborted) =>
        uncertain ? "uncertain" : aborted ? "cancelled" : "failed";

    public static string Disposition(JObject state, JObject attempt, JObject result, bool planMismatch)
    {
        if (state.Child("attempt") is not { } saved || saved.Text("id") != attempt.Text("id") ||
            state.Text("phase") != attempt.Text("stage") || !Equal(state["unit"], attempt["unit"]) ||
            !Equal(state["version"], attempt["version"]) || !Equal(state["input"], attempt["input"]) ||
            !Equal(state["criteriaVersion"], attempt["criteria"]) || saved.Text("provider") != attempt.Text("provider"))
            return "late";
        bool replan = !result.Flag("interrupted") && !result.Flag("holdsLease");
        if (planMismatch && replan) return "superseded";
        if (result.Flag("drift")) return "drift";
        return (state.Flag("needsPlan") || result.Flag("replan")) && replan && !result.Flag("version")
            ? "superseded" : "accepted";
    }
}
