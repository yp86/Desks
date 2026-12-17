namespace Desks;

internal static partial class ProviderRunner
{
    public static async Task<JObject> Classify(JObject input, CancellationToken ct, Action<JObject>? usage, string[]? command = null)
    {
        var run = input.Child("run")!;
        var snapshot = input.Child("snapshot")!;
        var provider = input.Child("provider");
        var candidates = input.ArrayOf("workPatternCandidates");
        bool patternOnly = input.Flag("patternOnly");
        var settings = run.Child("modelSettings");
        var pair = settings.Child("auto");
        string fallback = settings == null ? run.Str("model") :
            settings.Flag("legacyModel") ? settings.Str("legacyModel") : provider.Str("defaultModel");
        var model = run.Text("provider") == "claude" ? "haiku" :
            provider.Strings("models").Contains("gpt-6.1-terra") ? "gpt-6.1-terra" : fallback;

        await using var workspace = new CliWorkspace("intent");
        var routing = Obj(new
        {
            provider = run["provider"], purpose = "auto", folder = workspace.Folder, model = pair.Str("model", model),
            effort = pair.Str("effort", "low"), language = snapshot.Child("globalSettings").Text("language"),
            needsConversationTitle = !patternOnly && run.Flag("needsConversationTitle"), selectWorkPattern = candidates.Count > 0, patternOnly
        });
        var prompt = NotebookPrompt.Classify(run, snapshot, candidates, patternOnly);
        return await workspace.Invoke(new Turn(routing, ct) { OnUsage = usage }, prompt, command);
    }

    public static async Task<JObject> Summarize(JObject data, CancellationToken ct, Action<JObject>? usage, string[]? command = null)
    {
        await using var workspace = new CliWorkspace("summary");
        var run = data.Pick("model", "language").Assign(new
        {
            provider = "codex", purpose = "buildSummary", folder = workspace.Folder,
            effort = data.Str("effort", "high"), settingsScope = data.ContainsKey("settingsScope") ? data.Text("settingsScope") : "global"
        });
        return await workspace.Invoke(new Turn(run, ct) { OnUsage = usage }, NotebookPrompt.Summary(data["source"]), command, Answers.Summary);
    }

    public static Task<JObject> Query(JObject input, ToolSet tools, CancellationToken ct, Action<JObject>? usage) =>
        Query(input, tools, ct, usage, null);

    public static async Task<JObject> Query(JObject input, ToolSet tools, CancellationToken ct, Action<JObject>? usage, string[]? command)
    {
        await using var workspace = new CliWorkspace("check-choice");
        var run = input.Pick("provider", "model", "language", "processGroup").Assign(new
        {
            purpose = "auto", effort = input.Str("effort", "low"), folder = workspace.Folder, mergeCheckSchema = input["schema"]
        });
        await workspace.Tools(run, tools, ct);
        return await workspace.Invoke(new Turn(run, ct) { OnUsage = usage }, input.Str("prompt"), command);
    }
}
