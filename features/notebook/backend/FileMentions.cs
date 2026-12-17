using System.Text.RegularExpressions;

namespace Desks;

internal sealed record FileMention(string Folder, string Root, string Path)
{
    private const string Field = @"(?:\\[^\r\n]|[^\r\n\\[\]|])+";
    private static readonly Regex Fragments = new(
        @"@\[(?:" + Field + @" \| ){1,2}" + Field +
        @"\]|#\[" + Field + @" \| [a-zA-Z0-9_-]+(?: \| [a-zA-Z0-9_-]+)?\]|(?<!\x60)(\x60+)(?!\x60)(.+?)\1(?!\x60)|!?\[[^\[\]]*\]\([^()]*\)|https?://\S+",
        RegexOptions.Compiled, TimeSpan.FromSeconds(1));

    private static string Unescape(string value) => Regex.Replace(value, @"\\([\\[\]|rn])", m =>
        m.Groups[1].Value switch { "r" => "\r", "n" => "\n", var s => s });

    private static FileMention? Read(string raw)
    {
        if (!raw.StartsWith("@[", StringComparison.Ordinal)) return null;
        string[] parts = raw[2..^1].Split(" | ").Select(Unescape).ToArray();
        if (parts is ["프로젝트" or "Project", _]) return new(parts[0], "project", parts[1]);
        return parts.Length == 3 && Regex.IsMatch(parts[1], @"^(?:[a-zA-Z]:[\\/]|\\\\|/)")
            ? new(parts[0], parts[1], parts[2]) : null;
    }

    public string Label => $"@{Folder} · {Path}" +
        (Root != "project" && Folder is "프로젝트" or "Project" ? " (참고 폴더)" : "");

    public static string Map(string text, Func<FileMention, string> format) =>
        Replace(text, raw => Read(raw) is { } file ? format(file) : raw);

    public static string MapNotebooks(string text, Func<string, string, string> format) =>
        Replace(text, raw => raw.StartsWith("#[", StringComparison.Ordinal)
            ? format(raw, Unescape(raw[2..raw.IndexOf(" | ", StringComparison.Ordinal)])) : raw);

    public static List<(string Raw, string Desk, string? Entry)> NotebookTokens(string text)
    {
        var tokens = new List<(string, string, string?)>();
        if (text.Contains("#[", StringComparison.Ordinal)) Replace(text, raw =>
        {
            if (!raw.StartsWith("#[", StringComparison.Ordinal)) return raw;
            string[] parts = raw[2..^1].Split(" | ");
            tokens.Add((raw, parts[1], parts.ElementAtOrDefault(2)));
            return raw;
        });
        return tokens;
    }

    private static string Replace(string text, Func<string, string> format)
    {
        if (!text.Contains("@[", StringComparison.Ordinal) && !text.Contains("#[", StringComparison.Ordinal)) return text;
        string? fence = null;
        var lines = text.Split('\n');
        for (int i = 0; i < lines.Length; i++)
        {
            var marker = Regex.Match(lines[i], @"^ {0,3}(\x60{3,}|~{3,})(.*)$");
            if (marker.Success)
            {
                string tag = marker.Groups[1].Value, rest = marker.Groups[2].Value;
                if (fence != null)
                {
                    if (tag.StartsWith(fence, StringComparison.Ordinal) && rest.Trim() == "") fence = null;
                    continue;
                }
                if (tag[0] != 96 || !rest.Contains((char)96)) { fence = tag; continue; }
            }
            if (fence == null) lines[i] = Fragments.Replace(lines[i], m => format(m.Value));
        }
        return string.Join('\n', lines);
    }
}
