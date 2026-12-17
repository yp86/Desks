using System.Globalization;
using System.Text.RegularExpressions;

namespace Desks;

internal static class Messages
{
    internal static string Resource(string name)
    {
        using var reader = new StreamReader(typeof(Messages).Assembly.GetManifestResourceStream("Desks." + name)
            ?? throw new FileNotFoundException(name));
        return reader.ReadToEnd();
    }

    private static readonly JObject English = ParseObject(Resource("server-en.json"))
        .Assign(ParseObject(Resource("notebook-system-en.json")))
        .Assign(ParseObject(Resource("composer-en.json")));
    private static readonly JObject Merge = ParseObject(Resource("merge-system-en.json"));

    internal static string Default(string? locale) =>
        (locale ?? CultureInfo.InstalledUICulture.Name).Trim().Split('-', '_')[0].ToLowerInvariant() == "ko" ? "ko" : "en";

    private static string Translate(string source)
    {
        if ((English.Text(source) ?? Merge.Text(source)) is { } text) return text;
        int i = source.IndexOf(" · ", StringComparison.Ordinal);
        if (i >= 0 && Merge.Text(source[..i]) is { } prefix) return prefix + source[i..];
        const string missing = "등록한 저장소 폴더를 찾을 수 없거나 다른 저장소로 교체되었어요.";
        const string ended = "이 워크트리에서 이번 합치기를 찾을 수 없어 종료했어요.";
        if (source.StartsWith(missing + " ", StringComparison.Ordinal)) return Merge.Text(missing) + source[missing.Length..];
        if (source.StartsWith(ended + " ", StringComparison.Ordinal)) return Merge.Text(ended) + " " + Translate(source[(ended.Length + 1)..]);
        return source;
    }

    public static string Format(string language, string source, object? parameters = null)
    {
        string message = language == "en" ? Translate(source) : source;
        // Only templates own placeholders. A translated prefix may be followed by
        // a filename or Git output containing literal braces.
        if (parameters is null || message != source && !English.ContainsKey(source)) return message;
        var values = parameters as JObject ?? Obj(parameters);
        return Regex.Replace(message, @"\{(\w+)\}", m => values[m.Groups[1].Value]?.ToString() ?? m.Value);
    }
}
