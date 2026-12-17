using static Desks.ConnectorRules;

namespace Desks;

internal sealed partial class ExternalRequests
{
    private sealed class Poll(string project, string revision, int seconds)
    {
        internal readonly string Project = project, Revision = revision;
        internal int Seconds = seconds;
        internal IDisposable? Timer;
        internal Task<JObject>? Pending;
    }

    private readonly Dictionary<string, Poll> polls = [];
    private readonly HashSet<Task> background = [];

    internal void Start()
    {
        if (connector == null) return;
        lock (gate)
            foreach (var row in store.ConnectedProjects(connector.ConnectionId)) Watch(Settings(row.Str("projectId")));
    }

    internal Task Stop()
    {
        lock (gate)
        {
            stopped = true;
            foreach (string project in polls.Keys.ToList()) Cancel(project);
            return Task.WhenAll(background.ToArray());
        }
    }

    private async Task Track(Task task)
    {
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (gate) background.Add(done.Task);
        try { await task; }
        catch (DeskError e) when (Known(e.Code)) { }
        catch (Exception e) { Console.Error.WriteLine("Request synchronization: " + e.GetType().Name); }
        finally
        {
            lock (gate) background.Remove(done.Task);
            done.SetResult();
        }
    }

    private void Cancel(string project)
    {
        if (polls.Remove(project, out var poll)) poll.Timer?.Dispose();
    }

    private void Schedule(Poll poll)
    {
        poll.Timer?.Dispose();
        if (poll.Pending == null && polls.GetValueOrDefault(poll.Project) == poll)
            poll.Timer = schedule(poll.Seconds * 1000, () =>
            {
                lock (gate) return polls.GetValueOrDefault(poll.Project) == poll
                    ? Track(Refresh(poll.Project)) : Task.CompletedTask;
            });
    }

    private JObject Watch(JObject settings)
    {
        if (stopped) return settings;
        string project = settings.Str("projectId"), revision = settings.Str("revision");
        int seconds = settings.Int("pollIntervalSeconds");
        if (!polls.TryGetValue(project, out var poll) || poll.Revision != revision)
        {
            Cancel(project);
            polls[project] = new Poll(project, revision, seconds);
            _ = Track(Refresh(project));
        }
        else if (poll.Seconds != seconds)
        {
            poll.Seconds = seconds;
            Schedule(poll);
        }
        return settings;
    }

    private Task<JObject> Refresh(string project)
    {
        lock (gate)
        {
            if (stopped) throw Error("selection_changed");
            var settings = Settings(project);
            if (!polls.TryGetValue(project, out var poll) || poll.Revision != settings.Text("revision")) throw Error("selection_changed");
            if (poll.Pending != null) return poll.Pending;
            poll.Timer?.Dispose();
            var result = new TaskCompletionSource<JObject>(TaskCreationOptions.RunContinuationsAsynchronously);
            poll.Pending = result.Task;
            _ = Track(RunPoll(poll, settings, result));
            return result.Task;
        }
    }

    private async Task RunPoll(Poll poll, JObject settings, TaskCompletionSource<JObject> completion)
    {
        JObject? state = null;
        Exception? failure = null;
        try { state = await Collect(poll, settings); }
        catch (Exception e) { failure = e; }
        lock (gate)
        {
            poll.Pending = null;
            Schedule(poll);
        }
        if (failure == null) completion.TrySetResult(state!);
        else completion.TrySetException(failure);
    }

    private async Task<JObject> Collect(Poll poll, JObject settings)
    {
        string projectId = poll.Project, scopeId = settings.Str("scopeId"), connection = settings.Str("connectionId");
        void Check()
        {
            lock (gate)
                if (polls.GetValueOrDefault(projectId) != poll || store.RequestSettings(projectId).Text("revision") != poll.Revision)
                    throw Error("selection_changed");
        }

        var rows = new Dictionary<string, JObject>();
        var seen = new HashSet<string>();
        string? cursor = null;
        do
        {
            var input = settings.Pick("scopeId", "inboxId", "statusFieldId").Assign(new { cursor });
            var page = await Call("listRequests", input, value =>
            {
                Valid(value?["nextCursor"]?.Type == JTokenType.Null || IsId(value.Text("nextCursor")));
                return (Rows: Objects(value?["requests"]).Select(r => Summary(r, scopeId)).ToList(), Next: value.Text("nextCursor"));
            });
            Check();
            foreach (var row in page.Rows) rows[row.Child("source").Str("requestId")] = row;
            cursor = page.Next;
            if (cursor != null && !seen.Add(cursor)) throw Error("temporary_failure");
        } while (cursor != null);

        var accepted = new Dictionary<string, JObject>();
        foreach (var (requestId, row) in rows.ToArray())
        {
            var source = row.Child("source")!;
            if (store.RequestLink(projectId, connection, source) != null) continue;
            JObject detail;
            try { detail = await ReadDetail(settings.With(new { source })); }
            catch (DeskError error) when (Known(error.Code)) { Check(); continue; }
            Check();
            if (AwaitingComment(detail)) { rows.Remove(requestId); continue; }
            var (files, errors) = await Download(detail);
            lock (gate)
            {
                Check();
                if (errors.Count != 0) { row["attachmentErrors"] = errors; continue; }
                var link = store.AcceptRequest(settings, detail, null, Check, files);
                accepted[link.Str("taskId")] = detail;
            }
            changed();
        }
        Check();
        store.SaveRequestSummaries(projectId, poll.Revision, new JArray(rows.Values));
        foreach (var pending in store.PendingIntakes(settings))
        {
            Check();
            string taskId = pending.Str("taskId");
            var t = Target(Obj(new { projectId, taskId }));
            string? error = null;
            try
            {
                if (t.Int("intakePending") == 2)
                {
                    var result = await Acknowledge(t, accepted.GetValueOrDefault(taskId), Check);
                    if (result != null)
                    {
                        Check();
                        string id = t.Str("requestId");
                        if (result.Child("detail") is { } updated && rows.ContainsKey(id))
                        {
                            rows[id] = Summary(updated, scopeId);
                            store.SaveRequestSummaries(projectId, poll.Revision, new JArray(rows.Values));
                        }
                        changed();
                        var publication = result.Child("publication")!;
                        error = PublicationError(publication) ?? publication.Text("detailCode");
                    }
                }
            }
            catch (DeskError e) when (Known(e.Code))
            {
                Check();
                if (e.Code is "temporary_failure" or "publication_busy") continue;
                error = e.Code;
            }
            lock (gate)
            {
                Check();
                if (analyze(t, error != null ? "자동 접수 공유 확인 필요 · " + Error(error).Message : null)) changed();
            }
        }
        return State(projectId);
    }

    private async Task<JObject?> Acknowledge(JObject t, JObject? accepted, Action check)
    {
        string projectId = t.Str("projectId"), taskId = t.Str("taskId"), confirmationId = "request-intake/" + taskId;
        var saved = store.RequestPublications(t, confirmationId).FirstOrDefault();
        var detail = saved != null ? null : accepted ?? await Latest(t);
        if (saved == null && detail.Flag("status")) return null;
        string optionId = saved == null ? await StatusOption(t, "시작 전", "invalid_selection") :
            saved.Child("operations").Child("status").Str("value");
        check();
        return await Publish(Obj(new { projectId, taskId, confirmationId, expectedVersion = saved.Text("baseVersion") ?? detail.Text("version"),
            selection = new { optionId, body = "[AI 응답] 요청이 접수되었습니다" } }), check);
    }
}
