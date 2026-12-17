using System.ComponentModel;
using System.Text.RegularExpressions;

namespace Desks;

internal delegate Task<string[]> FindCommand(string provider, string language, CancellationToken ct);

internal sealed class Inventory(string language, FindCommand find)
{
    private string T(string source, object? args = null) => Messages.Format(language, source, args);
    private string Timeout => T("1분 안에 CLI 응답을 받지 못했어요. 같은 환경에서 다시 확인해 주세요.");

    private static string Join(params string?[] lines) => string.Join(" ", lines.Where(l => !string.IsNullOrEmpty(l)));
    private static string Detail(string? text)
    {
        var lines = CliOutput.Plain(text ?? "").Trim().Split('\n');
        return (lines.FirstOrDefault(line => Regex.IsMatch(line, "error|failed|denied|오류", RegexOptions.IgnoreCase)) ?? lines[0]).Trim().Clip(300);
    }

    private static JObject Result(IEnumerable<string?> names, string reason = "")
    {
        var result = Obj(new { names, complete = reason == "" });
        if (reason != "") result["reason"] = reason;
        return result;
    }

    private DeskError Failure(Exception e) => e switch
    {
        OperationCanceledException or TimeoutException => new(Timeout),
        Win32Exception { NativeErrorCode: 2 or 3 } => new(T("CLI 실행 파일 또는 선택한 폴더를 찾을 수 없어요. 설치 경로와 폴더를 확인해 주세요.")),
        Win32Exception { NativeErrorCode: 5 or 13 } => new(T("CLI 실행 권한을 확인해 주세요 ({code}).", new { code = "EACCES" })),
        IOException { Message: "프로세스 출력 한도를 넘었어요." } => new(T("CLI 출력이 8 MiB를 초과했어요.")),
        _ => new(e.Message)
    };

    private JObject Codex(JObject result, string folder, bool enabledOnly)
    {
        var row = result.At("data", 0);
        if (result.ArrayOf("data").Count != 1 || !row.Flag("cwd") || !FileNames.Comparer.Equals(
            Path.TrimEndingDirectorySeparator(Path.GetFullPath(row.Str("cwd"))), Path.TrimEndingDirectorySeparator(Path.GetFullPath(folder))))
            throw new DeskError(T("skills/list 응답에 선택한 폴더의 결과가 없어요."));
        if (row["skills"] is not JArray skills) throw new DeskError(T("skills/list 응답에 skills 목록이 없어요."));
        string reason = "";
        if (row["errors"] is not JArray errors) reason = T("skills/list 응답에 errors 목록이 없어요.");
        else if (errors.Count != 0) reason = Join(T("스킬을 읽는 중 오류 {count}건이 발생했어요.", new { count = errors.Count }),
            Detail(errors[0].Text("path")), Detail(errors[0].Text("message")));
        return Result(skills.Where(skill => !enabledOnly || !Equal((skill as JObject)?["enabled"], false)).Select(s => s.Text("name")), reason);
    }

    private JObject Claude(JObject? data)
    {
        var skills = data.Child("skills");
        if (skills?["skillFrontmatter"] is not JArray list) throw new DeskError(T("get_context_usage 응답에 스킬 목록(skillFrontmatter)이 없어요."));
        string reason = "";
        if (skills["totalSkills"]?.Type != JTokenType.Integer) reason = T("CLI 응답에 전체 스킬 수(totalSkills)가 없어요.");
        else if (skills.Int("totalSkills") != list.Count) reason = T("CLI가 보고한 전체 스킬은 {total}개인데 목록에는 {count}개가 있어요.",
            new { total = skills["totalSkills"], count = list.Count });
        return Result(list.Select(s => s.Text("name")), reason);
    }

