namespace Desks;

// A recheck owns its run until cancellation and failure recording both settle.
internal sealed class RecheckJobs
{
    private readonly Dictionary<string, (JObject Status, Task Done)> active = [];

    public JObject? Status(string id)
    {
        lock (active) return active.TryGetValue(id, out var job) ? Obj(job.Status) : null;
    }

    public void Start(string id, int unit, string criterion, CancellationToken ct,
        Action validate, Func<CancellationToken, Task> execute, Action<Exception> failed, Action changed)
    {
        lock (active)
        {
            ct.ThrowIfCancellationRequested();
            if (active.ContainsKey(id)) throw new DeskError("이 구현 합의의 검증을 이미 다시 실행하고 있어요.");
            validate();
            var task = Task.Run(async () =>
            {
                try { await execute(ct); }
                catch (Exception e)
                {
                    try { failed(e); }
                    catch (Exception failure) { Console.Error.WriteLine("재검증 결과를 기록할 수 없어요. " + failure.Message); }
                }
                finally
                {
                    lock (active) active.Remove(id);
                    changed();
                }
            });
            active.Add(id, (Obj(new { unit, criterion }), task));
        }
        changed();
    }

    public Task Settle()
    {
        lock (active) return Task.WhenAll(active.Values.Select(job => job.Done));
    }
}
