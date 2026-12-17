using System.Collections.Concurrent;
using Desks;
using Newtonsoft.Json.Linq;
using static Desks.Documents;

internal sealed partial class ServiceFixture
{
    private readonly ConcurrentDictionary<string, Func<Task>> timers = [];
    private sealed class CancelTimer(Action clear) : IDisposable { public void Dispose() => clear(); }

    internal sealed partial class Job
    {
        private IDisposable Schedule(int ms, Func<Task> tick)
        {
            string key = Uid();
            fixture.timers[key] = tick;
            Notify("schedule", new { key, ms });
            return new CancelTimer(() => { if (fixture.timers.TryRemove(key, out _)) Notify("unschedule", key); });
        }

        private RequestConnector? Connector()
        {
            if (data.Child("connector") is not { } options) return null;
            return new RequestConnector(options.Str("connectionId"), options.Flag("requiresComment"), options.Flag("download"),
                async (method, input) =>
                {
                    var response = await Ask("connector", new { method, input });
                    if (method == "downloadAttachment" && response.Text("bytes") is string bytes)
                        response["value"] = Convert.FromBase64String(bytes);
                    return response;
                });
        }
    }
}
