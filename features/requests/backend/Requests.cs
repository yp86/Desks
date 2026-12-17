using static Desks.ConnectorRules;

namespace Desks;

internal delegate IDisposable SchedulePoll(int milliseconds, Func<Task> tick);

internal sealed partial class ExternalRequests(Store store, RequestConnector? connector, SchedulePoll schedule,
    Action changed, Func<JObject, string?, bool> analyze)
{
    private readonly object gate = new();
    private bool stopped;

    internal async Task<JObject?> Command(string action, JObject data)
    {
        string project = data.Str("projectId");
        JObject? result = action switch
        {
            "requestState" => State(project),
            "listRequestInboxes" => await List(project),
            "configureRequests" => await Configure(data),
            "disconnectRequests" => Disconnect(data),
            "refreshRequests" => await Refresh(project),
            "requestDetail" => await Detail(data),
            "acceptRequest" => await Accept(data),
            "requestRecord" => Record(data),
            "requestShare" => ShareState(data),
            "saveRequestDraft" => SaveDraft(data),
            "publishRequest" => await Publish(data),
            "checkRequestPublication" => await CheckPublication(data),
            "rejectRequest" => await Close(data, "reject"),
            "completeRequest" => await Close(data, "complete"),
            "resendRequestClosure" => await ResendClosure(data),
            _ => null
        };
        if (result != null && action is not ("requestState" or "listRequestInboxes" or "requestDetail" or "requestRecord" or "requestShare"))
            changed();
        return result;
    }

    private void Connected(string? connection)
    {
        if (connector == null || connector.ConnectionId != connection) throw Error("connection_unavailable");
    }

    private async Task<T> Call<T>(string method, JObject? input, Func<JToken?, T> parse)
    {
        string fallback = method is "setStatus" or "publishReply" ? "outcome_unknown" : "temporary_failure";
        JObject response;
        try { response = await connector!.Invoke(method, input) ?? throw new InvalidDataException(); }
        catch (Exception) { throw Error(fallback); }
        return Project(response, parse, fallback);
    }

    private JObject State(string project)
    {
        lock (gate)
        {
            var settings = store.RequestSettings(project);
            bool configured = connector != null && settings.Text("connectionId") == connector.ConnectionId;
            var links = store.LinkedTasks(project, settings.Text("connectionId"), settings.Text("scopeId"))
                .ToDictionary(row => row.Str("requestId"), row => row["taskId"]);
            var requests = store.RequestSummaries(project);
            foreach (var row in requests.OfType<JObject>())
                row["taskId"] = links.GetValueOrDefault(row.Child("source").Str("requestId"));
            return Obj(new { installed = connector != null, configured, connectionId = connector?.ConnectionId, settings, requests });
        }
    }

    private JObject Settings(string project)
    {
        var settings = store.RequestSettings(project) ?? throw Error("unconfigured");
        Connected(settings.Text("connectionId"));
        return settings;
    }

    private JObject Record(JObject data) =>
        store.RequestRecord(Id(data, "projectId"), Id(data, "taskId")) ?? throw Error("not_found");

    private JObject Target(JObject data)
    {
        if (data.ContainsKey("taskId"))
        {
            if (data.ContainsKey("source") || data.ContainsKey("connectionId")) throw Error("invalid_selection");
            var link = Record(data);
            return link.Assign(new { source = link.Pick("scopeId", "requestId"), linked = true });
        }
        string project = Id(data, "projectId"), connection = Id(data, "connectionId");
        var source = Obj(new { scopeId = Id(data["source"], "scopeId"), requestId = Id(data["source"], "requestId") });
        if (store.RequestLink(project, connection, source) is { } existing)
            return existing.Assign(new { source, linked = true });
        var settings = Settings(project);
        if (connection != settings.Text("connectionId")) throw Error("connection_unavailable");
        if (settings.Text("scopeId") != source.Text("scopeId") || !Visible(project, source)) throw Error("invalid_selection");
        return settings.Assign(new { source });
    }

    private bool Visible(string project, JObject source) =>
        store.RequestSummaries(project).Any(r => r.Child("source").Text("requestId") == source.Text("requestId"));

    private void Current(JObject target)
    {
        string project = target.Str("projectId");
        Connected(target.Text("connectionId"));
        if (target.Flag("linked"))
        {
            Settings(project);
            if (store.RequestRecord(project, target.Str("taskId")) == null) throw Error("not_found");
        }
        else
        {
            if (store.RequestSettings(project).Text("revision") != target.Text("revision")) throw Error("selection_changed");
            if (!Visible(project, target.Child("source")!)) throw Error("invalid_selection");
        }
    }

    private Task<JObject> ReadDetail(JObject target) =>
        Call("getRequest", target.Pick("source", "statusFieldId"), row => ConnectorRules.Detail(row, target.Child("source")!));

    private Task<JObject> Latest(JObject target)
    {
        Current(target);
        return ReadDetail(target);
    }

    private Task<JArray> Inboxes() => Call("listInboxes", null, ConnectorRules.Inboxes);
    private async Task<JObject> List(string project)
    {
        store.RequestSettings(project);
        if (connector == null) throw Error("unconfigured");
        return Obj(new { connectionId = connector.ConnectionId, inboxes = await Inboxes() });
    }

    private static JObject? FieldAt(JArray rows, JObject target) =>
        rows.FirstOrDefault(r => r.Text("scopeId") == target.Text("scopeId") && r.Text("inboxId") == target.Text("inboxId"))
            .Rows("statusFields").FirstOrDefault(f => f.Text("id") == target.Text("statusFieldId") && f.Flag("writable"));

    private async Task<JObject> Configure(JObject data)
    {
        string project = data.Str("projectId");
        if (data.ContainsKey("pollIntervalSeconds"))
        {
            double seconds = data.Number("pollIntervalSeconds");
            if (seconds < 1 || seconds > 3600 || !double.IsInteger(seconds)) throw Error("invalid_poll_interval");
            data["pollIntervalSeconds"] = (int)seconds;
            if (data.Pick("connectionId", "scopeId", "inboxId", "statusFieldId").Count == 0)
                lock (gate) return Watch(store.SaveRequestSettings(Settings(project).Assign(data.Pick("pollIntervalSeconds"))));
        }
        Connected(data.Text("connectionId"));
        var revision = store.RequestSettings(project).Text("revision");
        var rows = await Inboxes();
        lock (gate)
        {
            if (store.RequestSettings(project).Text("revision") != revision) throw Error("selection_changed");
            if (FieldAt(rows, data) == null) throw Error("invalid_selection");
            return Watch(store.SaveRequestSettings(data));
        }
    }

    private JObject Disconnect(JObject data)
    {
        lock (gate)
        {
            string project = data.Str("projectId");
            if (store.RequestSettings(project) is not { } settings) return State(project);
            if (settings.Text("revision") != data.Text("revision")) throw Error("selection_changed");
            Remove(project, () => { store.ClearRequestSettings(project); return true; });
            return State(project);
        }
    }

    internal T Remove<T>(string project, Func<T> remove)
    {
        lock (gate)
        {
            if (publishing.Any(key => key.Project == project)) throw Error("publication_busy");
            T removed = remove();
            Cancel(project);
            return removed;
        }
    }
}
