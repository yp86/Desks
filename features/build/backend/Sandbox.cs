using System.ComponentModel;
using System.Text.RegularExpressions;

namespace Desks;

internal static class Sandbox
{
    public static async Task Verify(string folder, string root, JObject files, CancellationToken ct, string[] storage, string? group)
    {
        if (!OperatingSystem.IsWindows()) throw new DeskError("원본 보호를 확인할 Windows 실행기가 필요해요.");
        var git = (await Git.Run(root, ["rev-parse", "--absolute-git-dir"], ct: ct)).Trim();
        var common = (await Git.Run(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], ct: ct)).Trim();
        await Check(folder, new[] { root, git, common }.Union(storage).ToArray(), ct, group);
    }

    public static async Task Check(string folder, string[] paths, CancellationToken ct, string? group)
    {
        if (paths.Length == 0) throw new DeskError("원본 쓰기 제한을 확인할 파일이 없어요.");
        folder = FileIdentity.Get(folder).Actual;
        // Never create the probe underneath a protected directory, even via a junction.
        foreach (var path in paths)
            if (Directory.Exists(path) && FileNames.Contains(FileIdentity.Get(path).Actual, folder))
                throw new DeskError("작업본 쓰기 및 원본 쓰기 제한을 확인하지 못했어요. Writable: " + folder);
        string scratch = Path.Join(folder, ".desks-boundary-" + Uid());
        Directory.CreateDirectory(scratch);
        try
        {
            string executable = Path.Join(scratch, "check.exe");
            string manifest = Path.Join(scratch, "paths.txt");
            var compiler = Path.Combine(Installed.Windows, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
            var compile = ProcessOutput.Start(compiler, ["/nologo", "/target:exe", "/out:" + executable, Path.Join(Program.FindRoot(), "build-boundary.cs")]);
            var result = await ProcessOutput.Run(compile, 30000, ct: ct);
            if (result.ExitCode != 0) throw new DeskError(result.Stderr + result.Stdout);
            await File.WriteAllTextAsync(manifest, string.Join('\n', paths), ct);
            var check = await Run(folder, [executable, manifest, folder], ct, group, null);
            if (!Equal(check["exitCode"], 0) || check.Str("stdout").Trim() != "desks-boundary-ok")
                throw new DeskError("작업본 쓰기 및 원본 쓰기 제한을 확인하지 못했어요. " + check.Str("stderr").Tail(500));
        }
        finally { await BuildRunner.CleanCopy(folder, scratch); }
    }

    public static Task<JObject> Run(string folder, string[] argv, CancellationToken ct, string? group, string? temp) =>
        Execute(folder, argv, ct, group, temp);

    // Only command/exec is allowed here. There is no fallback to an unsandboxed shell.
    public static async Task<JObject> Execute(string folder, string[] argv, CancellationToken ct, string? group,
        string? temp, string[]? command = null, int timeout = 60000, Action<int>? spawned = null)
    {
        folder = FileIdentity.Get(folder).Actual;
        try { command ??= await Installed.Find("codex", ct: ct); }
        catch (DeskError e) { throw new DeskError(e.Message, "startFailure"); }
        ct.ThrowIfCancellationRequested();
        var info = ProcessOutput.Start(command[0], [.. command[1..], "app-server", "--listen", "stdio://",
            "-c", "windows.sandbox=\"elevated\"", "-c", "mcp_servers={}", "-c", Arguments.DisableLocal], folder);
        if (temp != null)
        {
            var tmp = FileIdentity.Get(temp).Actual;
            if (!FileNames.Contains(folder, tmp) || FileNames.Comparer.Equals(folder, tmp))
                throw new DeskError("검증 임시 폴더가 실행 사본 밖에 있어요.");
            info.Environment["TEMP"] = info.Environment["TMP"] = info.Environment["TMPDIR"] = tmp;
            info.Environment.Remove("NODE_TEST_CONTEXT");
        }
        if (!command.Any(arg => Regex.IsMatch(arg, @"[\\/]WindowsApps[\\/]", RegexOptions.IgnoreCase)))
            info.Environment.Remove("CODEX_WINDOWS_REGISTERED_CORE");
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stop.CancelAfter(timeout + 15000);
        bool started = false;
        try
        {
            await using var process = new OwnedProcess(info, group);
            using var cancelled = stop.Token.Register(process.Stop);
            var child = process.Child;
            _ = child.StandardError.BaseStream.CopyToAsync(Stream.Null);
            spawned?.Invoke(child.Id);
            await process.Send(new { id = 1, method = "initialize", @params = new
            {
                clientInfo = new { name = "desks", version = "1" }, capabilities = new { experimentalApi = true }
            } }, stop.Token);
            while (await child.StandardOutput.ReadLineAsync(stop.Token) is { } line)
            {
                var message = ParseObject(line);
                if (message.Child("error") is { } error)
                {
                    string detail = error.Str("message");
                    bool Has(string pattern) => Regex.IsMatch(detail, pattern, RegexOptions.IgnoreCase);
                    bool setup = Has(@"sandbox.*(?:setup|initialize|unavailable)");
                    bool launch = message.Int("id") == 1 || setup || Has(@"(?:os error|win32 error) [235]\b|CreateProcess.*(?:failed|denied)|executable.*not found");
                    bool failed = message.Int("id") == 2 && !setup && Has(@"timed? ?out|timeout|not (?:found|recognized)|no such file|cannot find|os error [23]\b|시간.*초과|찾을 수 없");
                    throw new DeskError(detail, launch ? "startFailure" : failed ? "commandFailure" : null, details: Obj(new { commandFailure = failed }));
                }
                if (message.Int("id") == 1 && !started)
                {
                    await process.Send(new { method = "initialized" }, stop.Token);
                    started = true;
                    await process.Send(new { id = 2, method = "command/exec", @params = new
                    {
                        command = argv, cwd = folder, timeoutMs = timeout, sandboxPolicy = new
                        {
                            type = "workspaceWrite", writableRoots = new[] { folder }, excludeTmpdirEnvVar = true,
                            excludeSlashTmp = true, networkAccess = false
                        }
                    } }, stop.Token);
                }
                else if (message.Int("id") == 2 && started && message.Child("result") is { } result) return result;
            }
            stop.Token.ThrowIfCancellationRequested();
            throw new DeskError("격리 실행기가 응답 전에 종료됐어요.", !started ? "startFailure" : null);
        }
        catch (Win32Exception e) { throw new DeskError(e.Message, "startFailure"); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        { throw new DeskError("격리 실행 시간이 초과됐어요.", started ? "commandFailure" : null); }
    }
}
