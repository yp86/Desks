using System.Text.RegularExpressions;

namespace Desks;

internal static class TestCounts
{
    // Runs inside the project's own Node test runner. Only per-file summaries
    // count tests: a global summary can count an empty file as a passing test.
    private const string Reporter = """
        export default async function* countNodeTests(events) {
          const totals={passed:0,failed:0,skipped:0};
          for await (const {type,data} of events) if(type==='test:summary' && data.file) {
            const c=data.counts;
            totals.passed+=c.passed||0;
            totals.failed+=(c.failed||0)+(c.cancelled||0);
            totals.skipped+=(c.skipped||0)+(c.todo||0);
          }
          yield JSON.stringify(totals)+'\n';
        }
        """;

    public static JObject? Trx(string xml)
    {
        var tag = Regex.Match(xml, @"<Counters\b[^>]*>");
        if (!tag.Success) return null;
        int Count(string name) => int.TryParse(Regex.Match(tag.Value, "\\b" + name + "=\"([0-9]+)\"").Groups[1].Value, out int n) ? n : 0;
        int notRun = Regex.Count(xml, "<UnitTestResult\\b[^>]*\\boutcome=\"NotExecuted\"");
        return Obj(new { passed = Count("passed"), failed = Count("failed") + Count("error") + Count("timeout") + Count("aborted"),
            skipped = Math.Max(Count("notExecuted") + Count("inconclusive"), notRun) });
    }

    public static string? Outcome(JObject? counts) => counts == null ? null : counts.Flag("unknown") ? "unknown" :
        counts.Flag("failed") ? "failed" : counts.Flag("passed") ? "passed" : counts.Flag("skipped") ? "skipped" : "zero";

    private static async Task<string> Read(string cwd, string file)
    {
        try
        {
            var info = FileIdentity.Get(file);
            if (info.At(file) && FileNames.Contains(cwd, info.Actual) && info.Regular && info.Links == 1 && info.Length <= 32 * 1024 * 1024)
                return await File.ReadAllTextAsync(file);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        return "";
    }

    private static async Task<JObject?> Results(string cwd, string folder)
    {
        try
        {
            if (!FileNames.Contains(cwd, folder) || !FileIdentity.Get(folder).At(folder)) return null;
            int passed = 0, failed = 0, skipped = 0, files = 0;
            foreach (var file in Directory.EnumerateFiles(folder).Where(f => Regex.IsMatch(Path.GetFileName(f), @"^desks.*\.trx$", RegexOptions.IgnoreCase)))
            {
                var counts = Trx(await Read(cwd, file));
                if (counts == null) continue;
                files++;
                passed += counts.Int("passed");
                failed += counts.Int("failed");
                skipped += counts.Int("skipped");
            }
            return files == 0 ? null : Obj(new { passed, failed, skipped });
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }

    internal static async Task<(string[] Command, string? Name, Func<Task<JObject?>>? Read)> Prepare(
        string[] argv, string cwd, string temp)
    {
        string name = Regex.Replace(Path.GetFileName(argv[0].Replace('\\', '/')).ToLowerInvariant(), @"\.(exe|cmd)$", "");
        int Option(string key) => Array.FindIndex(argv, arg => arg.Split('=', 2)[0].Replace('_', '-') == key);
        string[] command = argv;
        Func<Task<JObject?>>? read = null;
        if (name == "node" && argv.Contains("--test"))
        {
            if (Option("--test-reporter") < 0 && Option("--test-reporter-destination") < 0)
            {
                string file = Path.Join(temp, "node-tests.jsonl");
                command = [argv[0], "--test-reporter=tap", "--test-reporter-destination=stdout",
                    "--test-reporter=data:text/javascript," + Uri.EscapeDataString(Reporter), "--test-reporter-destination=" + file, .. argv[1..]];
                read = async () => TryParse((await Read(cwd, file)).Trim().Split('\n')[^1]) as JObject;
            }
        }
        else if (name == "dotnet" && argv.ElementAtOrDefault(1) == "test")
        {
            string global = await Read(cwd, Path.Join(cwd, "global.json"));
            if (!global.Contains("Microsoft.Testing.Platform", StringComparison.OrdinalIgnoreCase))
            {
                int i = Option("--results-directory");
                var own = i < 0 ? null : argv[i].Split('=', 2).ElementAtOrDefault(1) ?? argv.ElementAtOrDefault(i + 1);
                string results = string.IsNullOrEmpty(own) ? Path.Join(temp, "dotnet-tests") : Path.GetFullPath(own, cwd);
                string[] location = string.IsNullOrEmpty(own) ? ["--results-directory", results] : [];
                command = [argv[0], "test", "--logger", "trx;LogFilePrefix=desks", .. location, .. argv[2..]];
                read = () => Results(cwd, results);
            }
        }
        else return (argv, null, null);
        return (command, name, read);
    }

    public static async Task<(JObject Result, JObject? Tests)> Run(string[] argv, string cwd, string temp,
        Func<string[], Task<JObject>> run)
    {
        var (command, name, read) = await Prepare(argv, cwd, temp);
        var result = await run(command);
        if (name == null || result["exitCode"].Missing()) return (result, null);
        var counts = read == null ? null : await read();
        return (result, counts != null ? Obj(new { kind = name }).Assign(counts) :
            Equal(result["exitCode"], 0) ? Obj(new { kind = name, unknown = true }) : null);
    }
}
