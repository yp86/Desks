using System.Text;
using System.Text.RegularExpressions;

namespace Desks;

internal sealed record CommandScope(bool FullSuite, bool ManualOnly, string[] Targets);

internal static class MergeTemplate
{
    private const string FileSlot = "{파일}", CaseSlot = "{테스트이름}";
    private static readonly string[] NodeValues = ["--test-name-pattern", "--test-skip-pattern", "--test-concurrency", "--test-timeout",
        "--test-reporter", "--test-reporter-destination", "--test-shard", "--test-isolation", "--experimental-test-isolation"];
    private static readonly CommandScope Manual = new(false, true, []);
    private static readonly CommandScope Full = new(true, true, []);
    private static bool Plain(string value) => !Regex.IsMatch(value, @"[\x00-\x1f\x7f]");
    internal static string Executable(string[] argv) =>
        Regex.Replace(Path.GetFileName(argv[0].Replace('\\', '/')).ToLowerInvariant(), @"\.(exe|cmd)$", "");
    internal static string Option(string arg) => arg.Split('=', 2)[0].Replace('_', '-');
    public static bool HasNameFilter(string[] argv) => argv.Length > 0 && Executable(argv) == "node" && argv.Any(a => Option(a) == "--test-name-pattern");

    public static string[] Split(string? line)
    {
        if (line == null || !Plain(line) || line.Length > 4096) throw new DeskError("검증 명령 한 줄을 입력해 주세요.");
        var argv = new List<string>();
        var token = new StringBuilder();
        char quote = '\0';
        bool started = false;
        for (int i = 0; i < line.Length; i++)
        {
            char c = line[i];
            if (c == '\\' && quote != 0 && i + 1 < line.Length && line[i + 1] == quote) { token.Append(line[++i]); continue; }
            if (quote != 0) { if (c == quote) quote = '\0'; else token.Append(c); continue; }
            if (c is '"' or '\'') { quote = c; started = true; continue; }
            if (c == ' ')
            {
                if (started) { argv.Add(token.ToString()); token.Clear(); started = false; }
                continue;
            }
            token.Append(c);
            started = true;
        }
        if (quote != 0) throw new DeskError("명령의 따옴표를 닫아 주세요.");
        if (started) argv.Add(token.ToString());
        return [.. argv];
    }

    private static CommandScope Operands(string[] args, string[] values, string[] flags, string extension = @"\.[cm]?[jt]sx?$")
    {
        var files = new List<string>();
        bool filtered = false;
        for (int i = 0; i < args.Length; i++)
        {
            string arg = args[i];
            if (arg == "--") { files.AddRange(args[(i + 1)..]); break; }
            if (!arg.StartsWith('-')) { files.Add(arg); continue; }
            if (flags.Contains(arg)) continue;
            var parts = arg.Split('=', 2);
            string option = parts[0];
            if (!values.Contains(option)) return Manual;
            var value = parts.ElementAtOrDefault(1) ?? args.ElementAtOrDefault(++i);
            if (string.IsNullOrEmpty(value) || value.StartsWith("--", StringComparison.Ordinal)) return Manual;
            if (option is "--test-name-pattern" or "--test-skip-pattern" or "--test-shard") filtered = true;
        }
        if (files.Count == 0) return filtered ? Manual : Full;
        string[] targets = files.Select(f => Regex.Replace(f.Replace('\\', '/'), @"^\./", "")).Where(f => f != FileSlot).ToArray();
        return targets.Any(f => !Regex.IsMatch(f, extension, RegexOptions.IgnoreCase) || Regex.IsMatch(f, @"[?*\[\]{}]"))
            ? Manual : new(false, false, targets);
    }

    public static CommandScope Scope(string[] argv, bool markedFull = false)
    {
        if (markedFull) return Full;
        if (argv.Length == 0) return Manual;
        var args = argv[1..];
        switch (Executable(argv))
        {
            case "node" when args.Contains("--test"):
                return Operands(args, NodeValues, ["--test", "--test-only", "--no-warnings", "--enable-source-maps"]);
            case "pytest": return Operands(args, ["--maxfail"], ["-q", "-v", "-x"], @"\.py$");
            case "jest" or "vitest":
                return Operands(Executable(argv) == "vitest" && args.FirstOrDefault() == "run" ? args[1..] : args,
                    ["--maxWorkers"], ["--runInBand", "--runTestsByPath"]);
            case "dotnet" when args.FirstOrDefault() == "test":
                int filter = Array.FindIndex(args, a => a == "--filter" || a.StartsWith("--filter=", StringComparison.Ordinal));
                if (filter < 0) return Full;
                bool separate = args[filter] == "--filter";
                var value = separate ? args.ElementAtOrDefault(filter + 1) : args[filter][9..];
                bool only = args[1..filter].All(a => Regex.IsMatch(a, @"^[^-].*\.(?:csproj|slnx?)$", RegexOptions.IgnoreCase))
                    && args.Length == filter + (separate ? 2 : 1);
                return only && Regex.IsMatch(value ?? "", @"^(?:FullyQualifiedName|Name)=[a-zA-Z0-9_.+\x60]+$") ? new(false, false, []) : Manual;
            case "npm" or "pnpm" or "yarn" or "bun":
                var script = args.FirstOrDefault() is "run" or "run-script" ? args[1..] : args;
                return script is ["test" or "t" or "tst"] ? Full : Manual;
            default: return Manual;
        }
    }

