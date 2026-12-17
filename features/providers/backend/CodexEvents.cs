using System.Text.RegularExpressions;

namespace Desks;

// Only this app-server connection's active thread and turn own events. Resume can
// replay other turns and can even send the new turn's items before its start reply.
internal sealed class CodexEvents(Turn request, InvocationUsage usage, ProviderLog log)
{
    private readonly TaskCompletionSource<string> terminal = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly ProviderActivity activity = new(request);
    private readonly Dictionary<string, JObject> earlyUsage = [];
    private readonly List<(string Id, string Method, JObject Row)> earlyEvents = [];
    private readonly HashSet<string> compacting = [], commentary = [];
    private string final = "";
    private string? lastRetry;
    private int? percent = -1;
    public ProviderImages Images { get; } = new();
    public string? ThreadId { get; set; }
    public string? TurnId { get; private set; }
    public bool Cancelled { get; private set; }
    public Task<string> Terminal => terminal.Task;
    public void Fail(Exception error) => terminal.TrySetException(error);

    private void Context(JObject snapshot)
    {
        var used = snapshot.Child("last").Long("totalTokens", -1);
        var limit = snapshot.Long("modelContextWindow", -1);
        int? current = used is >= 0 and <= 9007199254740991 && limit is > 0 and <= 9007199254740991 ?
            (int)Math.Min(100, Math.Floor(100d * used / limit + 0.5)) : null;
        if (current == percent) return;
        percent = current;
        request.OnContext?.Invoke(Obj(new { percent }));
    }

    private void Compact(string id, bool done)
    {
        bool was = compacting.Count > 0;
        if (done) compacting.Remove(id);
        else compacting.Add(id);
        if (was != (compacting.Count > 0)) request.OnContext?.Invoke(Obj(new { compacting = !was }));
    }

    public void Start(JObject reply)
    {
        TurnId = reply.Child("turn").Text("id");
        if (string.IsNullOrEmpty(TurnId)) throw new DeskError("Codex turn/start 응답에 턴 ID가 없어요.");
        foreach (var (id, snapshot) in earlyUsage)
            if (id != TurnId) usage.Baseline(snapshot.Child("total"));
        if (earlyUsage.TryGetValue(TurnId, out var current)) { usage.Codex(current); Context(current); }
        earlyUsage.Clear();
        foreach (var e in earlyEvents) if (e.Id == TurnId) Handle(e.Method, e.Row);
        earlyEvents.Clear();
    }

    public void Receive(string method, JObject row)
    {
        if (Terminal.IsCompleted) return;
        string? id = row.Text("turnId"), thread = row.Text("threadId");
        if (method == "thread/tokenUsage/updated" && TurnId == null && thread != null &&
            thread == (ThreadId ?? request.Run.Text("sessionId")) && id != null && row.Child("tokenUsage") is { } snapshot)
        {
            earlyUsage[id] = snapshot;
            if (ThreadId == null) Context(snapshot);
            return;
        }
        if (ThreadId == null || thread != ThreadId) return;
        if (method is not ("error" or "thread/tokenUsage/updated" or "item/completed" or "item/started" or "turn/completed")) return;
        if (method == "error" && id == null) return;
        if (method == "turn/completed" && row.Child("turn").Text("id") is { } turn)
        {
            if (id != null && id != turn) return;
            id = turn;
        }
        if (TurnId == null)
        {
            if (id != null) earlyEvents.Add((id, method, row));
        }
        else if (id == null || id == TurnId) Handle(method, row);
    }

    private void ClearRetry()
    {
        if (lastRetry == null) return;
        lastRetry = null;
        request.OnRetry?.Invoke(null);
    }

