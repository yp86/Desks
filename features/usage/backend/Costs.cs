using System.Text.RegularExpressions;

namespace Desks;

internal static class Costs
{
// USD per million tokens at standard, short-context rates. The CLI reports a
// process total, so an individual request's context tier and write TTL are unknown.
// https://developers.openai.com/api/docs/pricing (2026-11-25)
// Earlier Codex variants list their rates at /api/docs/models/<model>.
// https://platform.claude.com/docs/en/about-claude/pricing
// Columns: ordinary input, cached input, output, short-lived cache write.
    private static readonly Dictionary<string, double[]> Rates = new()
    {
        ["gpt-6.2-astra"] = [8, .4, 40, 10],
        ["gpt-6.2-sol"] = [2, .1, 10, 2.5],
        ["gpt-6.1-sol"] = [2, .1, 10, 2.5],
        ["gpt-6.1-terra"] = [1, .05, 5, 1.25],
        ["gpt-6-astra"] = [10, 1, 50, 12.5],
        ["gpt-6-sol"] = [2, .2, 10, 2.5],
        ["gpt-6-luna"] = [.1, .01, .5, .125],
        ["gpt-5.6-sol"] = [4, .4, 20, 5],
        ["gpt-5.6-terra"] = [2, .2, 12, 2.5],
        ["gpt-5.6-luna"] = [.2, .02, 1.2, .25],
        ["gpt-5.5"] = [5, .5, 30],
        ["gpt-5.4"] = [2.5, .25, 15],
        ["gpt-5.4-mini"] = [.75, .075, 4.5],
        ["gpt-5.3-codex"] = [1.75, .175, 14],
        ["gpt-5.2-codex"] = [1.75, .175, 14],
        ["gpt-5.1-codex-max"] = [1.25, .125, 10],
        ["gpt-5.1-codex"] = [1.25, .125, 10],
        ["gpt-5-codex"] = [1.25, .125, 10],
        ["gpt-5.2"] = [1.75, .175, 14],
        ["gpt-5.1"] = [1.25, .125, 10],
        ["gpt-5"] = [1.25, .125, 10],
        ["claude-fable-5-2"] = [8, .2, 40, 10],
        ["claude-mythos-5-2"] = [8, .2, 40, 10],
        ["claude-opus-5-5"] = [4, .2, 20, 5],
        ["claude-sonnet-5-5"] = [2, .1, 10, 2.5],
        ["claude-haiku-5-5"] = [.1, .01, .5, .125],
        ["claude-opus-5"] = [5, .5, 25, 6.25],
        ["claude-opus-4-8"] = [5, .5, 25, 6.25],
        ["claude-opus-4-7"] = [5, .5, 25, 6.25],
        ["claude-opus-4-6"] = [5, .5, 25, 6.25],
        ["claude-opus-4-5"] = [5, .5, 25, 6.25],
        ["claude-sonnet-5"] = [2, .2, 10, 2.5],
        ["claude-sonnet-4-6"] = [3, .3, 15, 3.75],
        ["claude-sonnet-4-5"] = [3, .3, 15, 3.75],
        ["claude-haiku-4-5"] = [1, .1, 5, 1.25],
    };

    public static (double? Usd, string? Reference) Estimate(JObject row)
    {
        bool claude = row.Text("provider") == "claude";
        if (claude && row.Number("reportedCostUsd", -1) is >= 0 and var reported && double.IsFinite(reported)) return (reported, null);
        string model = Regex.Replace(row.Str("model"), @"-(?:\d{4}-\d{2}-\d{2}|\d{8})\z", "");
        if (!Provider(row.Text("provider")) || claude != model.StartsWith("claude-", StringComparison.Ordinal) ||
            !Rates.TryGetValue(model, out var rates)) return (null, null);
        long input = row.Long("inputTokens", -1), read = row.Long("cachedInputTokens", -1), output = row.Long("outputTokens", -1);
        long writes = !claude && row["cacheWriteTokens"].Missing() ? 0 : row.Long("cacheWriteTokens", -1);
        static bool Invalid(long n) => n is < 0 or > 9007199254740991;
        if (Invalid(input) || Invalid(read) || Invalid(output) || Invalid(writes) || input < read + writes) return (null, null);
        double usd = ((input - read - writes) * rates[0] + read * rates[1] + writes * (rates.Length > 3 ? rates[3] : rates[0]) +
            output * rates[2]) / 1_000_000;
        return (usd, claude ? model : null);
    }
}
