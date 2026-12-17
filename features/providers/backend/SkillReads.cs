using System.Text.RegularExpressions;

namespace Desks;

internal static partial class SkillReads
{
    private static readonly Regex Reader = new(@"^(?:cat|bat|sed|head|tail|nl|less|more|type|gc|get-content)$", Ignore);
    private static readonly Regex ChangeDir = new(@"^(?:cd|chdir|sl|pushd|popd|set-location|push-location|pop-location)$", Ignore);
    private static readonly Regex Exit = new(@"^(?:exit|return|exec|break|continue|throw|trap)$", Ignore);
    private static readonly Regex Assignment = new(@"^(?:\w+=.*|\$[\w:]+|=)$");
    private static readonly Regex Header = new(@"^\uFEFF?---[ \t]*\r?\n((?:[a-z][\w-]*:[^\r\n]*\r?\n|[ \t][^\r\n]*\r?\n|\r?\n)+)---[ \t]*\r?$",
        Ignore | RegexOptions.Multiline | RegexOptions.NonBacktracking);
    private static string Command(string? word) =>
        Regex.Replace(Regex.Replace(word ?? "", @"^\$[\w:]+=", "").Split('/', '\\')[^1], @"\.exe$", "", Ignore);
    private static bool Rooted(string path) => Regex.IsMatch(path, @"^(?:[a-z]:|[\\/~$%])", Ignore);
    private static string Join(string dir, string file)
    {
        var parts = new List<string>();
        foreach (string value in (dir + "/" + file).Split('/', '\\'))
        {
            if (value is "" or ".") continue;
            if (value == ".." && parts.Count > 0 && parts[^1] != "..") parts.RemoveAt(parts.Count - 1);
            else parts.Add(value);
        }
        return string.Join('/', parts);
    }

    internal static string Name(string? value)
    {
        string name = value?.Trim().TrimStart('/') ?? "";
        return name.Length <= 128 && !Regex.IsMatch(name, @"^(?:[.~]+|[a-z]:)$", Ignore) &&
            !Regex.IsMatch(name, """[\x00-\x1f\\*?$%{}\[\]<>|"'\x60]""") ? name : "";
    }

    internal static string FromPath(string? file, string dir = "")
    {
        if (string.IsNullOrEmpty(file)) return "";
        string full = Rooted(file) ? file : Join(dir, file);
        return Name(Regex.Match(full, @"([^\\/]+)[\\/]+SKILL\.md$", Ignore).Groups[1].Value);
    }

    // A zero exit status only proves the final command and its && prerequisites.
    private static HashSet<Step> Proven(List<Step> steps, Shell shell)
    {
        var proven = new HashSet<Step>();
        int end = steps.Count - 1;
        while (end > 0 && steps[end].Words.Count == 0 && !steps[end].Opaque && steps[end - 1].Op == ";") end--;
        if (steps.Any(step => step.Words.Any(word => Exit.IsMatch(word)))) return proven;
        while (end >= 0)
        {
            int start = end;
            while (start > 0 && steps[start - 1].Op == "|") start--;
            var before = start > 0 ? steps[start - 1].Op : "";
            if (before == "||" || steps[start].Words.FirstOrDefault() == "!") break;
            proven.Add(steps[end]);
            if (shell == Shell.Windows &&
                Regex.IsMatch(Command(steps[start].Words.Find(w => !Assignment.IsMatch(w))), @"^(?:get-content|gc)$", Ignore)
                && steps.Skip(start + 1).Take(end - start).All(step => !step.Opaque &&
                    Regex.IsMatch(step.Words.FirstOrDefault() ?? "", @"^(?:select|select-object|out-string)$", Ignore)))
                proven.Add(steps[start]);
            if (before != "&&") break;
            end = start - 1;
        }
        return proven;
    }

    private static HashSet<string> Printed(string output)
    {
        var names = new HashSet<string>();
        foreach (Match match in Header.Matches(output))
        {
            string header = match.Groups[1].Value;
            if (!Regex.IsMatch(header, @"(?m)^description:[ \t]*\S")) continue;
            string name = Regex.Match(header, @"(?m)^name:[ \t]*(.+?)[ \t]*\r?$").Groups[1].Value;
            string normalized = Name(Regex.Replace(name, """^(["'])(.*)\1$""", "$2"));
            if (normalized != "") names.Add(normalized);
        }
        return names;
    }

    public static IEnumerable<string> Names(JObject item, string folder)
    {
        if ((item["exitCode"].Missing() ? item["exit_code"] : item["exitCode"]) is not { Type: JTokenType.Integer } code ||
            item.Text("command") is not string command || !command.Contains("SKILL.md", StringComparison.OrdinalIgnoreCase)) return [];
        var (script, shell) = Script(command);
        var list = Split(script, shell);
        var proven = code.ToString() == "0" ? Proven(list, shell) : [];
        var names = new HashSet<string>();
        HashSet<string>? printed = null;
        void Record(string name, bool known)
        {
            if (name != "" && (known || (printed ??= Printed(item.Str("aggregatedOutput", item.Str("aggregated_output")))).Contains(name)))
                names.Add(name);
        }

        string start = item.Flag("cwd") ? item.Str("cwd") : folder, dir = start;
        for (int i = 0; i < list.Count; i++)
        {
            var step = list[i];
            var words = step.Words.SkipWhile(w => Assignment.IsMatch(w)).ToList();
            string tool = Command(words.FirstOrDefault());
            var args = words.Skip(1).ToList();
            bool known = proven.Contains(step) && !step.Opaque;
            if (words.Any(w => ChangeDir.IsMatch(w)))
            {
                string? target = known && ChangeDir.IsMatch(tool) && step.Op != "|" && (i == 0 || list[i - 1].Op != "|")
                    ? args.FindLast(arg => !arg.StartsWith('-')) : null;
                dir = target == null ? "" : Rooted(target) ? target : Join(dir, target);
            }
            if (!step.Opaque && FileRead.IsMatch(tool))
            {
                Record(FromPath(args.FirstOrDefault(), start), known);
                continue;
            }
            if (step.Opaque || !Reader.IsMatch(tool) || shell == Shell.Posix && tool.Equals("type", StringComparison.OrdinalIgnoreCase) ||
                tool.Equals("sed", StringComparison.OrdinalIgnoreCase) && args.Any(arg => Regex.IsMatch(arg, @"^(?:-[a-z]*i|--in-place)")))
                continue;
            foreach (string arg in args) Record(FromPath(arg, dir), known);
        }
        return names;
    }
}
