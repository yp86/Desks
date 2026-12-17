using System.Collections.Concurrent;

namespace Desks;

// One reader owns the event order. Steer requests may arrive on other threads.
internal sealed class CodexConnection(OwnedProcess child, CodexEvents events, ProviderLog log, CancellationToken ct)
{
    private sealed record Pending(string Method, TaskCompletionSource<JObject> Completion);
    private readonly ConcurrentDictionary<int, Pending> pending = [];
    private int sequence;
    private Exception? ended;

    public async Task<JObject> Rpc(string method, object args)
    {
        var id = Interlocked.Increment(ref sequence);
        var value = new TaskCompletionSource<JObject>(TaskCreationOptions.RunContinuationsAsynchronously);
        pending[id] = new Pending(method, value);
        try
        {
            if (Volatile.Read(ref ended) is { } failure) throw failure;
            await child.Send(new { id, method, @params = args }, ct);
            return await value.Task.WaitAsync(TimeSpan.FromSeconds(30), ct);
        }
        catch (TimeoutException) { throw new DeskError(method + " 응답 시간이 초과됐어요."); }
        finally { pending.TryRemove(id, out _); }
    }

    public async Task Read(Task stderr)
    {
        Exception failure;
        try
        {
            while (await child.Child.StandardOutput.ReadLineAsync(ct) is { } line)
            {
                var row = ParseObject(line);
                if (row["id"].Missing())
                {
                    if (row.Child("params") is { } data) events.Receive(row.Str("method"), data);
                }
                else if (row.Flag("method"))
                {
                    await child.Send(new { id = row["id"], error = new { code = -32601, message = "Unsupported client operation" } }, ct);
                }
                else if (pending.TryGetValue(row.Int("id"), out var response))
                {
                    if (row.Child("error") is { } error)
                    {
                        if (error.Text("message") is { } message) log.Write(message);
                        response.Completion.TrySetException(new DeskError(error.Str("message")));
                        continue;
                    }
                    JObject result = row.Child("result") ?? new();
                    if (response.Method == "turn/start" && !response.Completion.Task.IsCompleted) events.Start(result);
                    response.Completion.TrySetResult(result);
                }
            }
            await stderr;
            failure = new DeskError(log.Diagnostic is { Length: > 0 } diagnostic ? diagnostic.Tail(2000) : "Codex 연결이 종료됐어요.");
        }
        catch (Exception e) { failure = e; }
        Volatile.Write(ref ended, failure);
        foreach (var entry in pending.Values) entry.Completion.TrySetException(failure);
        events.Fail(failure);
    }

    public async Task Interrupt()
    {
        if (events.TurnId is { } turnId && !events.Terminal.IsCompleted)
        {
            using var timeout = new CancellationTokenSource(1500);
            try
            {
                await Rpc("turn/interrupt", new { threadId = events.ThreadId, turnId }).WaitAsync(timeout.Token);
                await events.Terminal.WaitAsync(timeout.Token);
            }
            catch (Exception) { /* Interrupt is best effort. Termination is still verified on dispose. */ }
        }
        child.Stop();
    }
}
