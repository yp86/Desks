using System.Collections.Concurrent;
using System.Text;
using Desks;
using Newtonsoft.Json.Linq;
using static Desks.Documents;

// Test-only duplex transport. Stub provider calls run in the existing JS tests.
// Both sides can keep processing cancellation and tool requests during an await.
internal sealed partial class ServiceFixture
{
    private readonly ConcurrentDictionary<int, TaskCompletionSource<JObject>> replies = new();
    private readonly ConcurrentDictionary<int, CancellationTokenSource> requests = new();
    private readonly ConcurrentDictionary<int, Action<JObject>> callbacks = new();
    private readonly object output = new();
    private int next;

    private void Send(object message)
    {
        var line = Json(message);
        lock (output) Console.WriteLine(line);
    }

    public async Task Run()
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        using var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        while (await input.ReadLineAsync() is { } line)
        {
            var message = ParseObject(line);
            if (message.ContainsKey("reply"))
            {
                if (replies.TryRemove(message.Int("reply"), out var callback)) callback.TrySetResult(message);
            }
            else if (message.ContainsKey("event"))
            {
                int key = message.Int("event");
                if (callbacks.TryGetValue(key, out var handle))
                    try { handle(message); }
                    catch (Exception e)
                    {
                        if (replies.TryRemove(key, out var waiting)) waiting.TrySetException(e);
                    }
            }
            else if (message.ContainsKey("abort"))
            {
                if (requests.TryGetValue(message.Int("abort"), out var request))
                    try { await request.CancelAsync(); } catch (ObjectDisposedException) { }
            }
            else
            {
                var stop = new CancellationTokenSource();
                requests[message.Int("id")] = stop;
                _ = Task.Run(() => Invoke(message, stop));
            }
        }
        foreach (var request in requests.Values) request.Cancel();
    }

    private async Task Invoke(JObject message, CancellationTokenSource stop)
    {
        int id = message.Int("id");
        try
        {
            var job = new Job(this, id, message.Child("args") ?? new(), stop.Token);
            var value = await job.Execute(message.Str("method"));
            Send(new { id, value });
        }
        catch (Exception e)
        {
            var error = e as DeskError;
            Send(new { id, error = e.Message, code = error?.Code, details = error?.Details, stack = e.StackTrace });
        }
        finally
        {
            requests.TryRemove(id, out _);
            stop.Dispose();
        }
    }

    private sealed class SplitBody(string text) : MemoryStream(Encoding.UTF8.GetBytes(text))
    {
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default) =>
            base.ReadAsync(buffer[..Math.Min(3, buffer.Length)], ct);
    }

    internal sealed partial class Job(ServiceFixture fixture, int id, JObject data, CancellationToken ct)
    {
        private void Notify(string name, object? value) => fixture.Send(new { id, notify = name, value });

        private async Task<JObject> Ask(string name, object? args, CancellationToken token = default, Action<JObject>? events = null)
        {
            int key = Interlocked.Increment(ref fixture.next);
            var pending = new TaskCompletionSource<JObject>(TaskCreationOptions.RunContinuationsAsynchronously);
            fixture.replies[key] = pending;
            if (events != null) fixture.callbacks[key] = events;
            using var cancelled = token.Register(() => fixture.Send(new { id, cancel = key }));
            try
            {
                fixture.Send(new { id, call = name, key, args });
                if (token.IsCancellationRequested) fixture.Send(new { id, cancel = key });
                var result = await pending.Task;
                if (result.Text("error") is { } error) throw new DeskError(error, result.Text("code"), details: result.Child("details"));
                return result;
            }
            finally { fixture.replies.TryRemove(key, out _); fixture.callbacks.TryRemove(key, out _); }
        }

        private async Task<JObject> Provider(Turn turn)
        {
            var reply = await Ask("execute", new { run = turn.Run, files = turn.Files }, turn.Cancellation);
            foreach (var entry in reply.Strings("observed")) turn.ObservedTools.Add(entry);
            foreach (var item in reply.Rows("events"))
            {
                switch (item.Text("name"))
                {
                    case "onSpawn": turn.OnSpawn?.Invoke(item.Int("value")); break;
                    case "onSession": turn.OnSession?.Invoke(item.Str("value")); break;
                    case "onActivity": turn.OnActivity?.Invoke(item.Child("value")!); break;
                    case "onProgress": turn.OnProgress?.Invoke(item.Str("value")); break;
                    case "onSkill": turn.OnSkill?.Invoke(item.Child("value")!); break;
                    case "onUsage": turn.OnUsage?.Invoke(item.Child("value")!); break;
                    case "onContext": turn.OnContext?.Invoke(item.Child("value")!); break;
                    case "onOutput": turn.OnOutput?.Invoke(item.Child("value")!); break;
                }
            }
            return reply.Child("value") ?? new();
        }

        private async Task Check(string folder, string root, JObject files, CancellationToken token, string[] storage, string? group)
        {
            await Ask("verifyBoundary", new { folder, root, files, storage, group }, token);
        }

        private async Task<JObject> Command(string folder, string[] argv, CancellationToken token, string? group, string? temporaryDirectory) =>
            (await Ask("runCommand", new { folder, argv, group, temporaryDirectory }, token)).Child("value")!;

        partial void OptionalFixture(string method, ref Task<object?>? result);

        public async Task<object?> Execute(string method)
        {
            if (method.StartsWith("optional.", StringComparison.Ordinal))
            {
                Task<object?>? result = null;
                OptionalFixture(method, ref result);
                return result != null ? await result : throw new MissingMethodException(method);
            }
            if (method.StartsWith("files.", StringComparison.Ordinal)) return await Files(method);
            if (method == "usage.cache") return await Weekly();
            if (method == "usage.record") return Recorder();
            if (method == "execution.schedule") return await ScheduleJobs();
            if (method == "protocol.bind") return await BindPorts();
            if (method == "protocol.drain") return await Drain();
            if (method == "protocol.process") return await Owned();
            if (method == "api.body")
            {
                var request = new Microsoft.AspNetCore.Http.DefaultHttpContext().Request;
                request.ContentType = data.Str("type");
                using var split = new SplitBody(data.Str("source"));
                request.Body = split;
                return await Server.ReadJson(request, data.Int("limit"), "요청이 너무 커요.");
            }
            if (method == "build.keepsExternal")
                return await SubmissionScope.KeepsExternal(data.Str("dir"), data["before"], data["external"], data["current"], data["proposal"], ct);
            if (method == "build.recheckLifecycle") return await RecheckLifecycle();
            if (method == "build.probe")
            {
                var (prepared, _, read) = await TestCounts.Prepare(data.Strings("argv").ToArray(), data.Str("cwd"), data.Str("dir"));
                return new { argv = prepared, tests = read == null ? null : await read() };
            }
            if (method == "build.probedRun")
            {
                var (output, tests) = await TestCounts.Run(data.Strings("argv").ToArray(), data.Str("cwd"), data.Str("dir"),
                    async command => (JObject)(await Call("run", command, ct))!);
                return new { result = output, tests };
            }
            if (method == "connector.available") return Services.ConfiguredConnector() != null;
            if (method == "snapshot.read")
            {
                string git = data.Flag("missing") ? Path.Join(AppContext.BaseDirectory, "missing-git-reader") : "git";
                await using var reader = new Desks.Snapshot.GitBaseline(data.Str("folder"), git);
                return await reader.Read(data.Str("spec"), ct) is Desks.Snapshot.Baseline.Missing;
            }
            if (method == "snapshot.begin") return await Changes.Begin(data.Str("folder"), ct);
            if (method == "snapshot.review") return await Changes.ProjectReview(data.Str("folder"), ct);
            if (method == "snapshot.end")
            {
                string? previous = Environment.GetEnvironmentVariable("GIT_TRACE2_EVENT");
                try
                {
                    if (data.Text("trace") is string trace) Environment.SetEnvironmentVariable("GIT_TRACE2_EVENT", trace);
                    return await Changes.End(data.Child("start")!.ToObject<ChangeStart>()!, data.Flag("batch"));
                }
                finally { Environment.SetEnvironmentVariable("GIT_TRACE2_EVENT", previous); }
            }
            if (method.StartsWith("cli.", StringComparison.Ordinal)) return await Cli(method);
            if (method == "provider.update")
            {
                return await Updates.Check(ct,
                    async (provider, refresh, signal) => (await Ask("find", new { provider, refresh }, signal)).Strings("value").ToArray(),
                    async (command, timeout, signal) =>
                    {
                        var row = await Ask("run", new { command, timeout }, signal);
                        if (row.Flag("killed")) throw new TimeoutException();
                        return new ProcessOutput(row.Int("exitCode"), row.Str("stdout"), row.Str("stderr"));
                    });
            }
            if (method == "provider.week") return await Limits.ForCommand(data.Str("provider"), data.Strings("command").ToArray(), ct);
            if (method == "provider.images")
            {
                var images = new ProviderImages(data.Text("dir"));
                foreach (var item in data.Rows("items")) images.Add(item);
                return await images.Attach(data.Child("result")!, data.Text("thread"), data.Str("language"));
            }
            if (method == "pdf") return await AttachmentContent.Pdf(AttachmentContent.Bytes(data["bytes"]),
                async _ => (await Call("extract", null, ct)).StringValue());
            if (method == "contentBlocks") return await AttachmentContent.Blocks(data.ArrayOf("files"), data.Str("provider"),
                bytes => AttachmentContent.Extract(bytes, data.Text("temporaryRoot")));
            if (method is "inventory" or "suggest")
            {
                var catalog = new Inventory(data.Str("language", "ko"), async (provider, language, signal) =>
                    (await Ask("find", new { provider, language }, signal)).Strings("value").ToArray());
                return method == "inventory" ? await catalog.Read(data.Str("folder"), ct) :
                    await catalog.Suggestions(data.Str("provider"), data.Str("folder"), ct);
            }
            if (method == "timer")
            {
                if (fixture.timers.TryRemove(data.Str("key"), out var tick)) await tick();
                return true;
            }
            if (method == "server") return await Start();
            if (method == "sandbox.command")
                return await Sandbox.Execute(data.Str("folder"), data.Strings("argv").ToArray(), ct, data.Text("processGroup"),
                    data.Text("temporaryDirectory"), data.Flag("command") ? data.Strings("command").ToArray() : null,
                    data.Int("timeoutMs", 60000), pid => Notify("onSpawn", pid));
            if (method == "sandbox.check")
            {
                await Sandbox.Check(data.Str("folder"), data.Strings("paths").ToArray(), ct, data.Text("processGroup"));
                return true;
            }
            if (method == "process.retire")
            {
                Store.RetireProcesses(data.Str("group"));
                return true;
            }
            if (method.StartsWith("merge.", StringComparison.Ordinal)) return await Merge(method);
            if (method == "repo.options") return await Repositories.Options(data.Str("folder"), ct);
            if (method == "repo.verify") return RepositoryIdentity.Verify(data.Child("repo"), data.Str("language", "ko"));
            using var store = new Store(data.Str("file"), claimOwnership: false);
            VerifyBoundary check = data.Flag("check") ? Check : Sandbox.Verify;
            RunCommand command = data.Flag("command") ? Command : Sandbox.Run;
            string dir = data.Str("dir"), runId = data.Str("runId");
            switch (method)
            {
                case "requests.write":
                    var requests = new ExternalRequests(store, Connector(), Schedule, () => { }, (_, _) => false);
                    return await requests.Write(data.Str("method"), data.Child("input")!);
                case "notebook.export": return await NotebookMarkdown.Export(store, data.Child("input")!, data.Str("origin"), ct: ct);
                case "repo.create": return await Repositories.Create(store, data.Child("input")!, ct);
                case "repo.connect": return await Repositories.Connect(store, data.Child("input")!, ct);
                case "build.execute":
                    var turn = new Turn(data.Child("run")!, ct)
                    {
                        Files = data.ArrayOf("files"), OnProgress = value => Notify("onProgress", value),
                        OnActivity = value => Notify("onActivity", value), OnSkill = value => Notify("onSkill", value),
                        OnUsage = value => Notify("onUsage", value), OnContext = value => Notify("onContext", value)
                    };
                    Action<string>? before = data.Flag("beforeWrite")
                        ? key => Ask("beforeWrite", key, ct).GetAwaiter().GetResult() : null;
                    return await new BuildRunner(store, turn, new(Provider, check, command, before), dir).Execute();
                case "build.cancelled": return await IntentRecovery.CancelledFiles(store, runId, dir, ct);
                case "build.recheck": return await BuildRunner.Recheck(store, runId, data.Int("unit"), data.Str("criterion"), dir, check, command, ct);
                default: throw new ArgumentException(method);
            }
        }
    }
}