    // Metadata handshakes only. Never submit a prompt or load project hooks.
    private async Task<JObject> Skills(string provider, string[] command, string folder, bool enabledOnly, CancellationToken ct)
    {
        bool codex = provider == "codex";
        string[] args = codex ? ["app-server", "--listen", "stdio://", "-c", "features.hooks=false"] :
            ["-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json", "--no-session-persistence",
             "--strict-mcp-config", "--mcp-config", """{"mcpServers":{}}""", "--settings", """{"disableAllHooks":true}"""];
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(60_000);
        var signal = timeout.Token;
        var info = ProcessOutput.Start(command[0], command.Skip(1).Concat(args), folder);
        await using var child = new OwnedProcess(info, null);
        using var abort = signal.Register(child.Stop);
        string stage = "initialize";
        Task Control() => child.Send(new { type = "control_request", request_id = stage, request = new { subtype = stage } }, signal);
        async Task<string> Errors()
        {
            char[] buffer = new char[2048];
            string tail = "";
            for (int n; (n = await child.Child.StandardError.ReadAsync(buffer.AsMemory(), signal)) > 0;)
                tail = (tail + new string(buffer, 0, n)).Tail(2000);
            return tail;
        }
        var errors = Errors();
        try
        {
            if (codex) await child.Send(new { id = 1, method = stage, @params = new
            {
                clientInfo = new { name = "desks", version = "1.0" }, capabilities = new { experimentalApi = true }
            } }, signal);
            else await Control();
            while (await child.Child.StandardOutput.ReadLineAsync(signal) is { } line)
            {
                if (TryParse(line) is not JObject msg)
                    throw new DeskError(T("{stage} 응답을 해석할 수 없어요. CLI 버전과 응답 형식을 확인해 주세요.", new { stage }));
                if (codex)
                {
                    if (msg.Child("error") is { } error)
                        throw new DeskError(Join(T("{stage} 요청을 CLI가 거부했어요.", new { stage }), Detail(error.Text("message"))));
                    if (msg.Child("result") is not { } result) continue;
                    if (msg.Int("id") == 2) return Codex(result, folder, enabledOnly);
                    if (msg.Int("id") != 1) continue;
                    stage = "skills/list";
                    await child.Send(new { method = "initialized" }, signal);
                    await child.Send(new { id = 2, method = stage, @params = new { cwds = new[] { folder }, forceReload = true } }, signal);
                }
                else if (msg.Text("type") == "control_response")
                {
                    var response = msg.Child("response");
                    if (response.Text("subtype") != "success")
                        throw new DeskError(Join(T("{stage} 요청을 CLI가 거부했어요.", new { stage }), Detail(response.Text("error"))));
                    if (response.Text("request_id") == "get_context_usage") return Claude(response.Child("response"));
                    if (response.Text("request_id") == "initialize") { stage = "get_context_usage"; await Control(); }
                }
            }
            await child.Child.WaitForExitAsync(signal);
            throw new DeskError(Join(T("{stage} 응답 전에 CLI가 종료됐어요.", new { stage }), $"({child.Child.ExitCode})", Detail(await errors)));
        }
        finally
        {
            child.Stop();
            try { await errors; } catch (Exception e) when (e is IOException or OperationCanceledException) { }
        }
    }

    private async Task<JObject> Plugins(string provider, string[] command, string folder, CancellationToken ct)
    {
        bool codex = provider == "codex";
        string[] args = codex ? ["--disable", "remote_plugin", "plugin", "list", "--json"] : ["plugin", "list", "--json"];
        var result = await ProcessOutput.Run(ProcessOutput.Start(command[0], command.Skip(1).Concat(args), folder), 60_000, 8 * 1024 * 1024, ct);
        if (result.ExitCode != 0)
            throw new DeskError(Join(T("{command} 실행에 실패했어요.", new { command = string.Join(' ', args.Prepend(provider)) }),
                $"({result.ExitCode})", Detail(result.Stderr)));
        var data = TryParse(result.Stdout) ?? throw new DeskError(T("plugin list --json 출력이 올바른 JSON 형식이 아니에요."));
        if ((codex ? (data as JObject)?["installed"] : data) is not JArray rows)
            throw new DeskError(T("plugin list --json 응답에 설치 항목 배열이 없어요."));
        var problems = new HashSet<string>();
        var names = new List<string>();
        foreach (var row in rows)
        {
            string id = row.Str(codex ? "pluginId" : "id");
            if (string.IsNullOrWhiteSpace(id)) { problems.Add(T("식별자가 없는 항목이 있어요.")); continue; }
            if (!codex && row.Text("scope") is "local" or "project")
            {
                if (row.Text("projectPath") is not { } path || !Path.IsPathFullyQualified(path))
                {
                    problems.Add(T("{id}의 프로젝트 경로를 확인할 수 없어요.", new { id }));
                    continue;
                }
                if (Path.GetRelativePath(path, folder) != ".") continue;
            }
            else if (!codex && row.Text("scope") is not ("user" or "synced"))
            {
                problems.Add(T("{id}의 설치 범위를 확인할 수 없어요 ({scope}).", new { id, scope = row.Str("scope", T("scope 누락")) }));
                continue;
            }
            names.Add(id);
        }
        return Result(names, string.Join(' ', problems.Take(3)));
    }

    public async Task<JObject> Suggestions(string provider, string folder, CancellationToken ct)
    {
        try
        {
            var result = await Skills(provider, await find(provider, language, ct), folder, true, ct);
            result["names"] = new JArray(result.Strings("names").Where(s => !string.IsNullOrWhiteSpace(s)).Distinct().Order());
            return result;
        }
        catch (Exception e) when (!ct.IsCancellationRequested) { throw Failure(e); }
    }

    public async Task<JObject> Read(string folder, CancellationToken ct)
    {
        var pairs = await Task.WhenAll(Providers.Select(async provider =>
        {
            string[] command;
            try { command = await find(provider, language, ct); }
            catch (Exception e) when (!ct.IsCancellationRequested)
            {
                var group = Result([], e.Message);
                return new JProperty(provider, Obj(new { skill = group, plugin = group }));
            }
            async Task<JObject> Group(bool skill)
            {
                try
                {
                    var result = skill ? await Skills(provider, command, folder, false, ct) : await Plugins(provider, command, folder, ct);
                    string[] valid = result.Strings("names").Where(s => !string.IsNullOrWhiteSpace(s)).ToArray();
                    return valid.Length == result.ArrayOf("names").Count ? result : Result(valid, Join(result.Text("reason"), T("이름이 없는 항목이 있어요.")));
                }
                catch (Exception e) when (!ct.IsCancellationRequested) { return Result([], Failure(e).Message); }
            }
            var groups = await Task.WhenAll(Group(true), Group(false));
            return new JProperty(provider, Obj(new { skill = groups[0], plugin = groups[1] }));
        }));
        return new JObject(pairs);
    }
}
