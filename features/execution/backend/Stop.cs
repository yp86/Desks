namespace Desks;

internal sealed partial class WorkerPool
{
    private string Unconfirmed(Exception e) => Messages.Format(store.Language, "중단 확인 필요 · {error}", new { error = e.Message });

    private void FinishStop(string id, string desk, JObject files) =>
        store.BuildAction(Obj(new { runId = id, deskId = desk, stamp = store.BuildState(id)["stamp"], action = "cancel" }), files);

    public async Task Cancel(JObject data)
    {
        string id = data.Str("runId");
        string? idleDesk = null;
        lock (schedule.Gate)
        {
            var flow = store.StopTaskFlow(id);
            if (data.Flag("taskFlow") && !Truth(flow)) throw new DeskError("흐름 단계가 바뀌었어요. 현재 실행을 확인해 주세요.");
            if (flow.Flag("idle")) return;
            var current = Find(id);
            StopAnalysis(id);
            if (store.CancelDesign(id))
            {
                foreach (var job in Active().Where(j => j.Id == id)) job.Cancel();
                return;
            }
            var build = store.BuildOwner(id);
            if (build != null) store.RequestBuildStop(id);
            if (current != null) { current.Cancel(); return; }
            if (build == null)
            {
                store.Cancel(data);
                if (store.RunIdentity(id) is { } queued) Finished(queued);
                return;
            }
            idleDesk = build.Str("deskId");
        }
        JObject comparison;
        try { comparison = await IntentRecovery.CancelledFiles(store, id, store.BuildDir); }
        catch (Exception e)
        {
            store.RequestBuildStop(id, Unconfirmed(e));
            events.Changed();
            throw;
        }
        FinishStop(id, idleDesk, comparison);
    }

    private async Task SettleBuild(JObject run, JObject result, Job job)
    {
        JObject? comparison = null;
        lock (schedule.Gate)
        {
            if (!job.Stopping)
            {
                store.FinishBuild(run, result);
                schedule.Remove(job);
                return;
            }
        }
        if (job.Stopping)
        {
            result = Obj(new { error = Messages.Format(store.Language, "구현 합의를 중단했어요."), interrupted = true, holdsLease = result.Flag("holdsLease") });
            if (store.BuildState(job.Id).Flag("stopRequested"))
            {
                try { comparison = await IntentRecovery.CancelledFiles(store, job.Id, store.BuildDir); }
                catch (Exception e) { result.Assign(new { error = Unconfirmed(e), holdsLease = true }); }
            }
        }
        lock (schedule.Gate)
        {
            store.FinishBuild(run, result);
            if (comparison != null) FinishStop(job.Id, job.Desk, comparison);
            schedule.Remove(job);
        }
    }

    public bool ResumeDesign(JObject data)
    {
        lock (schedule.Gate)
        {
            if (store.ResumeDesign(data) is { } replaced)
                foreach (var job in Active().Where(j => j.Id == replaced.Text("runId") && Equal(j.Round, replaced["round"]))) job.Cancel();
        }
        return true;
    }
}
