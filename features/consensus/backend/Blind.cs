using System.Text.RegularExpressions;

namespace Desks;

internal static class Blind
{
    private const RegexOptions Options = RegexOptions.CultureInvariant | RegexOptions.IgnoreCase;
    private const string Author = @"(?:(?:Claude(?:[ -](?:Code|Sonnet|Opus|Haiku|Fable|Mythos))?|Codex(?: CLI)?|ChatGPT|GPT|클로드|코덱스)(?:[ -]?v?\d+(?:[.-]\d+)*(?:-[a-z][a-z0-9]*)*)?)";
    private static readonly Regex Attribution = new(
        $@"^\s*(?:[-–—~]|written by|by|author\s*[:：]|작성자?\s*[:：])\s*{Author}\s*[.!]?$|" +
        $@"^\s*{Author}\s*(?:드림|올림)\s*[.!]?$|" +
        $@"(?:^|[.!?]\s+|\n\s*)(?:I(?: am|'m)|As)\s+{Author}\b|" +
        $@"(?:저는|제가|나는|저는\s+AI)\s*{Author}\s*(?:입니다|이에요|예요|이고|이고요|로서)", Options | RegexOptions.Multiline);

    public static string? Failure(JObject result, string text)
    {
        if (result.Flag("question")) return "format";
        if (result.Flag("error") || result.Flag("status") && result.Text("status") != "completed")
        {
            string detail = result.Child("error").Text("message") ?? result.Text("error") ?? text;
            if (Regex.IsMatch(detail, @"(?:rate[ _-]?limit|quota|usage limit|(?:hit|reached|exceeded).{0,24}(?:limit|cap)|사용(?:량)?\s*한도|요청\s*한도|\b429\b)", Options)) return "quota";
            if (Regex.IsMatch(detail, @"(?:timed?\s*out|timeout|시간\s*제한|시간\s*초과|ETIMEDOUT)", Options)) return "timeout";
            if (Regex.IsMatch(detail, @"(?:temporar(?:y|ily)[ _-](?:unavailable|overload|outage)|(?:model|service)[^\r\n]{0,60}(?:overloaded|try again later)|overloaded_error|service_unavailable|일시적으로.{0,30}(?:사용할 수 없|응답할 수 없))", Options)) return "temporary";
            if (Regex.IsMatch(detail, @"(?:model_not_found|model not found|model.{0,60}(?:not supported|not available|unavailable|does not exist)|(?:not supported|unavailable).{0,60}model|모델을 사용할 수 없)", Options)) return "model";
            if (Regex.IsMatch(detail, @"(?:not logged in|not authenticated|please (?:run )?/?login|run /login|log ?in (?:again|required)|unauthori[sz]ed|authentication[ _](?:error|failed|required)|invalid (?:api key|credentials)|\b401\b|로그인)", Options)) return "login";
            if (Regex.IsMatch(detail, @"(?:connect|network|offline|fetch failed|ENOTFOUND|ECONN|ENOENT|연결|네트워크|실행 파일을 찾지 못)", Options)) return "connection";
            return "unknown";
        }
        if (text.Length == 0) return "format";
        if (text.Length > 1000) return "long";
        return Attribution.IsMatch(Regex.Replace(text, "[*_`]", "")) ? "identity" : null;
    }
}
