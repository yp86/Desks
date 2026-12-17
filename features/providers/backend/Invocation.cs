using System.Text;
using System.Text.RegularExpressions;

namespace Desks;

internal static class Invocation
{
    public static async Task<JObject> Run(Turn turn, string[] command, string temp, string prompt)
    {
        var run = turn.Run;
        var ct = turn.Cancellation;
        ct.ThrowIfCancellationRequested();
        if (run.Flag("needsConversationTitle")) prompt += "\n\n" + NotebookPrompt.TitleInstruction;
        var args = Arguments.ForRun(run, temp);
        bool claude = run.Text("provider") == "claude";
        if (!claude && turn.OnControl != null)
        {
            turn.OnContext?.Invoke(Initial(run.Flag("sessionId")));
            try { return await new CodexTurn(turn).Run(command, prompt); }
            catch (DeskError e) when (e.Code == "unsupportedHandshake" && !run.Flag("build") && !ct.IsCancellationRequested)
            {
                var activity = new ProviderActivity(turn);
                activity.Say(activity.Local("이 Codex 버전은 추가 지시를 다음 차례에 받아요."));
            }
        }
        bool live = claude && turn.OnControl != null && !run.Flag("joint") && !run.Flag("build") && !run.Flag("consensusReview");
        string input = prompt;
        if (turn.Files.Count > 0 || live || claude && turn.OnContext != null)
        {
            var blocks = await AttachmentContent.Blocks(turn.Files, run.Str("provider"));
            if (claude)
            {
                args.AddRange(["--input-format", "stream-json"]);
                if (live) args.Add("--replay-user-messages");
                input = Json(ClaudeInput.Message(prompt, blocks)) + "\n";
            }
            else input = await Append(prompt, blocks, temp, args, ct);
        }
        ct.ThrowIfCancellationRequested();
        await using var child = new OwnedProcess(Arguments.Process(command, args, run), run.Text("processGroup"));
        using var cancellation = ct.Register(child.Stop);
        var usage = new InvocationUsage(turn, claude ? "claude" : "exec", prompt);
        var stream = new ProviderStream(turn, usage);
        var messages = new ClaudeInput(turn, child, live);
        string status = "failed";
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var stderr = stream.Log.Errors(child, stop.Token);
        try
        {
            turn.OnSpawn?.Invoke(child.Child.Id);
            if (!claude && Arguments.Subagents(run)) stream.Coverage();
            turn.OnContext?.Invoke(Initial(claude && run.Flag("sessionId")));
            await Exchange(child, messages, input, stream, ct);
            await Task.WhenAll(stderr, child.Child.WaitForExitAsync(ct));
            ct.ThrowIfCancellationRequested();
            var result = await stream.Finish(temp, child.Child.ExitCode);
            status = "completed";
            return result;
        }
        finally
        {
            await stop.CancelAsync();
            try { await stderr; } catch (OperationCanceledException) { }
            messages.Finish();
            usage.Finish(ct.IsCancellationRequested ? "cancelled" : status);
        }
    }

    private static async Task Exchange(OwnedProcess child, ClaudeInput messages, string input, ProviderStream stream, CancellationToken ct)
    {
        async Task Dispatch(string line)
        {
            if (TryParse(line) is JObject row) await stream.Event(row, messages);
            else stream.Log.Add("\n" + line);
        }

        // Claude can fill stdout with SessionStart hooks before reading stdin.
        // Drain it immediately, but don't let init send a control request mid-prompt.
        var output = child.Child.StandardOutput;
        var pending = output.ReadLineAsync(ct).AsTask();
        var sending = messages.Start(input);
        try
        {
            var early = new List<string>();
            int remaining = 16 * 1024 * 1024;
            while (!sending.IsCompleted && await Task.WhenAny(sending, pending) == pending)
            {
                if (await pending is not string line) break;
                if (line.Length >= remaining) throw new IOException("프로세스 출력 한도를 넘었어요.");
                remaining -= line.Length + 1;
                early.Add(line);
                pending = output.ReadLineAsync(ct).AsTask();
            }
            await sending;
            foreach (var line in early) await Dispatch(line);
            early.Clear();
            if (await pending is not string first) return;
            await Dispatch(first);
        }
        catch
        {
            child.Stop();
            await Task.WhenAll(sending, pending).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            throw;
        }
        while (await output.ReadLineAsync(ct) is string line) await Dispatch(line);
    }

    private static JObject Initial(bool resume) => resume ? Obj(new { compacting = false }) : Obj(new { percent = (int?)null, compacting = false });
    private static async Task<string> Append(string prompt, JArray blocks, string temp, List<string> args, CancellationToken ct)
    {
        var input = new StringBuilder(prompt);
        for (int i = 0; i < blocks.Count; i++)
        {
            var block = blocks[i];
            if (block.Text("type") == "text") input.Append('\n').Append(block.Str("text"));
            if (block.Text("type") != "image") continue;
            var match = Regex.Match(block.Str("url"), "^data:image/(png|jpeg|webp);base64,(.*)$");
            if (!match.Success) throw new DeskError("이미지 형식을 확인해 주세요.");
            string name = Path.Join(temp, $"image-{i}." + match.Groups[1].Value);
            await File.WriteAllBytesAsync(name, Convert.FromBase64String(match.Groups[2].Value), ct);
            args.InsertRange(args.Count - 1, ["--image", name]);
        }
        return input.ToString();
    }
}
