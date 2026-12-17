using System.Text;
using System.Text.RegularExpressions;

namespace Desks;

internal static class Verification
{
    public static string Mask(string value) => Regex.Replace(
        Regex.Replace(value, @"\bBearer\s+[\w.~+/=-]+|\bsk-(?:proj-)?[\w.-]{8,}", "[숨김]", RegexOptions.IgnoreCase),
        """(["']?(?:password|api[_-]?key|token)["']?\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,}]+)""", "$1[숨김]", RegexOptions.IgnoreCase);

    public static string? AuditNetworkError(string[] argv, string output)
    {
        if (argv.Length < 2 || !Regex.IsMatch(argv[0], @"^dotnet(?:\.exe)?$", RegexOptions.IgnoreCase) ||
            argv[1] is not ("test" or "restore") || Encoding.UTF8.GetByteCount(output) > 16384) return null;
        string[] messages = [
            "error NU1900: Warning As Error: Error occurred while getting package vulnerability data: Unable to load the service index for source https://api.nuget.org/v3/index.json.",
            "error NU1900: 경고를 오류로 처리: 패키지 취약성 데이터를 가져오는 동안 오류가 발생했습니다. https://api.nuget.org/v3/index.json 원본에 대한 서비스 인덱스를 로드할 수 없습니다."
        ];
        var projects = new HashSet<string>();
        var failed = new List<string>();
        string? observed = null;
        foreach (string raw in output.Split('\n'))
        {
            string line = raw.Trim();
            if (line.Length == 0 || Regex.IsMatch(line, @"^(?:Determining projects to restore\.\.\.|복원할 프로젝트를 확인하는 중\.\.\.|(?:All projects are|\d+ of \d+ projects are) up-to-date for restore\.|복원할 (?:모든 프로젝트가|\d+ 프로젝트의 \d+이\(가\)) 최신 상태입니다\.)$")) continue;
            Match Find(string pattern) => Regex.Match(line, pattern, RegexOptions.IgnoreCase);
            var diagnostic = Find(@"^(.+\.(?:cs|fs|vb)proj)\s*:\s*(error NU1900: .+?)(?:\s+\[[^\]]+\.(?:cs|fs|vb)proj\])?$");
            if (diagnostic.Success && messages.Contains(diagnostic.Groups[2].Value))
            {
                observed = diagnostic.Groups[2].Value;
                projects.Add(diagnostic.Groups[1].Value);
                continue;
            }
            var en = Find(@"^(Failed to restore|Restored) (.+\.(?:cs|fs|vb)proj) \(in [\d.,\s]+[a-z]+\)\.$");
            var ko = Find(@"^(.+\.(?:cs|fs|vb)proj)을\(를\) [\d.,\s]+[가-힣a-z]+ 동안 (복원하지 못했습니다|복원했습니다)\.$");
            if (en.Success) { if (en.Groups[1].Value == "Failed to restore") failed.Add(en.Groups[2].Value); }
            else if (ko.Success) { if (ko.Groups[2].Value == "복원하지 못했습니다") failed.Add(ko.Groups[1].Value); }
            else return null;
        }
        return failed.All(projects.Contains) ? observed : null;
    }

    public static void Inputs(JObject? criterion, JObject files)
    {
        var relevant = criterion.ArrayOf("inputs").Count > 0 && !criterion.Strings("inputs").Contains("*") ?
            files.Pick(criterion.Strings("inputs").ToArray()) : files;
        var gaps = ReviewInputs.Gaps(relevant);
        if (gaps.Count > 0) throw new DeskError("복원할 수 없는 검증 입력 · " + ReviewInputs.GapSummary(gaps));
    }

    public static (string Output, bool Pass, JObject? Tests) Verdict(JObject result, JObject? criterion, JObject? tests)
    {
        var outcome = TestCounts.Outcome(tests);
        string note = outcome switch
        {
            "zero" => "\nDesks 판정: 지정한 테스트가 0건 실행됐어요.",
            "skipped" => "\nDesks 판정: 지정한 테스트가 모두 건너뛰기 상태예요.",
            "unknown" => "\nDesks 판정: 테스트 실행 기록을 찾지 못해 통과를 확인할 수 없어요.",
            _ => ""
        };
        string output = Mask(result.Str("stdout") + "\n" + result.Str("stderr") + note);
        return (output, Equal(result["exitCode"], 0) && output.Contains(criterion.Str("contains")) && outcome is null or "passed",
            tests?.With(new { outcome }));
    }

    public static string? EnvironmentError(string[] argv, string output, bool failed, bool audit)
    {
        bool Has(string pattern) => Regex.IsMatch(output, pattern, RegexOptions.IgnoreCase);
        if (!failed || Has(@"Assertion(?:Error|Exception)|AssertFailedException|XunitException|\bnot ok \d|# fail [1-9]|Failed!\s*-|Failed:\s*[1-9]|실패:\s*[1-9]")) return null;
        if (audit && AuditNetworkError(argv, output) is { } issue) return issue;
        var temp = Regex.Match(output, @"[^\r\n]*\bMSB1025\b[^\r\n]*", RegexOptions.IgnoreCase);
        if (temp.Success && !Has(@"\bNU1900\b") && Has(@"UnauthorizedAccessException|access (?:is )?denied|액세스가 거부") &&
            Has(@"(?:[\\/]temp[\\/]|[\\/]tmp[\\/]|\.desks-tmp-|temporary (?:file|folder|directory)|임시 (?:파일|폴더))"))
            return temp.Value.Trim().Clip(4096);
        return null;
    }

    public static string ShortOutput(string output)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(output);
        return bytes.Length <= 16384 ? output : Encoding.UTF8.GetString(bytes.AsSpan()[^16384..]);
    }
}
