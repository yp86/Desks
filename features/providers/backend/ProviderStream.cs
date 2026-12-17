using System.Text.RegularExpressions;

namespace Desks;

// Both non-interactive Codex and Claude report newline-delimited events.
internal sealed class ProviderStream(Turn turn, InvocationUsage usage)
{
    private readonly JObject run = turn.Run;
    private readonly bool claude = turn.Run.Text("provider") == "claude";
    private readonly ProviderActivity activity = new(turn);
    private readonly ProviderImages images = new();
    private string? session = turn.Run.Text("sessionId");
    private string partial = "", error = "";
    private JObject? answer;
    private bool began, failed, accepted;
    public ProviderLog Log { get; } = new(turn);

    public void Coverage() => activity.Say(activity.Local("Codex 대체 실행에서는 일부 하위 에이전트 호출이 기록되지 않을 수 있어요."), "subagent-coverage");

    public async Task Event(JObject row, ClaudeInput input)
    {
        var item = row.Child("item");
        var type = row.Str("type");
        bool done = type == "item.completed";
        if (claude) Log.Claude(row);
        else if (done || type == "item.started") Log.Codex(type, item, done);
        if (row.Flag("parent_tool_use_id"))
        {
            if (type == "assistant")
                foreach (var block in row.Child("message").Rows("content"))
                    if (block.Text("type") == "tool_use" && block.Text("name") != "SubagentHandback") activity.ClaudeTool(block, true);
            return;
        }

        if (!accepted && !row.Flag("isReplay") && (claude ?
            type == "assistant" && !row.Flag("error") || type == "result" && !row.Flag("is_error") && row.Text("subtype") == "success" :
            type == "turn.completed" || item.Flag("type") && item.Text("type") != "error"))
        {
            accepted = true;
            turn.OnPromptAccepted?.Invoke();
        }
        if (await input.Replay(row)) { answer = null; partial = ""; }
        await input.Context(row);
        if (claude && type == "system" && row.Text("subtype") == "init") usage.Model(row.Text("model"));
        if (!claude && type == "turn.completed") usage.Exec(row.Child("usage"));
        var id = row.Text("thread_id") ?? row.Text("session_id");
        if (id != null && id != session && Guid.TryParseExact(id, "D", out _))
        {
            session = id;
            turn.OnSession?.Invoke(id);
        }
        if (type is "turn.started" or "assistant" or "item.started") began = true;
        if (type == "turn.failed" || row.Flag("is_error")) failed = true;
        if (type == "error" || item.Text("type") == "error" || row.Flag("error") || row.Flag("is_error"))
        {
            var message = row.Child("error").Text("message") ?? item.Text("message") ?? row.Text("message") ?? row.Text("result");
            if (message != null)
            {
                error = TryParse(message).Child("error").Str("message", message);
                if (!row.Flag("isReplay") && !(claude && type == "result")) Log.Write(error);
            }
        }
        if (item != null) Item(item, done);
        if (type == "stream_event" && row.Child("event").Text("type") == "content_block_start")
        {
            var block = row.Child("event").Child("content_block");
            if (block.Text("type") == "text") activity.Say(activity.Local("응답 작성 중"));
            if (block.Text("type") == "tool_use" && block.Text("name") != "StructuredOutput" && activity.Pending) activity.Confirm(block.Text("id"));
        }
        foreach (var block in row.Child("message").Rows("content"))
        {
            if (type == "assistant" && block.Text("type") == "tool_use") activity.ClaudeTool(block);
            if (type == "assistant" && block.Text("type") == "text")
            {
                if (block.Flag("text")) partial = block.Str("text");
                activity.Remember(block.Str("text"), row.Child("message").Text("id"));
            }
            if (type == "user" && block.Text("type") == "tool_result") activity.ClaudeResult(block);
        }
        if (type == "result")
        {
            if (claude) usage.Claude(row);
            answer = row.Child("structured_output");
            if (row.Flag("result")) partial = row.Str("result");
            input.End(failed);
        }
    }

