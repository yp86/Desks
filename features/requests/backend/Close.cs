using static Desks.ConnectorRules;

namespace Desks;

internal sealed partial class ExternalRequests
{
    private const string DoneComment = "[AI 응답] 작업이 완료되었습니다\n작업이 완료되었어도 배포되기 전까지는 적용되지 않습니다.";
    private readonly HashSet<string> closing = [];

    private bool SettleClose(JObject t, JObject p)
    {
        string task = t.Str("taskId");
        var link = store.RequestRecord(t.Str("projectId"), task);
        var operations = p.Child("operations");
        if (p.Text("id") != link.Text("closePublicationId") || operations.Child("status").Text("state") != "succeeded")
            return false;
        return store.FinishRequestClose(task, p.Str("id"), link.Str("closeKind"), operations.Child("reply").Str("value"));
    }

    private async Task<string> StatusOption(JObject target, string label, string missing)
    {
        var found = FieldAt(await Inboxes(), target).Rows("options").Where(o => o.Str("label").Trim() == label).ToList();
        return found.Count == 1 ? found[0].Str("id") : throw Error(missing);
    }

    private async Task<JObject> Close(JObject data, string kind)
    {
        var t = Target(data);
        bool reject = kind == "reject";
        string text = (reject ? data.Str("reason") : data["comment"].Missing() ? DoneComment : data.Str("comment")).Trim();
        if (!t.Flag("linked")) throw Error("invalid_selection");
        if (text.Length == 0) throw Error(reject ? "reason_required" : "comment_required");
        string taskId = t.Str("taskId"), projectId = t.Str("projectId");
        lock (gate) if (!closing.Add(taskId)) throw Error("publication_busy");
        try
        {
            Current(t);
            string optionId = reject ? await StatusOption(t, "막힘", "blocked_option_missing")
                : await StatusOption(t, "완료", "done_option_missing");
            var detail = await Latest(t);
            string confirmationId = Uid();
            if (store.RequestPublicationBlock(t) is string blocked) throw Error(blocked);
            store.BeginRequestClose(t, confirmationId, kind, text, data.ArrayOf("cancelHeld"));
            JObject result;
            try
            {
                result = await Publish(Obj(new { projectId, taskId, confirmationId, expectedVersion = detail["version"],
                    selection = new { optionId, body = text } }), keepDraft: true);
            }
            catch
            {
                if (store.RequestPublications(t, confirmationId).Count == 0) store.ClearRequestClose(taskId, confirmationId);
                throw;
            }
            var publication = result.Child("publication")!;
            var status = publication.Child("operations").Child("status");
            if (status.Text("state") == "failed") throw Error(status.Str("code", "rejected"));
            return result.Assign(new { completed = SettleClose(t, publication) });
        }
        finally { lock (gate) closing.Remove(taskId); }
    }

    private async Task<JObject> ResendClosure(JObject data)
    {
        var t = Target(data);
        string projectId = t.Str("projectId"), taskId = t.Str("taskId");
        var closure = t.Flag("linked") ? store.RequestClosure(projectId, taskId) : null;
        if (!closure.Flag("statusDone") || closure.Flag("delivered")) throw Error("invalid_selection");
        var detail = await Latest(t);
        return await Publish(Obj(new { projectId, taskId, confirmationId = Uid(), expectedVersion = detail["version"],
            selection = new { body = closure.Str("text") } }), keepDraft: true);
    }

    private static string? PublicationError(JObject publication) =>
        publication.Child("operations")!.Values().FirstOrDefault(row => row.Text("state") != "succeeded").Text("code");

    internal void Began(string taskId)
    {
        lock (gate)
        {
            if (stopped || closing.Contains(taskId) || store.TaskProject(taskId).Text("projectId") is not string projectId ||
                store.RequestRecord(projectId, taskId) == null) return;
            _ = Track(SyncProgress(projectId, taskId));
        }
    }

    private async Task SyncProgress(string projectId, string taskId)
    {
        try
        {
            var t = Target(Obj(new { projectId, taskId }));
            var detail = await Latest(t);
            if (detail.Child("status").Str("label").Trim() != "시작 전") return;
            string optionId = await StatusOption(t, "진행 중", "progress_option_missing");
            var result = await Publish(Obj(new { projectId, taskId, confirmationId = Uid(), expectedVersion = detail["version"],
                selection = new { optionId } }), keepDraft: true);
            if (PublicationError(result.Child("publication")!) is string code) store.NoteRequestSync(taskId, Error(code).Message);
        }
        catch (Exception e)
        {
            if (e is not DeskError { Code: "unconfigured" or "connection_unavailable" } && store.RequestRecord(projectId, taskId) != null)
                store.NoteRequestSync(taskId, e.Message);
        }
        changed();
    }
}
