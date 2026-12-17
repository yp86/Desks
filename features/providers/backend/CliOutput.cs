using System.Text.RegularExpressions;

namespace Desks;

internal static class CliOutput
{
    public static string Plain(string text) =>
        Regex.Replace(text, @"\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])|[\x00-\x08\x0b-\x1f\x7f-\x9f]", "");

    // A long run of ordinary identifier characters otherwise retried the suffix
    // at every offset. Match in linear time and keep fail-closed timeout behavior.
    private static readonly Regex Credentials = new("""(["']?[\w.-]*(?:password|api[-_]?key|token|secret|authorization|cookie)["']?\s*[=:]\s*|--(?:password|api[-_]?key|token|secret)\s+)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}]+)""", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking, TimeSpan.FromSeconds(1));

    public static string Sanitize(string text)
    {
        var safe = Regex.Replace(Plain(text), @"-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*", "[숨김]");
        safe = Regex.Replace(safe, @"(?i)(\b(?:cookie|set-cookie|authorization)\s*:)\s*[^\n]+", "$1 [숨김]");
        safe = Regex.Replace(safe, @"(?i)\b(?:Bearer|Basic)\s+[\w.~+/=-]+|\b(?:sk-|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[\w.-]{8,}", "[숨김]");
        try { return Credentials.Replace(safe, "$1[숨김]").Trim(); }
        catch (RegexMatchTimeoutException) { return "[숨김]"; }
    }
}
