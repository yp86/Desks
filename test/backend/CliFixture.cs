using System.Collections.Concurrent;
using Desks;
using Newtonsoft.Json.Linq;
using static Desks.Documents;

internal sealed partial class ServiceFixture
{
    private readonly ConcurrentDictionary<string, Steer> controls = [];
    private readonly ConcurrentDictionary<string, Task> deliveries = [];

    internal sealed partial class Job
    {
        private async Task<object?> Cli(string method)
        {
            string key = data.Str("key");
            if (method == "cli.received")
            {
                if (!fixture.deliveries.TryRemove(key, out var delivery)) throw new InvalidOperationException(key);
                await delivery;
                return true;
            }
            if (method == "cli.steer")
            {
                if (!fixture.controls.TryGetValue(key, out var send)) throw new DeskError("현재 실행에 전달할 수 없어요.");
                var receipt = await send(data.Str("text"), data.ArrayOf("files"), data.Str("entryId"));
                if (receipt == null) return null;
                string token = Uid();
                fixture.deliveries[token] = receipt;
                return token;
            }

            var input = data.Child("input")!;
            var hooks = data.Strings("hooks").ToHashSet();
            string[]? command = input["command"] is JArray ? input.Strings("command").ToArray() : null;
            if (command == null && !data.Flag("live")) throw new InvalidOperationException("Live providers are disabled.");
            Action<JObject>? Report(string name) => hooks.Contains(name) ? row => Notify(name, row) : null;
            var usage = Report("onUsage");
            if (method == "cli.classify") return await ProviderRunner.Classify(input, ct, usage, command);
            if (method == "cli.summarize") return await ProviderRunner.Summarize(input, ct, usage, command);
            if (method == "cli.query")
            {
                var tools = new ToolSet();
                foreach (string name in data.Strings("tools"))
                    tools.Add(name, name, new { }, [], async row => (await Call("tool", new { name, row }, ct)) as JObject ?? new());
                return await ProviderRunner.Query(input, tools, ct, usage, command);
            }
            JToken? Sync(string name, object? args) => Call(name, args, ct).GetAwaiter().GetResult();
            var turn = new Turn(input.Child("run")!, ct)
            {
                Snapshot = input.Child("snapshot") ?? new(), Files = input.ArrayOf("files"),
                RestoreFiles = hooks.Contains("restoreFiles") ? () => (JArray)Sync("restoreFiles", null)! : null,
                OnSpawn = hooks.Contains("onSpawn") ? pid => Sync("onSpawn", pid) : null,
                OnSession = hooks.Contains("onSession") ? session => Sync("onSession", session) : null,
                OnPromptAccepted = hooks.Contains("onPromptAccepted") ? () => Sync("onPromptAccepted", null) : null,
                OnRetry = hooks.Contains("onRetry") ? notice => Notify("onRetry", notice) : null,
                OnActivity = Report("onActivity"), OnProgress = hooks.Contains("onProgress") ? text => Notify("onProgress", text) : null,
                OnSkill = Report("onSkill"), OnContext = Report("onContext"), OnUsage = usage, OnOutput = Report("onOutput"),
                OnControl = hooks.Contains("onControl") ? handler =>
                {
                    if (handler == null) fixture.controls.TryRemove(key, out _);
                    else fixture.controls[key] = handler;
                    Notify("onControl", handler != null);
                } : null
            };
            using var local = new Store(":memory:");
            void Books(ToolSet tools, Func<JArray> refs)
            {
                if (!hooks.Contains("notebookTools"))
                {
                    if (refs().Count > 0) ReferenceTools.Books(tools, refs, local.ListReferenceEntries, local.ReadReferenceEntry);
                    return;
                }
                if (Sync("notebookTools", refs()) is not JArray { Count: > 0 }) return;
                JObject Access(string name, JArray list, JObject row) => (JObject)Sync("access", new { name, list, row })!;
                ReferenceTools.Books(tools, refs, (list, row) => Access("notebook_list", list, row), (list, row) => Access("notebook_read", list, row));
            }
            var access = new NotebookAccess(hooks.Contains("readArtifacts") ? entry => Sync("readArtifacts", entry) as JObject : null,
                hooks.Contains("readNotebookReferences") ? entries => Sync("readNotebookReferences", entries)!.OfType<JObject>().ToList() : null, Books);
            try
            {
                if (method == "cli.codex") return await new CodexTurn(turn).Run(command!, input.Str("prompt"));
                return await ProviderRunner.Execute(turn, command, access, input.Text("temporaryDirectory"));
            }
            finally
            {
                fixture.controls.TryRemove(key, out _);
                Notify("observed", turn.ObservedTools);
            }
        }
    }
}