    private void Item(JObject item, bool done)
    {
        var kind = item.Str("type");
        if (kind is "reasoning" or "error") return;
        if (kind == "agent_message")
        {
            if (item.Flag("text")) partial = item.Str("text");
            if (!done) return;
            if (item.Text("phase") == "final_answer") activity.Clear();
            else if (!item.Flag("phase") || item.Text("phase") == "commentary")
                activity.Remember(item.Str("text"), item.Text("id"), item.Text("phase") == "commentary");
            return;
        }
        if (!claude && !run.Flag("build") && done) images.Add(item);
        if (kind is "command_execution" or "file_change" or "mcp_tool_call" or "web_search" or "collab_tool_call") activity.Confirm(item.Text("id"));
        if (done && kind == "command_execution") activity.Read(item);
        if (activity.CodexAgent(item, done)) return;
        if (kind == "web_search")
        {
            if (done) activity.Say(activity.Web(item));
            return;
        }
        var detail = kind == "file_change" ? string.Join(", ", item.Rows("changes").Select(c => c.Str("path"))) :
            item.Text("command") ?? item.Text("tool") ?? kind;
        activity.Say(NotebookPrompt.Shorten(activity.Local(done ? "완료" : "진행") + " · " + detail, 500));
    }

    private DeskError Diagnostic(int code)
    {
        const RegexOptions ignore = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        string diagnostic = Log.Diagnostic;
        var line = diagnostic.Split('\n').LastOrDefault(l => Regex.IsMatch(l, @"^(error|fatal|failed)| ERROR ", ignore));
        var message = new[] { error, line, diagnostic.Trim(), partial }.FirstOrDefault(s => !string.IsNullOrEmpty(s)) ??
            activity.Local("CLI 종료 코드 {code}", new { code });
        if (Regex.IsMatch(message, "not supported|model_not_found|model not found", ignore) && Regex.IsMatch(message, "model", ignore))
        {
            string hint = run.Text("purpose") != "buildSummary" ? "현재 CLI 계정에서 모델을 사용할 수 없습니다. 좌석 설정에서 모델을 다시 선택해 주세요." :
                run.Text("settingsScope") switch
                {
                    "task" => "일감의 AI 설정에서 Codex의 합의 과정 요약 모델을 확인해 주세요.",
                    "global" => "Desks 전역 설정에서 요약 모델을 확인해 주세요.",
                    _ => "일감의 합의 과정 요약 모델을 확인해 주세요. 별도 설정이 없으면 Desks 전역 요약 설정을 확인해 주세요."
                };
            message = activity.Local(hint) + "\n" + message;
        }
        message = NotebookPrompt.Shorten(message, 2000);
        const string missing = "no conversation found|session (?:not found|does not exist)|no .*session found|could not find (?:stored )?(?:session|rollout)|no rollout found|unable to find (?:session|conversation)";
        const string incompatible = "(?:session|conversation|thread).{0,60}(?:cannot be resumed|incompatible) with (?:the |this )?model|cannot resume.{0,60}(?:different|incompatible) model";
        bool retry = !began && (Regex.IsMatch(message, missing, ignore) || Regex.IsMatch(message, incompatible, ignore));
        return new DeskError(message, retry ? "needsFreshSession" : null);
    }

    private JObject Selection(JObject? response)
    {
        if (run.Flag("patternOnly")) return response?.Pick("workPatternIds") ?? new();
        if (response == null || string.IsNullOrEmpty(NotebookPrompt.Role(response.Str("purpose"))))
            throw new DeskError("AI가 작업 종류를 판단하지 못했어요.");
        var selection = response.Pick("purpose");
        if (response.Text("purpose") == "chat" && response.Text("modelKind") is "chat" or "design")
            selection["modelKind"] = response["modelKind"];
        if (run.Flag("selectWorkPattern")) selection.Assign(response.Pick("workPatternIds"));
        if (run.Flag("needsConversationTitle")) selection.Assign(response.Pick("title"));
        return selection;
    }

    public async Task<JObject> Finish(string temp, int code)
    {
        activity.Finish();
        if (code != 0 || failed) throw Diagnostic(code);
        if (!claude)
        {
            try { partial = await File.ReadAllTextAsync(Path.Join(temp, "answer.txt"), turn.Cancellation); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
        answer ??= TryParse(partial) as JObject;
        if (run.Flag("mergeCheckSchema")) return answer ?? new();
        if (run.Text("purpose") == "buildSummary") return SummaryResult.Validate(answer ?? new());
        string message = activity.Local("CLI 최종 응답을 확인해 주세요.") + "\n" + NotebookPrompt.Shorten(partial, 8000);
        if (run.Flag("workPatternMaterials")) return Answers.PatternResult(answer, message, partial);
        if (run.Text("purpose") == "auto") return Selection(answer);
        var parsed = Answers.Read(answer, run, session, message, partial);
        return await images.Attach(parsed, session, run.Str("language"));
    }
}
