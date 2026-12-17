namespace Desks;

internal sealed partial class Server
{
    private readonly object background = new();
    private readonly RecheckJobs rechecks = new();
    private Task? summary;

    private void StartRecheck(JObject data)
    {
        string id = data.Str("runId"), criterion = data.Str("criterion");
        int unit = data.Int("unit", -1);
        rechecks.Start(id, unit, criterion, stopping.Token,
            () => store.RecheckTarget(id, unit, criterion),
            ct => BuildRunner.Recheck(store, id, unit, criterion, store.BuildDir, Sandbox.Verify, Sandbox.Run, ct),
            error => store.RecordRecheck(id, unit, criterion, Obj(new { pass = false, error = Messages.Format(Language, error.Message) })),
            () => events.Changed());
    }

    private void PumpSummary()
    {
        lock (background)
        {
            if (stopping.IsCancellationRequested || summary != null || store.ClaimSummary() is not { } job) return;
            string id = job.Str("runId");
            summary = Task.Run(async () =>
            {
                try
                {
                    if (!providers.Child("codex").Flag("available")) throw new DeskError("Codex 연결을 확인한 뒤 다시 생성해 주세요.");
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token);
                    timeout.CancelAfter(180_000);
                    var input = job.Pick("model", "effort", "settingsScope").Assign(new { language = Language, source = store.SummarySource(id) });
                    var result = await services.Summarize(input, timeout.Token, pool.Usage(id, "buildSummary", null, "buildSummary"));
                    store.FinishSummary(id, SummaryResult.Validate(result));
                }
                catch (Exception e)
                {
                    string message = stopping.IsCancellationRequested ? "Desks가 종료되어 요약이 중단됐어요." : e.Message.Clip(1000);
                    store.FailSummary(id, Messages.Format(Language, message));
                }
                finally
                {
                    lock (background) summary = null;
                    events.Changed();
                    PumpSummary();
                }
            });
            events.Changed();
        }
    }

    private Task SettleBackground()
    {
        lock (background) return Task.WhenAll(rechecks.Settle(), summary ?? Task.CompletedTask);
    }
}
