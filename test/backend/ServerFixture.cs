using Desks;
using Newtonsoft.Json.Linq;
using static Desks.Documents;

internal sealed partial class ServiceFixture
{
    internal sealed partial class Job
    {
        private async Task<JToken?> Call(string name, object? args, CancellationToken signal, Action<JObject>? events = null) =>
            (await Ask(name, args, signal, events))["value"];

        private async Task<Task?> Steer(string key, string text, JArray files, string entryId, CancellationToken signal)
        {
            var reply = await Ask("steer", new { key, text, files, entryId }, signal);
            return reply.Text("receipt") is { } receipt ? Ask("received", receipt, signal) : null;
        }

        private void Event(Turn turn, JObject item)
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
                case "onRetry": turn.OnRetry?.Invoke(item.Text("value")); break;
                case "onPromptAccepted": turn.OnPromptAccepted?.Invoke(); break;
                case "onControl":
                    turn.OnControl?.Invoke(item.Text("value") is { } key ?
                        (text, files, entry) => Steer(key, text, files, entry, turn.Cancellation) : null);
                    break;
            }
        }

        private async Task<JObject> ExecuteLive(Turn turn)
        {
            var reply = await Ask("execute", new
            {
                run = turn.Run, snapshot = turn.Snapshot, files = turn.Files,
                control = turn.OnControl != null, accept = turn.OnPromptAccepted != null,
                restore = turn.RestoreFiles != null && turn.Run.Flag("sessionId") ? turn.RestoreFiles() : null
            }, turn.Cancellation, item => Event(turn, item));
            foreach (var entry in reply.Strings("observed")) turn.ObservedTools.Add(entry);
            return reply.Child("value") ?? new();
        }

        private async Task<JObject> BuildLive(Store store, Turn turn, ExecuteTurn execute)
        {
            var args = new { run = turn.Run, files = turn.RestoreFiles?.Invoke(), dir = store.BuildDir };
            return (JObject)(await Call("runBuild", args, turn.Cancellation, item => Event(turn, item)))!;
        }

        private async Task<JObject> ClassifyLive(JObject input, CancellationToken signal, Action<JObject> usage)
        {
            var value = await Call("classify", input, signal, item => usage(item.Child("value")!));
            return value as JObject ?? Obj(new { purpose = value });
        }

        private async Task<object?> Start()
        {
            var services = data.Flag("liveProviders") ? Services.Local() with { Prepare = null, Connector = null } : new Services();
            if (data.Child("commands") is { } commands)
            {
                string[] Command(JObject run) => commands[run.Str("provider")] is JArray { Count: > 0 } command ?
                    command.Values<string>().OfType<string>().ToArray() : throw new DeskError("Missing fixture command");
                services = services with
                {
                    Execute = request => ProviderRunner.Execute(request, Command(request.Run)),
                    Classify = (input, token, usage) => ProviderRunner.Classify(input, token, usage, Command(input.Child("run")!))
                };
            }
            bool Has(string name) => data.Strings("hooks").Contains(name);
            services = services with { Connector = Connector() };
            if (Has("requestClock")) services = services with { Schedule = Schedule };
            if (Has("prepareProviders")) services = services with
            {
                Prepare = async signal => await Call("prepareProviders", null, signal) as JArray ?? []
            };
            if (Has("probe")) services = services with { Probe = async signal => (JObject)(await Call("probe", null, signal))! };
            if (Has("usage")) services = services with { Usage = (provider, signal) => Call("usage", provider, signal) };
            if (Has("execute")) services = services with { Execute = ExecuteLive };
            if (Has("classify")) services = services with { Classify = ClassifyLive };
            if (Has("summarize")) services = services with
            {
                Summarize = async (input, signal, usage) => await Call("summarize", input, signal,
                    item => usage(item.Child("value")!)) as JObject ?? new()
            };
            if (Has("runBuild")) services = services with { Build = BuildLive };
            if (Has("mergeRun")) services = services with
            {
                MergeRun = async (input, signal, update) => (JObject)(await Call("mergeRun", input, signal,
                    item => update(item.ArrayOf("value")).GetAwaiter().GetResult()))!
            };
            if (Has("mergeRecommend")) services = services with
            {
                MergeRecommend = async (input, signal, usage) => (JObject)(await Call("mergeRecommend", input, signal,
                    item => usage(item.Child("value")!)))!
            };
            if (Has("openMarkdown")) services = services with { OpenMarkdown = (app, args) => Ask("openMarkdown", new { app, args }, ct) };
            if (Has("runExecutable")) services = services with { RunExecutable = path => Ask("runExecutable", path, ct) };
            if (Has("reveal")) services = services with { Reveal = (path, select) => Ask("reveal", new { path, select }, ct) };
            if (Has("inventory")) services = services with
            {
                Inventory = async (folder, language, signal) => (JObject)(await Call("inventory", new { folder, language }, signal))!
            };
            if (Has("skillSuggestions")) services = services with
            {
                Suggest = async (provider, folder, language, signal) => (await Call("skillSuggestions", new { provider, folder, language }, signal))!
            };
            if (Has("picker")) services = services with
            {
                Picker = async (language, folder, export) => (await Call("picker", new { language, folder, export }, ct)).StringValue()
            };
            await using var server = new Server(Desks.Program.FindRoot(), data.Str("dbPath"), data.Text("windowsUiLanguage"), services);
            try { await server.Run(data.Int("port"), url => Notify("ready", new { url, language = server.Language }), ct); }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
            return true;
        }
    }
}
