using System.Text.RegularExpressions;

namespace Desks;

internal static class Discovery
{
    private static readonly Regex Name = new(@"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}\z", RegexOptions.CultureInvariant);
    public static bool ValidName(string value) => Name.IsMatch(value);

    internal static JObject CodexCatalog(JArray? runtime, JArray? cached)
    {
        static bool Valid(JObject row) => ValidName(row.Str("slug"));
        bool live = runtime?.OfType<JObject>().Any(Valid) == true;
        var listed = ((live ? runtime : cached) ?? []).OfType<JObject>()
            .Where(row => Valid(row) && row.Text("visibility") == "list")
            .OrderBy(row => row.Number("priority", double.PositiveInfinity)).ToList();
        var efforts = new JObject();
        foreach (var model in listed.Where(m => m.ArrayOf("supported_reasoning_levels").Count > 0))
            efforts[model.Str("slug")] = new JArray(model.Rows("supported_reasoning_levels").Select(row => row["effort"]));
        return Obj(new
        {
            models = listed.Select(m => m["slug"]),
            fastModels = listed.Where(m => m.Rows("service_tiers").Any(row => row.Text("id") == "priority") ||
                !m.Flag("service_tiers") && m.Strings("additional_speed_tiers").Contains("fast")).Select(m => m["slug"]),
            defaultModel = live ? listed.FirstOrDefault().Str("slug") : "", modelEfforts = efforts
        });
    }

    internal static bool ClaudeAtLeast(string version, int patch)
    {
        var match = Regex.Match(version.Trim(), @"^[0-9]+\.[0-9]+\.[0-9]+");
        return Version.TryParse(match.Value, out var actual) && actual >= new Version(2, 1, patch);
    }

    internal static string[] ClaudeFastModels(string version)
    {
        if (!ClaudeAtLeast(version, 205)) return [];
        var models = new List<string> { "opus" };
        if (ClaudeAtLeast(version, 219)) models.Add("claude-opus-5");
        if (ClaudeAtLeast(version, 280)) models.Add("claude-opus-5-5");
        return models.ToArray();
    }

    public static string Home => Environment.GetEnvironmentVariable("CODEX_HOME") is { Length: > 0 } path ? path :
        Path.Join(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".codex");

    private static async Task<string> ProbeCommand(string[] command, string[] args, CancellationToken ct)
    {
        var result = await ProcessOutput.Run(ProcessOutput.Start(command[0], [.. command.Skip(1), .. args],
            Installed.RuntimeDirectory), 7000, 8 * 1024 * 1024, ct);
        if (result.ExitCode != 0) throw new DeskError(CliOutput.Sanitize(result.Stderr).Clip(500));
        return result.Stdout.Trim();
    }

    private static async Task<JProperty> Read(string provider, CancellationToken ct)
    {
        var info = Obj(new
        {
            label = ProviderLabel(provider),
            models = provider == "codex" ? Array.Empty<string>() : ["sonnet", "opus", "haiku"],
            efforts = provider == "codex" ? ModelRules.CodexEfforts : ModelRules.ClaudeEfforts
        });
        try
        {
            var command = await Installed.Find(provider, ct: ct);
            string version = await ProbeCommand(command, ["--version"], ct);
            if (provider == "codex")
            {
                JArray? runtime = null, cached = null;
                try { runtime = ParseObject(await ProbeCommand(command, ["debug", "models"], ct)).ArrayOf("models"); }
                catch (Exception) when (!ct.IsCancellationRequested) { }
                if (runtime == null || !runtime.Any(m => ValidName(m.Str("slug"))))
                    try { cached = TryParse(await File.ReadAllTextAsync(Path.Join(Home, "models_cache.json"), ct)).ArrayOf("models"); }
                    catch (Exception) when (!ct.IsCancellationRequested) { }
                info.Assign(CodexCatalog(runtime, cached));
            }
            else info["fastModels"] = new JArray(ClaudeFastModels(version));
            info.Assign(new { available = true, version });
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            info.Assign(new { available = false, error = CliOutput.Sanitize(e.Message).Clip(500) });
        }
        return new JProperty(provider, info);
    }

    internal static async Task<JObject> Probe(CancellationToken ct) =>
        new(await Task.WhenAll(Providers.Select(provider => Read(provider, ct))));
}
