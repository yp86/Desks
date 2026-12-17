using System.Text;
using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class BuildRunner
{
    private static async Task<List<string>> ChangedManaged(string target, JObject selection, CancellationToken ct)
    {
        var touched = new List<string>();
        foreach (var item in selection.Properties().Where(p => p.Value.Flag("stored")))
        {
            string file = Path.Combine(target, FileNames.RequireValid(item.Name));
            try
            {
                var info = FileIdentity.Get(file);
                if (!info.At(file) || !info.Regular || info.Links != 1 || info.Length > Archive.FileLimit ||
                    Archive.Digest(await File.ReadAllBytesAsync(file, ct)) != item.Value.Text("hash")) touched.Add(item.Name);
            }
            catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { touched.Add(item.Name); }
        }
        return touched;
    }

    private static JObject Failure(Exception error) => Obj(new { exitCode = (int?)null, stdout = "", stderr = error.Message });
    private static string[] Arguments(JArray args) => args.Count == 0 || args.Any(t => t.Type != JTokenType.String) ?
        throw new DeskError("명령과 인수를 확인해 주세요.") : args.Select(t => t.ToString()).ToArray();

    private async Task<JObject> Command(JArray args, JObject? criterion)
    {
        var argv = Arguments(args);
        var selection = stage == "review" ? InputFiles : source;
        Verification.Inputs(criterion, selection);
        string target = Path.Join(dir, "exec-" + Uid());
        bool reviewing = criterion != null && stage == "review";
        async Task<JObject> Result(string[] executed, JObject result, string step, string? startError = null, JObject? tests = null)
        {
            var verdict = Verification.Verdict(result, criterion, tests);
            string output = verdict.Output;
            var e = Obj(new { method = criterion != null ? "command" : "explore", provider = a["provider"], attempt = a["id"],
                version = s["version"], input = s["input"], argv = executed, stage = step, exitCode = result["exitCode"],
                output = Verification.ShortOutput(output), truncated = Encoding.UTF8.GetByteCount(output) > 16384,
                changedManaged = step == "setup" ? [] : await ChangedManaged(target, selection, ct),
                pass = step == "command" && verdict.Pass, proof = Uid(), role = stage == "review" ? "reviewer" : "writer" });
            if (criterion != null) e["criterion"] = criterion["id"];
            if (verdict.Tests != null) e["tests"] = verdict.Tests;
            var error = !string.IsNullOrEmpty(startError) ? Verification.Mask(startError).Tail(4096) :
                Verification.EnvironmentError(executed, output, !Equal(result["exitCode"], 0), reviewing && Equal(result["exitCode"], 1));
            if (error != null) e["environmentError"] = error;
            e["recordId"] = Save("verification", e);
            evidence.Add(e);
            return e;
        }

        Exception? failure = null;
        try
        {
            try { await Materialize(dir, selection, target, ct: ct); }
            catch (Exception e) when (reviewing && !ct.IsCancellationRequested && (e is UnauthorizedAccessException ||
                e is IOException && ((e.HResult & 65535) is 4 or 5 or 39 or 112 || e.Message == "작업본을 만들 공간이 부족해요.")))
            { return await Result(argv, Failure(e), "setup", e.Message); }

            try { await Verify(target); }
            catch (Exception e)
            {
                commandBoundaryError = e;
                if (reviewing && !ct.IsCancellationRequested) await Result(argv, Failure(e), "boundary");
                throw;
            }
            var temp = Path.Join(target, ".desks-tmp-" + Uid());
            try { Directory.CreateDirectory(temp); }
            catch (Exception e) when (reviewing && !ct.IsCancellationRequested && e is IOException or UnauthorizedAccessException)
            { return await Result(argv, Failure(e), "setup", e.Message); }

            async Task<JObject> Run(string[] executed)
            {
                try { return await environment.RunCommand(target, executed, ct, run.Text("processGroup"), temp); }
                catch (Exception e) when (reviewing && !ct.IsCancellationRequested && e is not DeskError { Code: "holdsLease" })
                {
                    var failure = Failure(e);
                    if (e is FileNotFoundException or UnauthorizedAccessException or DeskError { Code: "startFailure" or "ENOENT" or "EACCES" or "EPERM" })
                        failure["startError"] = e.Message;
                    return failure;
                }
                catch (DeskError e) when (e.Code == "holdsLease") { commandBoundaryError = e; throw; }
            }
            foreach (var preparation in unit.ArrayOf("prepare").OfType<JArray>())
            {
                var command = Arguments(preparation);
                var p = await Run(command);
                Save("preparation", new { attempt = a["id"], argv = command, exitCode = p["exitCode"],
                    output = Verification.Mask(p.Str("stdout") + "\n" + p.Str("stderr")).Tail(16384) });
                if (!Equal(p["exitCode"], 0))
                {
                    if (reviewing) return await Result(command, p, "preparation", p.Text("startError"));
                    throw new DeskError("검증 준비 명령이 실패했어요.");
                }
            }
            if (unit.ArrayOf("prepare").Count > 0 && (await ChangedManaged(target, selection, ct)).Count != 0)
                throw new DeskError("준비 명령이 고정 소스를 바꿨어요.");
            var (result, tests) = criterion == null ? (await Run(argv), null) : await TestCounts.Run(argv, target, temp, Run);
            return await Result(argv, result, "command", result.Text("startError"), tests);
        }
        catch (Exception e) { failure = e; throw; }
        finally
        {
            try { await CleanCopy(dir, target); }
            catch (Exception cleanup) when (failure != null && cleanup is IOException or UnauthorizedAccessException)
            {
                failure.Data["cleanup"] = cleanup.Message;
            }
        }
    }

    public static async Task<JObject> Recheck(Store store, string runId, int unit, string criterion, string dir,
        VerifyBoundary verify, RunCommand command, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var data = store.RecheckTarget(runId, unit, criterion);
        var approved = data.Child("approved")!;
        var definition = data.Child("definition")!;
        string root = FileIdentity.Get(store.RunFolder(runId)).Actual;
        dir = Path.Join(FileIdentity.Get(Path.GetDirectoryName(dir)!).Actual, Path.GetFileName(dir));
        if (FileNames.Contains(root, dir) || FileNames.Contains(dir, root) || !FileIdentity.Get(dir).At(dir))
            throw new DeskError("공책 보관 폴더의 경로를 확인해 주세요.");
        var files = store.BuildRecord(runId, approved.Str("input")).Child("body").Child("files")!;
        Verification.Inputs(definition, files);
        string target = Path.Join(dir, "exec-" + Uid());
        try
        {
            await Materialize(dir, files, target, ct: ct);
            await verify(target, root, files, ct, [Path.Join(dir, "fingerprint.key")], null);
            string temp = Path.Join(target, ".desks-tmp-" + Uid());
            Directory.CreateDirectory(temp);
            Task<JObject> Run(string[] argv) => command(target, argv, ct, null, temp);
            foreach (var prep in data.ArrayOf("prepare").OfType<JArray>())
                if (!Equal((await Run(Arguments(prep)))["exitCode"], 0)) throw new DeskError("검증 준비 명령이 실패했어요.");
            if (data.ArrayOf("prepare").Count > 0 && (await ChangedManaged(target, files, ct)).Count != 0)
                throw new DeskError("준비 명령이 고정 소스를 바꿨어요.");
            var (result, tests) = await TestCounts.Run(Arguments(definition.ArrayOf("argv")), target, temp, Run);
            var verdict = Verification.Verdict(result, definition, tests);
            var body = Obj(new { criterion, method = "command", version = approved["version"], input = approved["input"], argv = definition["argv"],
                exitCode = result["exitCode"], output = Verification.ShortOutput(verdict.Output), pass = verdict.Pass });
            if (verdict.Tests != null) body["tests"] = verdict.Tests;
            return store.RecordRecheck(runId, unit, criterion, body);
        }
        finally { await CleanCopy(dir, target); }
    }
}
