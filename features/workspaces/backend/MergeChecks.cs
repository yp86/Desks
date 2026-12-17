using System.Text.RegularExpressions;

namespace Desks;

internal delegate Task<JObject> MergeCommand(string folder, string[] argv, CancellationToken ct, string? group, string temp, int timeout);
internal delegate Task<JObject> QueryProvider(JObject request, ToolSet tools, CancellationToken ct, Action<JObject>? usage);

internal static partial class MergeChecks
{
    private const string Reporter = """
        import path from 'node:path';
        async function* reportNodeCases(target,events) {
          let passed=0, skipped=0, namedPasses=0, namedSkipped=0;
          for await(const {type,data} of events){
            const matchesFile=data.file&&(!target.file||path.normalize(data.file)===target.file);
            if(matchesFile && type==='test:summary'){
              passed+=data.counts.passed;
              skipped+=data.counts.skipped+data.counts.todo;
            }
            if(matchesFile && target.name && data.name===target.name && data.details?.type==='test' && (type==='test:pass'||type==='test:fail')){
              if(data.skip||data.todo)namedSkipped++;
              else if(type==='test:pass')namedPasses++;
            }
            if(type==='test:fail')yield JSON.stringify({error:data.details?.error?.message||data.name})+'\n';
            if(type==='test:stderr'||type==='test:stdout')yield JSON.stringify({log:data.message})+'\n';
          }
          yield JSON.stringify({passed,skipped,namedPasses,namedSkipped})+'\n';
        }
        """;

    private static string[] ExecutionArgs(JObject check, string target)
    {
        var args = check.Strings("argv").ToArray();
        if (MergeTemplate.HasNameFilter(args))
        {
            var settings = new { file = check.Flag("file") ? Path.Combine(target, check.Str("file")) : null, name = check.Str("testName") };
            string source = Reporter + "\nexport default events=>reportNodeCases(" + Json(settings) + ",events);";
            args = [args[0], "--test-reporter=data:text/javascript," + Uri.EscapeDataString(source), .. args[1..]];
        }
        if (OperatingSystem.IsWindows() && Regex.IsMatch(args[0], @"^npm(?:\.cmd)?$", RegexOptions.IgnoreCase))
        {
            string? dir = Installed.PathDirs().FirstOrDefault(dir => File.Exists(Path.Join(dir, "node.exe")));
            var launcher = dir == null ? null : Path.Combine(dir, "node_modules", "npm", "bin", "npm-cli.js");
            if (launcher == null || !File.Exists(launcher)) throw new DeskError("현재 Node 설치 폴더에서 npm-cli.js를 찾을 수 없어요.", "commandFailure");
            args = [Path.Join(dir, "node.exe"), launcher, .. args[1..]];
        }
        return args;
    }

    private static JObject Outcome(JObject result, JObject check)
    {
        string Join(params string?[] lines) => string.Join('\n', lines.Where(s => !string.IsNullOrEmpty(s)));
        string output = Join(result.Text("stdout"), result.Text("stderr"));
        string status = Equal(result["exitCode"], 0) ? "passed" : "failed";
        if (MergeTemplate.HasNameFilter(check.Strings("argv").ToArray()))
        {
            var events = result.Str("stdout").Split('\n').Select(TryParse).OfType<JObject>().ToList();
            var evidence = events.FindLast(e => e["passed"]?.Type == JTokenType.Integer);
            output = Join([.. events.Select(e => e.Text("error") ?? e.Text("log")), result.Text("stderr")]);
            bool skipped = evidence.Flag(check.Flag("testName") ? "namedSkipped" : "skipped");
            if (status == "passed" && (!evidence.Flag("passed") || skipped || check.Flag("testName") && !evidence.Flag("namedPasses")))
            {
                status = "unverified";
                output = Join(output, skipped ? "선택한 테스트가 건너뛰기 또는 TODO 상태예요." : "선택한 파일에서 해당 이름의 테스트 통과를 확인하지 못했어요.");
            }
        }
        return Obj(new { status, exitCode = result["exitCode"], output = Verification.Mask(output).Trim().Tail(16000) });
    }

    public static async Task<JObject> Run(string folder, string sha, List<JObject> checks, CancellationToken ct,
        Func<JArray, Task>? update, string? group, MergeCommand? run = null)
    {
        if (checks.Count == 0) throw new DeskError("실행할 검증 항목을 선택해 주세요.");
        var files = await Manifest(folder, sha, ct);
        var scratch = FileIdentity.Get(Directory.CreateTempSubdirectory("desks-merge-checks-").FullName).Actual;
        var rows = checks.Select(check => check.With(new { status = "notRun" })).ToList();
        Task Publish() => update?.Invoke((JArray)new JArray(rows).DeepClone()) ?? Task.CompletedTask;
        run ??= (dir, args, stop, owner, temp, timeout) => Sandbox.Execute(dir, args, stop, owner, temp, timeout: timeout);
        try
        {
            var source = Path.Join(scratch, "source-" + Uid());
            Directory.CreateDirectory(source);
            await Checkout(folder, sha, source, files, ct);
            if (files.Keys.All(k => k != "node_modules" && !k.StartsWith("node_modules/", StringComparison.Ordinal)))
                await Dependencies(folder, source, ct);
            foreach (var row in rows)
            {
                if (ct.IsCancellationRequested) break;
                var started = Milliseconds();
                row["status"] = "running";
                await Publish();
                var target = Path.Join(scratch, "check-" + Uid());
                bool stopAfter = false;
                try
                {
                    CopyTree(source, target, ct);
                    var temp = Path.Join(target, ".desks-tmp-" + Uid());
                    Directory.CreateDirectory(temp);
                    var result = await run(target, ExecutionArgs(row, target), ct, group, temp, row.Int("timeoutMs", 600000));
                    row.Assign(Outcome(result, row));
                }
                catch (Exception e) when (e is not DeskError { Code: "holdsLease" })
                {
                    row.Assign(new { status = ct.IsCancellationRequested ? "stopped" : "error", output = e.Message });
                    stopAfter = ct.IsCancellationRequested || !(e is DeskError { Code: "commandFailure" or "ETIMEDOUT" } ||
                        e is DeskError known && known.Details.Flag("commandFailure"));
                }
                finally { await RemoveCopy(scratch, target); }
                row["durationMs"] = Milliseconds() - started;
                await Publish();
                if (stopAfter) break;
            }
            return Obj(new { results = rows, passed = rows.All(r => r.Text("status") == "passed") });
        }
        finally { await RemoveCopy(FileIdentity.Get(Path.GetTempPath()).Actual, scratch); }
    }

    private static Task RemoveCopy(string dir, string target)
    {
        if (OperatingSystem.IsWindows() && Directory.Exists(target) && FileNames.Contains(dir, target) && FileIdentity.Get(target).At(target))
        {
            // Git makes immutable pack files read-only. Do not follow links or change an external inode.
            var options = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint };
            foreach (var file in Directory.EnumerateFiles(target, "*", options))
            {
                var attrs = File.GetAttributes(file);
                if (attrs.HasFlag(FileAttributes.ReadOnly) && FileIdentity.Get(file) is { Links: 1 } info && info.At(file))
                    File.SetAttributes(file, attrs & ~FileAttributes.ReadOnly);
            }
        }
        return BuildRunner.CleanCopy(dir, target);
    }
}
