using System.Text.RegularExpressions;

namespace Desks;

// Activity, progress and confirmed skill use have different persistence rules.
internal sealed class ProviderActivity(Turn turn)
{
    private readonly Dictionary<string, string?> agents = [];
    private readonly Dictionary<string, JObject?> skills = [];
    private readonly HashSet<string> read = [];
    private readonly HashSet<string> confirmed = [];
    private readonly HashSet<string> tools = [];
    private readonly Dictionary<string, string> pending = [];
    public string Local(string value, object? args = null) => Messages.Format(turn.Run.Str("language", "ko"), value, args);

    public void Say(string text, string? type = null)
    {
        var entry = Obj(new { text });
        if (type != null) entry["type"] = type;
        turn.OnActivity?.Invoke(entry);
    }
    private void Agent(string label, string name) => Say(Local(label) + " · " + name);
    private void Skill(string kind, string name) => turn.OnSkill?.Invoke(Obj(new { kind, name }));
    public static bool IsProgress(string? text) => !string.IsNullOrWhiteSpace(text) &&
        !Regex.IsMatch(text, @"^\s*(?:\x60{3}(?:json)?\s*)?\{\s*""", RegexOptions.IgnoreCase);

    public void Remember(string text, string? id, bool progress = false)
    {
        if (!IsProgress(text)) return;
        var key = id + "\n" + text;
        if (confirmed.Contains(key)) return;
        if (!progress) { pending[key] = text; return; }
        pending.Remove(key);
        confirmed.Add(key);
        turn.OnProgress?.Invoke(text);
    }

    public bool Pending => pending.Count > 0;
    public void Clear() => pending.Clear();
    public void Confirm(string? tool)
    {
        if (!string.IsNullOrEmpty(tool) && !tools.Add(tool)) return;
        foreach (var (key, text) in pending)
        {
            confirmed.Add(key);
            turn.OnProgress?.Invoke(text);
        }
        Clear();
    }

    public string Web(JObject item)
    {
        static string Parts(params IEnumerable<string> values) =>
            string.Join(" · ", values.Select(v => v.Trim()).Where(v => v.Length > 0).Distinct());
        var action = item.Child("action");
        var (label, detail) = action.Text("type") switch
        {
            "openPage" or "open_page" => ("웹 페이지 열기", action.Str("url")),
            "findInPage" or "find_in_page" => ("페이지에서 찾기", Parts(action.Str("pattern"), action.Str("url"))),
            _ => ("웹 검색", Parts(action.Strings("queries").Prepend(action.Str("query"))))
        };
        if (detail.Length == 0) detail = item.Str("query");
        return Local(label) + (detail.Length > 0 ? " · " + detail : "");
    }

    public void Read(JObject item)
    {
        if (turn.OnSkill == null || item.Flag("id") && !read.Add(item.Str("id"))) return;
        foreach (var name in SkillReads.Names(item, turn.Run.Str("folder"))) Skill("read", name);
    }

    public bool CodexAgent(JObject item, bool done)
    {
        if (item.Text("id") is not { Length: > 0 } id) return false;
        string type = item.Str("type");
        bool v2 = type == "subAgentActivity" && item.Text("kind") == "started" && item.Flag("agentThreadId");
        if (!v2 && !(type == "collabAgentToolCall" && item.Text("tool") == "spawnAgent") &&
            !(type == "collab_tool_call" && item.Text("tool") == "spawn_agent")) return false;
        if (!agents.TryGetValue(id, out var name))
        {
            name = Regex.Replace(CliOutput.Sanitize(item.Str(v2 ? "agentPath" : "prompt")), @"\s+", " ").Clip(80);
            agents[id] = name = name == "" ? "Codex" : name;
            Skill("subagent", name);
            if (!v2 && !done) Agent("하위 에이전트 호출 시도", name);
        }
        if ((v2 || done) && name != null)
        {
            var children = item["receiverThreadIds"] as JArray ?? item["receiver_thread_ids"] as JArray;
            string? label = v2 || item.Text("status") == "completed" && children is { Count: > 0 }
                ? "하위 에이전트 시작" : item.Text("status") switch
                {
                    "failed" => "하위 에이전트 호출 실패",
                    "interrupted" => "하위 에이전트 호출 중단",
                    _ => null
                };
            if (label != null) { Agent(label, name); agents[id] = null; }
        }
        return true;
    }

    private static string ClaudeName(JObject? input)
    {
        var name = CliOutput.Sanitize(input.Flag("description") ? input.Str("description") : input.Str("subagent_type")).Clip(200);
        return name == "" ? "Claude" : name;
    }

    public void ClaudeTool(JObject block, bool child = false)
    {
        var input = block.Child("input");
        string tool = block.Str("name"), id = block.Str("id");
        string text = tool switch
        {
            "WebSearch" => Web(input ?? new()),
            "WebFetch" => Web(Obj(new { action = new { type = "openPage", url = input.Text("url") } })),
            "Agent" => Local("하위 에이전트 호출 시도") + " · " + ClaudeName(input),
            _ => Local("도구 사용") + " · " + tool + " " + new[] { "file_path", "command", "pattern", "skill" }
                .Select(k => input.Text(k)).FirstOrDefault(s => !string.IsNullOrEmpty(s))
        };
        if (child) text = Local("하위 에이전트") + " · " + text;
        else
        {
            if (turn.Run.Flag("build") && tool.StartsWith("mcp__desks__", StringComparison.Ordinal)) turn.ObservedTools.Add(tool[12..]);
            if (id != "" && !skills.ContainsKey(id))
            {
                if (tool == "Skill" && SkillReads.Name(input.Text("skill")) is { Length: > 0 } call)
                    skills[id] = Obj(new { kind = "call", name = call });
                if (tool == "Read" && SkillReads.FromPath(input.Text("file_path")) is { Length: > 0 } name)
                    skills[id] = Obj(new { kind = "read", name });
                if (tool is "Bash" or "PowerShell" && input.Text("command") is { } command && command.Contains("SKILL.md", StringComparison.OrdinalIgnoreCase))
                    skills[id] = Obj(new { command });
                if (tool == "Agent" && agents.TryAdd(id, ClaudeName(input))) Skill("subagent", agents[id]!);
            }
            if (tool != "StructuredOutput") Confirm(id);
        }
        Say(NotebookPrompt.Shorten(text, 500));
    }

    public void ClaudeResult(JObject block)
    {
        string id = block.Str("tool_use_id");
        if (skills.TryGetValue(id, out var skill) && skill != null)
        {
            skills[id] = null;
            if (skill.Text("command") is { } command)
            {
                string aggregatedOutput = block.Text("content") ?? string.Join('\n', block.Rows("content").Select(p => p.Str("text")));
                Read(Obj(new { command, aggregatedOutput, exitCode = block.Flag("is_error") ? 1 : 0 }));
            }
            else if (!block.Flag("is_error")) turn.OnSkill?.Invoke(skill);
        }
        if (agents.TryGetValue(id, out var name) && name != null)
        {
            agents[id] = null;
            Agent(block.Flag("is_error") ? "하위 에이전트 호출 실패" : "하위 에이전트 결과 수신", name);
        }
    }

    public void Finish()
    {
        foreach (var name in agents.Values.OfType<string>()) Agent("하위 에이전트 결과 미확인", name);
        agents.Clear();
    }
}