    private static void ValidateFilter(string pattern)
    {
        var parts = Regex.Match(pattern, @"^/(.*)/([a-z]*)$");
        var flags = parts.Groups[2].Value;
        if (flags.Distinct().Count() != flags.Length || flags.Any(c => !"dgimsuvy".Contains(c)) || flags.Contains('u') && flags.Contains('v'))
            throw new DeskError("테스트 이름 필터의 정규식을 확인해 주세요.");
        try { _ = new Regex(parts.Success ? parts.Groups[1].Value : pattern, RegexOptions.ECMAScript, TimeSpan.FromSeconds(1)); }
        catch (ArgumentException) { throw new DeskError("테스트 이름 필터의 정규식을 확인해 주세요."); }
    }

    public static JObject Normalize(JObject input)
    {
        string name = input.Str("name");
        if (!Plain(name) || string.IsNullOrWhiteSpace(name) || name.Length > 100) throw new DeskError("검증 명령 이름을 입력해 주세요.");
        var source = input["command"].Missing() ? input["argv"] : input["command"];
        const string badArgs = "실행 파일과 명령 인수를 확인해 주세요.";
        string[] argv = source is JArray array ? array.Select(arg => arg.StringValue() ?? throw new DeskError(badArgs)).ToArray() : Split(source.StringValue());
        if (argv.Length is 0 or > 96 || argv.Any(a => !Plain(a) || a.Length > 4096) || argv[0].Length == 0 || argv[0].Contains('{')) throw new DeskError(badArgs);
        int minutes = 10;
        if (!input["timeoutMinutes"].Missing() && (!int.TryParse(input["timeoutMinutes"]!.ToString(), out minutes) || minutes is < 1 or > 120))
            throw new DeskError("제한 시간은 1~120분으로 입력해 주세요.");
        string[] files = argv.Where(a => a.Contains(FileSlot)).ToArray();
        if (files.Length > 1 || files.Any(a => a != FileSlot)) throw new DeskError("{파일}은 독립된 인수 하나로 입력해 주세요.");
        int names = argv.Count(a => a.Contains(CaseSlot));
        if (names > 0 || HasNameFilter(argv))
        {
            int i = Array.FindIndex(argv, a => Option(a) == "--test-name-pattern");
            string? pattern = i < 0 ? null : argv[i].Split('=', 2).ElementAtOrDefault(1) ?? argv.ElementAtOrDefault(i + 1);
            if (Executable(argv) != "node" || !argv.Contains("--test") || argv.Count(a => Option(a) == "--test-name-pattern") != 1 ||
                string.IsNullOrEmpty(pattern) || names > 0 && (names != 1 || files.Length == 0 || pattern != CaseSlot) ||
                argv.Any(a => Option(a).StartsWith("--test-reporter", StringComparison.Ordinal) || Option(a) == "--test-only"))
                throw new DeskError("케이스 통과 확인은 node --test --test-name-pattern={테스트이름} {파일} 형식을 사용해 주세요.");
            if (names == 0) ValidateFilter(pattern);
        }
        if (files.Length > 0 && (Executable(argv) is "bash" or "sh" or "zsh" or "pwsh" or "powershell" or "cmd" ||
            argv.Any(a => a is "-c" or "-e" or "--eval" or "-Command" or "/c")))
            throw new DeskError("파일 값은 셸이나 코드 평가 명령에 전달할 수 없어요.");
        var scope = Scope(argv, Equal(input["fullSuite"], true));
        var command = source.StringValue()?.Trim() ?? string.Join(' ', argv.Select(a => a.IndexOfAny([' ', '"', '\'', '\t']) < 0 ?
            a : "\"" + a.Replace("\"", "\\\"") + "\""));
        return input.Pick("id").Assign(new { name = name.Trim(), command, argv, timeoutMinutes = minutes,
            fullSuite = scope.FullSuite, manualOnly = scope.ManualOnly });
    }

    public static JObject Prepare(JObject template, JObject selection, Func<string, bool> regular)
    {
        var item = Normalize(template);
        var args = item.Strings("argv").ToArray();
        string file = selection.Str("file"), testName = selection.Str("testName"), reason = selection.Str("reason");
        if (args.Contains(FileSlot))
        {
            FileNames.RequireValid(file);
            if (!regular(file) || FileNames.IsPrivate(file)) throw new DeskError("합친 커밋에 있는 일반 테스트 파일을 지정해 주세요.");
        }
        else if (file.Length != 0) throw new DeskError("이 명령에는 파일 입력이 없어요.");
        if (!Plain(testName) || testName.Length > 500 || selection.Flag("testName") && selection.Text("testName") == null ||
            (args.Any(a => a.Contains(CaseSlot)) ? testName.Trim().Length == 0 : testName.Length != 0))
            throw new DeskError("선택한 테스트 이름을 확인해 주세요.");
        if (selection.Flag("reason") && selection.Text("reason") == null || reason.Length > 1500) throw new DeskError("선택한 이유를 확인해 주세요.");
        string literal = Regex.Replace(testName, @"[.*+?^\x24{}()|\[\]\\]", m => "\\" + m.Value);
        var argv = args.Select(a => a == FileSlot ? "./" + file : a.Replace(CaseSlot, "^" + literal + "$")).ToArray();
        var check = Obj(new { templateId = item["id"], name = item["name"], file, testName, reason, argv,
            timeoutMs = item.Int("timeoutMinutes") * 60000, fullSuite = item["fullSuite"] });
        if (HasNameFilter(argv)) check["caseEvidenceVersion"] = 1;
        return check;
    }
}