    private void Retry(JObject row)
    {
        if (row["willRetry"]?.Type != JTokenType.Boolean) return;
        if (!row.Flag("willRetry")) { ClearRetry(); return; }
        var error = row.Child("error");
        if (error.Text("message") is not { } message) return;
        var details = message + (error.Text("additionalDetails") is { } info ? "\n" + info : "");
        bool capacity = error.Text("codexErrorInfo") == "serverOverloaded" || Regex.IsMatch(details, @"(?i)\bat capacity\b");
        var notice = activity.Local(capacity ? "선택한 모델 혼잡 · 자동 재시도 중" : "Codex 재연결 중");
        var diagnostic = CliOutput.Sanitize(details);
        string key = notice + "\n" + Regex.Replace(diagnostic, @"(?i)^Reconnecting\.{3}\s+\d+/\d+(?=\n|$)", "Reconnecting");
        if (lastRetry == key) return;
        lastRetry = key;
        var hint = capacity ? activity.Local("급하면 실행을 중단하고 다른 모델로 다시 시도해 보세요.") : "";
        var text = string.Join('\n', new[] { notice, hint, diagnostic }.Where(s => s != ""));
        request.OnRetry?.Invoke(notice);
        activity.Say(text, "codex-retry");
        log.Write(text);
    }

    private void Handle(string method, JObject row)
    {
        if (Terminal.IsCompleted) return;
        bool active = row.Text("turnId") == TurnId;
        switch (method)
        {
            case "error": Retry(row); break;
            case "thread/tokenUsage/updated" when active && row.Child("tokenUsage") is { } snapshot:
                usage.Codex(snapshot);
                Context(snapshot);
                break;
            case "item/started" or "item/completed" when row.Child("item") is { } item:
                if (active && item.Flag("type")) ClearRetry();
                Item(method, item, active);
                break;
            case "turn/completed":
                ClearRetry();
                var turn = row.Child("turn");
                if (!request.Run.Flag("build") && turn.Text("id") == TurnId)
                    foreach (var entry in turn.Rows("items")) Images.Add(entry);
                request.OnControl?.Invoke(null);
                if (turn.Text("status") == "completed") terminal.TrySetResult(final);
                else
                {
                    Cancelled = turn.Text("status") == "interrupted";
                    var message = turn.Child("error").Text("message");
                    if (message != null) log.Write(message);
                    Fail(new DeskError(message ?? "Codex 실행이 중단됐어요."));
                }
                break;
        }
    }

    private void Item(string method, JObject item, bool active)
    {
        bool done = method == "item/completed";
        log.Codex(method, item, done);
        activity.CodexAgent(item, done);
        switch (item.Text("type"))
        {
            case "imageGeneration" when active && done && !request.Run.Flag("build"): Images.Add(item); break;
            case "contextCompaction" when active && item.Text("id") is { } id: Compact(id, done); break;
            case "mcpToolCall" when done && item.Text("server") == "desks" && item.Text("tool") is { } tool:
                request.ObservedTools.Add(tool);
                break;
            case "agentMessage":
                if (!done) activity.Say(activity.Local("응답 작성 중"));
                else if (item.Text("phase") == "commentary")
                {
                    var text = item.Str("text");
                    if (ProviderActivity.IsProgress(text) && commentary.Add(item.Str("id", text))) request.OnProgress?.Invoke(text);
                }
                else final = item.Str("text");
                break;
            case "commandExecution":
                if (done) activity.Read(item);
                activity.Say(activity.Local(done ? "명령 완료" : "명령 실행") + " · " + item.Str("command") +
                    (done && item.Flag("aggregatedOutput") ? "\n" + item.Str("aggregatedOutput").Tail(2500) : ""));
                break;
            case "fileChange":
                activity.Say(activity.Local("파일 수정") + " · " + string.Join(", ", item.Rows("changes").Select(c => c.Str("path"))));
                break;
            case "webSearch" when done: activity.Say(activity.Web(item)); break;
        }
    }

    public void Finish()
    {
        ClearRetry();
        if (compacting.Count != 0) request.OnContext?.Invoke(Obj(new { compacting = false }));
        request.OnControl?.Invoke(null);
        activity.Finish();
    }
}
