using System.Text;
using System.Text.RegularExpressions;

namespace Desks;

// Parse reported CLI text as data. Never run it. A command in a nested block may
// have been skipped, so it cannot prove that the corresponding skill was read.
internal static partial class SkillReads
{
    private enum Shell { Windows, Posix, Unknown }
    private sealed class Step(bool opaque = false)
    {
        public readonly List<string> Words = [];
        public bool Opaque = opaque, Quoted;
        public string Op = "";
    }
    private const RegexOptions Ignore = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
    private static readonly Regex FileRead = new(@"^(?:\$[\w:]+=)?\[(?:system\.)?io\.file\]::readall(?:text|lines)$", Ignore);
    private static readonly Regex ReadArgs = new("""^\(\s*(?:'((?:[^']|'')*)'|"([^"\x60$]*)")\s*(?:,\s*\[[\w.]+\]::\w+\s*)?\)""");
    private static readonly Regex WindowsSyntax = new("""(?:^|[\s"'=])(?:[a-z]:\\|\.{1,2}\\|\\\\)|\b(?:get-content|gc|set-location)\b|\[(?:system\.)?io\.file\]::""", Ignore);

    private static (string Script, Shell Shell) Script(string command)
    {
        var head = Regex.Match(command, """^\s*("[^"]*"|'[^']*'|\S+)\s+""");
        string name = head.Groups[1].Value.Replace("\"", "").Replace("'", "").Split('/', '\\')[^1];
        var match = Regex.Match(name, @"^((?:ba|z|da)?sh|powershell|pwsh|cmd)(?:\.exe)?$", Ignore);
        if (!match.Success) return (command, WindowsSyntax.IsMatch(command) ? Shell.Windows : Shell.Unknown);
        var shell = match.Groups[1].Value.ToLowerInvariant() is "powershell" or "pwsh" or "cmd" ? Shell.Windows : Shell.Posix;
        string rest = command[head.Length..];
        var flag = shell == Shell.Posix ? Regex.Match(rest, @"(?:^|\s)-[a-z]*c\s+") :
            Regex.Match(rest, @"(?:^|\s)(?:-c|-command|/c)\s+", Ignore);
        if (!flag.Success) return ("", shell);
        string script = rest[(flag.Index + flag.Length)..].Trim();
        if (!Regex.IsMatch(script, """^(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s'"\\])+$"""))
            return (shell == Shell.Posix ? "" : script, shell);
        if (script.Length == 0 || script[0] is not ('"' or '\'')) return (script, shell);
        return (Regex.Replace(script, """'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])""", m =>
            m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Success ?
                Regex.Replace(m.Groups[2].Value, """\\(["\\$\x60])""", "$1") : m.Groups[3].Value), shell);
    }

    private static List<Step> Split(string script, Shell shell)
    {
        if (Regex.IsMatch(script, """<<|@["']\r?\n""")) return [];
        bool windows = shell == Shell.Windows, redirect = false;
        int depth = 0;
        char quote = '\0';
        var word = new StringBuilder();
        var current = new Step();
        var list = new List<Step> { current };
        void Flush()
        {
            if (word.Length == 0) return;
            if (!redirect) current.Words.Add(word.ToString());
            redirect = false;
            word.Clear();
        }
        void Separate(string op)
        {
            Flush();
            redirect = false;
            current.Op = op;
            current = new Step(depth > 0);
            list.Add(current);
        }
        bool Escapes(char c)
        {
            if (windows) return true;
            if (quote != '\0') return c is '"' or '\\' or '$' or '\x60';
            return shell == Shell.Posix || char.IsWhiteSpace(c) || "'\"\x60$&|;()<>*?[]{}#!".Contains(c);
        }
        for (int i = 0; i < script.Length; i++)
        {
            char c = script[i], next = i + 1 < script.Length ? script[i + 1] : '\0';
            if (quote != '\'' && c == (windows ? '\x60' : '\\') && next != '\0' && Escapes(next))
            {
                i++;
                if (next == '\r' && i + 1 < script.Length && script[i + 1] == '\n') i++;
                if (next is '\r' or '\n') continue;
                if (windows && (char.IsAsciiLetterOrDigit(next) || next == '_')) word.Append('\x60');
                word.Append(next);
            }
            else if (c == '\x60' && quote != '\'') { current.Opaque = true; word.Append(c); }
            else if (quote != '\0')
            {
                if (c != quote) word.Append(c);
                else if (windows && next == quote) { word.Append(c); i++; }
                else quote = '\0';
            }
            else if (c is '"' or '\'') { quote = c; current.Quoted = true; }
            else if (c == '$' && next == '{')
            {
                int end = script.IndexOf('}', i);
                if (end < 0) return [];
                word.Append(script, i, end - i + 1);
                i = end;
            }
            else if (c is '>' or '<')
            {
                if (word.Length == 1 && (char.IsAsciiDigit(word[0]) || word[0] == '*')) word.Clear();
                Flush();
                if (current.Words.Count == 0) current.Opaque = true;
                if (c == '>')
                {
                    redirect = true;
                    if (next == '>') i++;
                    if (i + 1 < script.Length && script[i + 1] == '&') { i += 2; redirect = false; }
                }
            }
            else if (c == '#' && word.Length == 0) { while (i + 1 < script.Length && script[i + 1] != '\n') i++; }
            else if (c is '|' or '&' && next == c) { Separate(new string(c, 2)); i++; }
            else if (c == '|') { Separate("|"); if (next == '&') i++; }
            else if (c is '\r' or '\n')
            {
                if (word.Length == 0 && !redirect && current.Words.Count == 0 && !current.Opaque && !current.Quoted) continue;
                Separate(";");
                if (windows && Regex.IsMatch(list[^2].Words.LastOrDefault() ?? "", @"^(?:-and|-or|\?\??|:)$", Ignore))
                    current.Opaque = true;
            }
            else if (c is ';' or '&') Separate(c.ToString());
            else if (c == '(' && windows && depth == 0 && FileRead.IsMatch(word.ToString()) &&
                ReadArgs.Match(script[i..]) is { Success: true } call)
            {
                Flush();
                current.Words.Add(call.Groups[1].Success ? call.Groups[1].Value.Replace("''", "'") : call.Groups[2].Value);
                i += call.Length - 1;
            }
            else if (c is '(' or '{') { Flush(); depth++; current.Opaque = true; }
            else if (c is ')' or '}') { Flush(); current.Opaque = true; if (--depth < 0) return []; }
            else if (char.IsWhiteSpace(c) || windows && c == ',') Flush();
            else word.Append(c);
        }
        if (quote != '\0' || depth != 0) return [];
        Flush();
        return list;
    }
}
