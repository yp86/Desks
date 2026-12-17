using System.Text.RegularExpressions;

namespace Desks;

internal sealed class CodexTurn(Turn turn)
{
    private readonly JObject run = turn.Run;

    private List<string> Args()
    {
        var args = new List<string> { "app-server", "--listen", "stdio://", "-c", Arguments.Mcp(run), "-c", Arguments.DisableLocal };
        if (run.Flag("build") || run.Flag("consensusReview")) args.AddRange(["-c", "web_search=\"disabled\""]);
        if (run.Flag("consensusReview")) args.Add("--ignore-user-config");
        args.AddRange(Arguments.Features(run));
        return args;
    }

    private JObject Settings()
    {
        var config = new JObject { ["windows.sandbox"] = "elevated" };
        bool restricted = run.Flag("build") || run.Flag("consensusReview");
        bool writing = !restricted && !Answers.ReadOnlyReview(run);
        if (restricted)
        {
            var servers = new JObject { [Arguments.LocalMcp] = Arguments.Disabled };
            if (run.Flag("buildTools")) servers["desks"] = run["buildTools"];
            config["features.shell_tool"] = false;
            config["mcp_servers"] = servers;
        }
        var settings = Obj(new
        {
            cwd = run["folder"], approvalPolicy = writing ? "on-request" : "never",
            sandbox = writing ? "workspace-write" : "read-only", config
        });
        if (writing) settings["approvalsReviewer"] = "auto_review";
        if (run.Flag("consensusReview")) settings["ephemeral"] = true;
        if (run.Flag("model")) settings["model"] = run["model"];
        if (run.Flag("sessionId")) settings["threadId"] = run["sessionId"];
        return settings;
    }

    private static async Task<JArray> Input(string text, JArray files)
    {
        var input = new JArray(Obj(new { type = "text", text }));
        foreach (var block in await AttachmentContent.Blocks(files, "codex")) input.Add(block);
        return input;
    }

    public async Task<JObject> Run(string[] command, string prompt)
    {
        var input = await Input(prompt, turn.Files);
        var ct = turn.Cancellation;
        ct.ThrowIfCancellationRequested();
        await using var child = new OwnedProcess(Arguments.Process(command, Args(), run), run.Text("processGroup"));
        using var stop = new CancellationTokenSource();
        var usage = new InvocationUsage(turn, "app-server", prompt);
        var log = new ProviderLog(turn);
        var events = new CodexEvents(turn, usage, log);
        var connection = new CodexConnection(child, events, log, stop.Token);
        var stderr = log.Errors(child, stop.Token);
        var read = connection.Read(stderr);
        string status = "failed";
        bool attempted = false;
        Task<JObject> Rpc(string method, object args) => connection.Rpc(method, args).WaitAsync(ct);
        try
        {
            turn.OnSpawn?.Invoke(child.Child.Id);
            await Rpc("initialize", new { clientInfo = new { name = "desks", version = "1.0" }, capabilities = new { experimentalApi = true } });
            await child.Send(new { method = "initialized" }, ct);
            JObject thread;
            bool resume = run.Flag("sessionId");
            try { thread = await Rpc(resume ? "thread/resume" : "thread/start", Settings()); }
            catch (DeskError e) when (resume && Regex.IsMatch(e.Message, "(?i)not found|no rollout|cannot resume|incompatible|already has an active writer"))
            {
                throw new DeskError(e.Message, "needsFreshSession");
            }
            string threadId = thread.Child("thread").Text("id") ?? throw new DeskError("Codex 응답에 스레드 ID가 없어요.");
            events.ThreadId = threadId;
            turn.OnSession?.Invoke(threadId);
            usage.Model(thread.Text("model"));
            var args = Obj(new { threadId, input, outputSchema = Answers.Schema(run) });
            if (run.Flag("effort")) args["effort"] = run["effort"];
            if (run.Flag("fast")) args["serviceTierForTurn"] = "priority";
            attempted = true;
            await Rpc("turn/start", args);
            turn.OnPromptAccepted?.Invoke();
            if (!events.Terminal.IsCompleted) turn.OnControl?.Invoke(async (text, files, _) =>
            {
                var extra = await Input(text, files);
                if (events.Terminal.IsCompleted) throw new DeskError("현재 실행에 전달할 수 없어요.");
                await Rpc("turn/steer", new { threadId, expectedTurnId = events.TurnId, input = extra });
                return null;
            });
            var raw = await events.Terminal.WaitAsync(ct);
            ct.ThrowIfCancellationRequested();
            var parsed = Answers.Read(TryParse(raw) as JObject, run, threadId, "Codex 최종 응답 형식을 확인해 주세요.", raw);
            var result = await events.Images.Attach(parsed, threadId, run.Str("language"));
            status = "completed";
            return result;
        }
        catch (Exception e) when (!attempted && !ct.IsCancellationRequested &&
            (Regex.IsMatch(e.Message, "(?i)unknown (?:subcommand|method)|method not found|unrecognized subcommand") ||
            run.Flag("consensusReview") && Regex.IsMatch(e.Message, @"(?i)(?:unexpected|unrecognized|unknown) (?:argument|option)[^\n]*--ignore-user-config")))
        {
            throw new DeskError(e.Message, "unsupportedHandshake");
        }
        finally
        {
            if (ct.IsCancellationRequested) await connection.Interrupt();
            child.Stop();
            await stop.CancelAsync();
            await read;
            try { await stderr; } catch (OperationCanceledException) { }
            events.Finish();
            usage.Finish(ct.IsCancellationRequested || events.Cancelled ? "cancelled" : status);
        }
    }
}
