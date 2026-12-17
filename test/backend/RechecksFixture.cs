using Desks;

internal sealed partial class ServiceFixture
{
    internal sealed partial class Job
    {
        private static async Task<object> RecheckLifecycle()
        {
            using var closing = new CancellationTokenSource();
            var jobs = new RecheckJobs();
            var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            int failures = 0;
            void Start() => jobs.Start("r", 0, "c", closing.Token, () => { },
                async signal => { await gate.Task; signal.ThrowIfCancellationRequested(); },
                _ => Interlocked.Increment(ref failures), () => { });
            Start();
            string? duplicate = null;
            try { Start(); } catch (DeskError e) { duplicate = e.Message; }
            closing.Cancel();
            var pending = jobs.Settle();
            var status = jobs.Status("r");
            bool waited = !pending.IsCompleted;
            gate.SetResult();
            await pending;
            bool blocked = false;
            try { Start(); } catch (OperationCanceledException) { blocked = true; }
            return new { duplicate, status, waited, failures, blocked, settled = jobs.Status("r") == null };
        }
    }
}
