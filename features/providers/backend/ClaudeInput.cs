namespace Desks;

// A replay acknowledges a user instruction. A write to stdin alone never does.
internal sealed class ClaudeInput(Turn turn, OwnedProcess child, bool live)
{
    private sealed record Delivery(Task Written, TaskCompletionSource Receipt);
    private readonly Dictionary<string, Delivery> receipts = [];
    private readonly Lock gate = new();
    private readonly bool watch = turn.OnContext != null && turn.Run.Text("provider") == "claude";
    private bool listening = turn.Run.Text("provider") == "claude" && (live || turn.OnContext != null);
    private bool supported, compacting;
    private string? request;

    public static JObject Message(string text, JArray blocks)
    {
        var content = new JArray(Obj(new { type = "text", text }));
        foreach (var block in blocks) content.Add(block);
        return Obj(new { type = "user", message = new { role = "user", content } });
    }

    public async Task Start(string input)
    {
        try
        {
            var writer = child.Child.StandardInput;
            await writer.WriteAsync(input.AsMemory(), turn.Cancellation);
            await writer.FlushAsync(turn.Cancellation);
            if (!listening) writer.Close();
        }
        catch (IOException) { /* Read the process diagnostic if it closed stdin first. */ }
        if (live) turn.OnControl?.Invoke(Send);
    }

    private async Task<Task?> Send(string text, JArray files, string entryId)
    {
        var blocks = await AttachmentContent.Blocks(files, "claude");
        var uuid = Uid();
        var message = Message(text, blocks).Assign(new { uuid });
        Delivery delivery;
        lock (gate)
        {
            if (!listening) throw new DeskError("현재 실행에 전달할 수 없어요.");
            delivery = new(child.Send(message, turn.Cancellation), new(TaskCreationOptions.RunContinuationsAsynchronously));
            receipts.Add(uuid, delivery);
        }
        try { await delivery.Written; }
        catch
        {
            lock (gate) receipts.Remove(uuid);
            throw;
        }
        return delivery.Receipt.Task;
    }

    public async ValueTask<bool> Replay(JObject row)
    {
        if (!row.Flag("isReplay")) return false;
        Delivery? delivery;
        lock (gate)
        {
            if (!receipts.Remove(row.Str("uuid"), out delivery)) return false;
        }
        // A fast CLI may replay and finish before the writer's flush resumes.
        // Let the sender report any write failure before result closes stdin.
        await delivery.Written.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        return delivery.Receipt.TrySetResult();
    }

    public void End(bool force)
    {
        lock (gate)
        {
            if (!listening || !force && receipts.Count != 0) return;
            listening = false;
            foreach (var delivery in receipts.Values) delivery.Receipt.TrySetException(new DeskError("실행이 끝나 추가 지시의 전달을 확인하지 못했어요."));
            receipts.Clear();
        }
        if (live) turn.OnControl?.Invoke(null);
        try { child.Child.StandardInput.Close(); } catch (IOException) { }
    }

    private async Task Request()
    {
        if (!supported || !listening || compacting || request != null) return;
        request = Uid();
        try
        {
            await child.Send(new { type = "control_request", request_id = request,
                request = new { subtype = "get_context_usage", detail = "summary" } }, turn.Cancellation);
        }
        catch (IOException) { supported = false; }
    }

    private void Report(object data) => turn.OnContext?.Invoke(Obj(data));
    public async Task Context(JObject row)
    {
        if (!watch || row.Flag("agent_id") || row.Flag("isReplay")) return;
        var response = row.Child("response");
        switch (row.Text("type"))
        {
            case "control_response" when request != null && response.Text("request_id") == request:
                request = null;
                var value = response.Child("response").Number("percentage", -1);
                if (response.Text("subtype") == "success" && value >= 0 && double.IsFinite(value))
                    Report(new { percent = (long)Math.Floor(value + 0.5) });
                else
                {
                    supported = false;
                    Report(new { percent = (int?)null });
                }
                break;
            case "system" when row.Text("subtype") == "init":
                // Old versions can run a full token-count query instead of a summary.
                supported = Discovery.ClaudeAtLeast(row.Str("claude_code_version"), 257);
                if (supported) await Request();
                else if (turn.Run.Flag("sessionId")) Report(new { percent = (int?)null });
                break;
            case "system" when row.Text("subtype") is "status" or "compact_boundary":
                bool active = row.Text("status") == "compacting";
                if (row.Text("subtype") == "status" && (!active && row["status"]?.Type != JTokenType.Null || compacting == active)) return;
                request = null;
                compacting = active;
                if (active) Report(new { compacting });
                else
                {
                    Report(new { compacting, percent = (int?)null });
                    await Request();
                }
                break;
            case "stream_event" when row.Child("event").Text("type") == "message_stop": await Request(); break;
        }
    }

    public void Finish()
    {
        if (compacting) Report(new { compacting = false });
        End(true);
    }
}
