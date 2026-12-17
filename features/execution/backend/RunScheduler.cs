using System.Collections.Concurrent;
using Job = Desks.WorkerPool.Job;

namespace Desks;

// "active" is indexed by the current seat. "running" also contains superseded
// attempts until their tasks complete, so shutdown cannot drop a child process.
internal sealed class RunScheduler(Func<JObject?> claim, Func<JObject, Job, Task> work,
    Action<JObject> finished, Action changed, Action beforeClaim)
{
    private readonly ConcurrentDictionary<string, Job> active = new();
    private readonly HashSet<Job> running = [];
    private volatile bool stopped;
    private bool ready;
    public object Gate { get; } = new();
    public bool Stopped => stopped;
    public void Remove(Job job) => active.TryRemove(new KeyValuePair<string, Job>(job.Key, job));

    public Job? Find(string id) => active.GetValueOrDefault(id);
    public ICollection<Job> Active() => active.Values;
    public bool Current(Job job) => active.GetValueOrDefault(job.Key) == job;

    public void Start()
    {
        lock (Gate) ready = true;
        Pump();
    }

    // Claims and registration share one critical section. Only the database
    // dispatchers can grant a slot. No lock is held during a provider call.
    public void Pump()
    {
        lock (Gate)
        {
            if (stopped || !ready) return;
            beforeClaim();
            while (!stopped)
            {
                var run = claim();
                if (run == null) return;
                var job = new Job(run);
                active[job.Key] = job;
                running.Add(job);
                job.Done = Task.Run(() => ExecuteOne(run, job));
                changed();
            }
        }
    }

    private async Task ExecuteOne(JObject run, Job job)
    {
        try { await work(run, job); }
        catch (Exception e) { Console.Error.WriteLine("실행 결과 저장 오류 " + job.Key + " " + e.Message); }
        finally
        {
            lock (Gate)
            {
                running.Remove(job);
                Remove(job);
                job.Dispose();
                try { finished(run); }
                catch (Exception e) { Console.Error.WriteLine("작업 정산 실패 " + e.Message); }
                changed();
            }
            Pump();
        }
    }

    public async Task Stop()
    {
        Job[] jobs;
        lock (Gate)
        {
            stopped = true;
            jobs = [.. running];
        }
        foreach (var job in jobs) job.Cancel();
        await Task.WhenAll(jobs.Select(j => j.Done));
    }
}
