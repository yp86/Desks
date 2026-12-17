namespace Desks;

internal static class ArtifactRules
{
    public static string EditStatus(JToken? before, JToken? after, JToken? current) =>
        Same(current, after) ? "applied" : Same(current, before) ? "remaining" : "changed";

    public static bool CanApply(JObject build, JObject attempt, long decisionVersion, IEnumerable<JObject> decisions) =>
        build.Child("attempt") is { } saved && saved.Text("id") == attempt.Text("id") &&
        Equal(build["agreedCriteriaVersion"], attempt["criteria"]) && !build.Flag("needsPlan")
        && !build.Flag("stopRequested") && decisions.All(d => d.Long("version") <= decisionVersion);
}
