using System.Text.RegularExpressions;

namespace Desks;

// Claude's pre-tool hook has the final say even if local settings allow Bash.
internal static class ReviewGuard
{
    private const string Reason = "리뷰에서는 프로젝트를 바꾸지 않는 조회 명령만 실행할 수 있어요. 파일 읽기·검색과 git status·diff·log는 쓸 수 있고, 테스트·빌드·파일 쓰기는 실행하지 않아요. 코드와 저장된 검증 기록으로 판단해 주세요.";
    private static readonly HashSet<string> Tools = new(("cd ls dir cat head tail wc grep egrep fgrep rg pwd echo printf " +
        "find stat file which cut sort basename dirname realpath").Split(' '));
    private static readonly HashSet<string> GitCommands = new(("status diff log show blame ls-files ls-tree rev-parse grep cat-file " +
        "describe shortlog merge-base rev-list name-rev diff-tree show-ref for-each-ref").Split(' '));

    private static bool Allowed(List<string> words)
    {
        string name = words[0];
        var args = words.Skip(1).ToArray();
        if (name == "git")
        {
            int offset = 0;
            while (offset < args.Length && args[offset] is "-C" or "--no-pager") offset += args[offset] == "-C" ? 2 : 1;
            return offset < args.Length && GitCommands.Contains(args[offset]) &&
                !args.Any(arg => Regex.IsMatch(arg, @"^(?:--output(?:=.*)?|-O.*|--open-files-in-pager.*|--ext-diff|--textconv)$"));
        }
        if (!Tools.Contains(name)) return false;
        return !args.Any(arg => name switch
        {
            "find" => Regex.IsMatch(arg, @"^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$"),
            "sort" => Regex.IsMatch(arg, @"^(?:-o.*|--output.*)$"),
            "rg" => Regex.IsMatch(arg, @"^--pre(?:-glob)?(?:=.*)?$"),
            _ => false
        });
    }

    public static bool ReadOnly(string line)
    {
        var words = new List<string>();
        bool found = false;
        char quote = '\0';
        var part = new System.Text.StringBuilder();
        bool started = false;
        void End()
        {
            if (started) words.Add(part.ToString());
            part.Clear();
            started = false;
        }
        for (int i = 0; i < line.Length; i++)
        {
            char ch = line[i];
            if (quote == '\'')
            {
                if (ch == quote) quote = '\0';
                else part.Append(ch);
                continue;
            }
            if (ch is '\x60' or '$') return false;
            if (ch == '\\')
            {
                if (++i == line.Length || line[i] == '\n') return false;
                started = true;
                part.Append(line[i]);
                continue;
            }
            if (quote == '"')
            {
                if (ch == quote) quote = '\0';
                else part.Append(ch);
                continue;
            }
            if (ch is '"' or '\'') { quote = ch; started = true; continue; }
            if (char.IsWhiteSpace(ch) && ch != '\n') { End(); continue; }
            if (ch is '<' or '>' || ch == '&' && i + 1 < line.Length && line[i + 1] == '>')
            {
                if (part.Length == 1 && char.IsAsciiDigit(part[0])) { started = false; part.Clear(); }
                End();
                bool output = ch != '<';
                i += ch == '&' ? 2 : 1;
                while (i < line.Length && line[i] is '>' or '<') i++;
                while (i < line.Length && line[i] == ' ') i++;
                int begin = i;
                if (i < line.Length && line[i] == '&') i++;
                while (i < line.Length && !char.IsWhiteSpace(line[i]) && line[i] is not (';' or '&' or '|' or '<' or '>')) i++;
                string path = line[begin..i];
                if (path.Length == 0 || (output ? path is not ("/dev/null" or "&1" or "&2") :
                    path.IndexOfAny(['(', ')', '$', '\x60', '\\']) >= 0)) return false;
                i--;
                continue;
            }
            if (ch is ';' or '|' or '&' or '\n')
            {
                End();
                if (words.Count == 0) continue;
                if (!Allowed(words)) return false;
                words.Clear();
                found = true;
                continue;
            }
            if (ch is '(' or ')' or '{' or '}') return false;
            part.Append(ch);
            started = true;
        }
        End();
        return quote == '\0' && (words.Count > 0 ? Allowed(words) : found);
    }

    internal static async Task<int> Hook()
    {
        try
        {
            string command = ParseObject(await Console.In.ReadToEndAsync()).Child("tool_input").Str("command");
            if (!ReadOnly(command))
                Console.WriteLine(Json(new { hookSpecificOutput = new { hookEventName = "PreToolUse", permissionDecision = "deny",
                    permissionDecisionReason = Reason } }));
            return 0;
        }
        catch (Exception) { Console.Error.WriteLine(Reason); return 2; }
    }
}
