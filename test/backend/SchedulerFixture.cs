using Desks;
using Newtonsoft.Json.Linq;
using static Desks.Documents;

internal sealed partial class ServiceFixture
{
    internal sealed partial class Job
    {
        private static async Task<object> ScheduleJobs()
        {
            var queue = new Queue<JObject>();
            var finished = new List<string>();
            var gates = Enumerable.Range(0, 3).Select(_ =>
                new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously)).ToArray();
            void Enqueue(string id, int attempt, int index) =>
                queue.Enqueue(Obj(new { id = "run", joint = new { id, attempt }, index }));
            var scheduler = new RunScheduler(() => queue.TryDequeue(out var row) ? row : null,
                (run, _) => gates[run.Int("index")].Task,
                run => finished.Add(run.Child("joint").Str("id") + run.Child("joint").Int("attempt")),
                () => { }, () => { });
            Enqueue("left", 1, 0);
            scheduler.Pump();
            bool deferred = scheduler.Active().Count == 0;
            Enqueue("right", 1, 1);
            scheduler.Start();
            var first = scheduler.Find("left")!;
            var right = scheduler.Find("right")!;
            Enqueue("left", 2, 2);
            scheduler.Pump();
            var second = scheduler.Find("left")!;
            bool superseded = !scheduler.Current(first);
            gates[0].SetResult();
            await first.Done;
            bool current = scheduler.Current(second);
            var stop = scheduler.Stop();
            bool aborted = right.Stopping && second.Stopping;
            Enqueue("left", 3, 3);
            scheduler.Pump();
            gates[1].SetResult();
            await right.Done;
            bool waited = !stop.IsCompleted;
            gates[2].SetResult();
            await stop;
            return new { deferred, superseded, current, aborted, waited, active = scheduler.Active().Count,
                queued = queue.Count, finished };
        }

        private static async Task<object> Weekly()
        {
            var cache = new WeeklyCache();
            var seats = Obj(new { codex = new { available = true }, claude = new { available = false } });
            var calls = new List<string>();
            Task<JToken?> Read(string provider, CancellationToken _)
            {
                calls.Add(provider);
                if (calls.Count == 1) throw new IOException("offline");
                return Task.FromResult<JToken?>(Obj(new { percent = 12 }));
            }
            Task<JObject> Get(long now) => cache.Get(now, () => Server.Collect(seats, Read, default));
            var first = Get(0);
            bool shared = first == Get(0) && first == Get(299_999);
            var next = await Get(300_000);
            cache.Invalidate();
            await Get(300_000);
            return new { first = await first, shared, next, calls };
        }

        private static object Recorder()
        {
            var calls = new List<object[]>();
            var events = new List<string>();
            using var job = new WorkerPool.Job(new JObject());
            void Record(string id, string? step, string stage, JObject usage) => calls.Add([id, step ?? "", stage, usage]);
            var blind = WorkerPool.Recorder("r", "design.blind", "turn", "work", job, Record, events.Add);
            blind(Obj(new { status = "running", model = "a" }));
            var model = job.Model;
            blind(Obj(new { status = "completed", inputTokens = 1 }));
            WorkerPool.Recorder("other", "chat", null, null, null, Record, events.Add)(Obj(new { status = "completed" }));
            return new { model, final = job.Model, events, calls };
        }
    }
}
