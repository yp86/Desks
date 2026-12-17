using System.Diagnostics;
using System.Text.RegularExpressions;

namespace Desks;

internal static class Arguments
{
    public const string LocalMcp = "desks-local";
    public const string DisableLocal = "mcp_servers." + LocalMcp + "={command=\"node\",enabled=false}";
    public static JObject Disabled => Obj(new { command = "node", enabled = false });
    public static bool Subagents(JObject run) => !run.Flag("build") && !run.Flag("consensusReview") && !run.Flag("requestIntake") &&
        run.Text("purpose") is not ("auto" or "buildSummary");

    public static string[] Features(JObject run)
    {
        string enabled = Subagents(run) ? "true" : "false";
        return ["-c", "features.multi_agent=" + enabled, "-c", "features.multi_agent_v2=" + enabled,
            "-c", "features.hooks=false", "-c", "features.apps=false", "-c", "features.computer_use=false", "-c", "features.browser_use=false"];
    }

    public static string Mcp(JObject run) => run.Child("buildTools") is { } tools ?
        "mcp_servers={desks={url=" + Json(tools["url"]) + ",default_tools_approval_mode=\"approve\"}}" : "mcp_servers={}";

    public static ProcessStartInfo Process(string[] command, IEnumerable<string> args, JObject run)
    {
        var info = ProcessOutput.Start(command[0], [.. command.Skip(1), .. args], run.Text("folder"));
        if (run.Text("provider") == "claude") info.Environment["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"] = "1";
        else if (OperatingSystem.IsWindows() && !command.Any(c => Regex.IsMatch(c, @"[\\/]WindowsApps[\\/]", RegexOptions.IgnoreCase)))
            info.Environment.Remove("CODEX_WINDOWS_REGISTERED_CORE");
        return info;
    }

    public static List<string> ForRun(JObject run, string temp)
    {
        foreach (string key in new[] { "model", "effort" })
            if (run.Flag(key) && !Discovery.ValidName(run.Str(key))) throw new DeskError("모델 또는 추론 강도 형식을 확인해 주세요.");
        if (run.Flag("sessionId") && !Guid.TryParseExact(run.Text("sessionId"), "D", out _))
            throw new DeskError("저장된 CLI 세션 ID가 올바르지 않습니다.");
        bool isolated = run.Flag("consensusReview") || run.Flag("requestIntake");
        bool review = Answers.ReadOnlyReview(run);
        return run.Text("provider") switch
        {
            "claude" => Claude(run, isolated, review),
            "codex" => Codex(run, temp, isolated, review),
            _ => throw new DeskError("아직 실행 연결이 없는 AI입니다.")
        };
    }

    private static List<string> Claude(JObject run, bool isolated, bool review)
    {
        bool routing = run.Text("purpose") == "auto", build = run.Flag("build");
        var allowed = run.Strings("buildToolNames").Where(_ => run.Flag("buildTools")).Select(name => "mcp__desks__" + name).ToList();
        if (!routing && !isolated) allowed.Add("Skill");
        if (review) allowed.AddRange(["Read", "Glob", "Grep", "WebSearch", "WebFetch", "Agent"]);
        var settings = new JObject();
        if (routing || isolated || build) settings.Assign(new { disableAllHooks = true, disableSkillShellExecution = true });
        if (run.Flag("fast")) settings["fastMode"] = true;
        if (review)
        {
            string name = OperatingSystem.IsWindows() ? "Desks.Server.exe" : "Desks.Server";
            string command = Json(Path.Join(AppContext.BaseDirectory, name).Replace('\\', '/')) + " --review-guard";
            settings["hooks"] = Obj(new
            {
                PreToolUse = new[] { new { matcher = "Bash", hooks = new[] { new { type = "command", command } } } }
            });
        }
        var tools = new List<string> { "Read", "Glob", "Grep" };
        if (run.Text("purpose") == "implement" && !build) tools.AddRange(["Edit", "Write"]);
        if (!build) tools.Add("Bash");
        tools.Add("Skill");
        if (!build) tools.AddRange(["WebSearch", "WebFetch", "Agent"]);
        var mcpServers = new JObject();
        if (run.Flag("buildTools")) mcpServers["desks"] = run["buildTools"];
        var args = new List<string> { "-p", "--verbose", "--output-format", "stream-json", "--include-partial-messages",
            "--json-schema", Json(Answers.Schema(run)), "--strict-mcp-config", "--mcp-config", Json(new { mcpServers }) };
        if (allowed.Count != 0) args.AddRange(["--allowedTools", .. allowed]);
        if (!run.Flag("buildTools")) args.AddRange(["--disallowedTools", "mcp__*"]);
        args.AddRange(["--settings", Json(settings)]);
        if (routing || isolated) args.Add("--disable-slash-commands");
        else args.AddRange(["--append-system-prompt", "사용자가 지시에서 $스킬이름으로 설치된 스킬을 요청하면 Skill 도구에 해당 이름을 전달해 사용한다. 이름을 말하지 않아도 작업과 설명이 맞는 설치된 스킬이 있으면 답하기 전에 먼저 Skill 도구로 호출해 따른다."]);
        args.AddRange(["--tools", routing || isolated ? "" : string.Join(',', tools), "--permission-mode", review ? "default" : "auto"]);
        if (routing || isolated) args.Add("--no-session-persistence");
        if (isolated) args.AddRange(["--setting-sources", ""]);
        if (run.Text("reviewDir") is { } reviewDir) args.AddRange(["--add-dir", reviewDir]);
        if (run.Text("sourceDir") is { } sourceDir) args.AddRange(["--add-dir", sourceDir]);
        if (run.Flag("model")) args.AddRange(["--model", run.Str("model")]);
        if (run.Flag("effort")) args.AddRange(["--effort", run.Str("effort")]);
        if (run.Flag("sessionId")) args.AddRange(["--resume", run.Str("sessionId")]);
        return args;
    }

    private static List<string> Codex(JObject run, string temp, bool isolated, bool review)
    {
        string purpose = run.Str("purpose");
        var args = new List<string> { "exec", "--json", "--skip-git-repo-check", "--output-schema", Path.Join(temp, "response.json"),
            "--output-last-message", Path.Join(temp, "answer.txt") };
        if (purpose == "buildSummary" || run.Flag("mergeCheckSchema") || isolated || review) args.AddRange(["--sandbox", "read-only"]);
        else args.Add("--approve-for-me");
        args.AddRange(["-c", Mcp(run), "-c", DisableLocal]);
        if (isolated || review) args.AddRange(["-c", "approval_policy=\"never\""]);
        if (purpose is "auto" or "buildSummary" || isolated)
            args.AddRange(["--ignore-user-config", "-c", "web_search=\"disabled\"", "--ephemeral", "-c", "features.shell_tool=false"]);
        args.AddRange(["-C", run.Str("folder")]);
        if (purpose != "implement" && OperatingSystem.IsWindows()) args.AddRange(["-c", "windows.sandbox=\"elevated\""]);
        args.AddRange(Features(run));
        if (run.Flag("model")) args.AddRange(["--model", run.Str("model")]);
        if (run.Flag("fast")) args.AddRange(["-c", "service_tier=\"priority\""]);
        if (run.Flag("effort")) args.AddRange(["-c", "model_reasoning_effort=" + Json(run["effort"])]);
        if (run.Flag("sessionId")) args.AddRange(["resume", run.Str("sessionId")]);
        args.Add("-");
        return args;
    }
}
