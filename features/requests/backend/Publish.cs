using static Desks.ConnectorRules;

namespace Desks;

internal sealed partial class ExternalRequests
{
    private readonly HashSet<(string Project, string Connection, string Scope, string Request)> publishing = [];

    private async Task<JObject> Exclusive(JObject target, Func<Task<JObject>> work)
    {
        var source = target.Child("source");
        var key = (target.Str("projectId"), target.Str("connectionId"), source.Str("scopeId"), source.Str("requestId"));
        lock (gate)
        {
            if (stopped) throw Error("selection_changed");
            if (!publishing.Add(key)) throw Error("publication_busy");
        }
        try { return await work(); }
        finally { lock (gate) publishing.Remove(key); }
    }

    private JObject ShareState(JObject data)
    {
        var t = Target(data);
        return Obj(new
        {
            draft = store.RequestDraft(t), publications = store.RequestPublications(t),
            closure = t.Flag("linked") ? store.RequestClosure(t.Str("projectId"), t.Str("taskId")) : null
        });
    }

    private JObject SaveDraft(JObject data)
    {
        var t = Target(data);
        if (!data["optionId"].Missing() && (!t.Flag("linked") || !IsId(data.Text("optionId")))) throw Error("invalid_selection");
        if (data.ContainsKey("body") && data.Text("body") == null) throw Error("invalid_selection");
        return store.SaveRequestDraft(t, data.Pick("optionId", "body"));
    }

    private async Task ValidateOption(JObject t, string optionId)
    {
        if (!t.Flag("linked") || !IsId(optionId)) throw Error("invalid_selection");
        if (!FieldAt(await Inboxes(), t).Rows("options").Any(o => o.Text("id") == optionId))
            throw Error("invalid_selection");
        Current(t);
    }

    private Task<JObject> Send(JObject t, string kind, string value, string version, string publishKey)
    {
        var input = Obj(new { source = t["source"], expectedVersion = version, publishKey });
        if (kind == "status") input.Assign(new { statusFieldId = t["statusFieldId"], optionId = value });
        else input["body"] = value;
        return Call(kind == "status" ? "setStatus" : "publishReply", input, receipt =>
        {
            if (receipt is not JObject row || row["replayed"]?.Type != JTokenType.Boolean) throw new InvalidDataException();
            if (kind == "status") return row.Pick("replayed");
            Valid(IsId(row.Text("replyId")));
            return row.Pick("replayed", "replyId");
        });
    }

    internal async Task<JObject> Write(string method, JObject data)
    {
        var target = Target(data);
        Current(target);
        string version = Id(data, "expectedVersion"), key = Id(data, "publishKey");
        if (method == "setStatus")
        {
            string option = Id(data, "optionId");
            await ValidateOption(target, option);
            return await Send(target, "status", option, version, key);
        }
        if (method != "publishReply") throw Error("invalid_selection");
        return await Send(target, "reply", Id(data, "body"), version, key);
    }

    private JObject Result(JObject t, string id, JObject? detail) =>
        Obj(new { publication = store.RequestPublications(t, id).Single(), detail });

    private async Task<(JObject? Detail, string? Code)> ReadForPublication(JObject t, string id)
    {
        JObject? detail;
        string? code = null;
        try { detail = await Latest(t); Current(t); }
        catch (DeskError e) when (Known(e.Code)) { detail = null; code = e.Code; }
        store.NoteDetail(id, code);
        return (detail, code);
    }

    // Persist the sending state before crossing the connector boundary. Retry or
    // explicit recovery uses exactly the stored version, value and publication key.
    private async Task<string?> Dispatch(JObject t, JObject p, string kind, string version, bool recovering = false)
    {
        var op = p.Child("operations").Child(kind)!;
        string id = p.Str("id");
        store.StartRequestOperation(id, kind, version);
        bool retried = op.Int("retries") > 0;
        while (true)
        {
            JObject receipt;
            try
            {
                receipt = await Send(t.With(p.Pick("statusFieldId")), kind, op.Str("value"),
                    op.Str("expectedVersion", version), op.Str("publishKey"));
            }
            catch (DeskError e) when (Known(e.Code))
            {
                string action = Publication.FailureAction(e.Code, retried, recovering);
                if (action == "retry")
                {
                    store.MarkRetried(id, kind);
                    retried = true;
                    continue;
                }
                store.FinishRequestOperation(id, kind, action, e.Code);
                return e.Code;
            }
            store.FinishRequestOperation(id, kind, "succeeded", null, receipt);
            return null;
        }
    }

    private async Task<JObject> AfterWrite(JObject t, JObject p, string kind, string? code, bool recovering, Action? checkCurrent)
    {
        string id = p.Str("id");
        var ops = p.Child("operations");
        bool followup = kind == "status" && ops.Flag("reply");
        JObject? detail = null;
        if (code == "stale_version" || (code == null && (recovering || followup)))
        {
            var read = await ReadForPublication(t, id);
            detail = read.Detail;
            if (followup && code == null)
            {
                if (read.Code != null) code = read.Code;
                else if (detail.Child("status").Text("id") != ops.Child("status").Text("value") ||
                    Publication.Baseline(detail!) != p.Text("baseline")) code = "stale_version";
            }
        }
        if (followup)
        {
            if (code != null) store.FinishRequestOperation(id, "reply", "pending", code);
            else
            {
                checkCurrent?.Invoke();
                if (await Dispatch(t, p, "reply", detail.Str("version")) == "stale_version")
                    detail = (await ReadForPublication(t, id)).Detail;
            }
        }
        return Result(t, id, detail);
    }

    private async Task<JObject> Publish(JObject data, Action? checkCurrent = null, bool keepDraft = false)
    {
        var t = Target(data);
        string id = Id(data, "confirmationId"), version = Id(data, "expectedVersion");
        var selection = Publication.Selection(data.Child("selection"));
        if (selection.Flag("status") && !t.Flag("linked")) throw Error("invalid_selection");
        var existing = store.RequestPublications(t, id).FirstOrDefault();
        var ops = existing.Child("operations");
        var status = ops.Child("status");
        var reply = ops.Child("reply");
        if (existing != null)
        {
            if (existing.Text("baseVersion") != version || status.Text("value") != selection.Text("status") ||
                reply.Text("value") != selection.Text("reply")) throw Error("confirmation_changed");
            if (checkCurrent == null || status == null || status.Flag("code") ||
                status.Text("state") is not ("pending" or "succeeded") || reply.Text("state") != "pending" || reply.Flag("code"))
                return Obj(new { publication = existing, detail = (JObject?)null });
        }

        return await Exclusive(t, async () =>
        {
            Current(t);
            if (store.RequestPublicationBlock(t) is string blocked) throw Error(blocked);
            if (existing == null) store.CreateRequestPublication(t, id, version, selection, checkCurrent == null && !keepDraft);
            var p = store.RequestPublications(t, id).Single();
            string kind = selection.Flag("status") ? "status" : "reply";
            if (status.Text("state") == "succeeded") return await AfterWrite(t, p, "status", null, false, checkCurrent);
            var (detail, code) = await ReadForPublication(t, id);
            if (detail != null && detail.Text("version") != version || checkCurrent != null && detail.Flag("status"))
                code = "stale_version";
            if (code == null && selection.Text("status") is string option)
            {
                try { await ValidateOption(t, option); }
                catch (DeskError e) when (Known(e.Code)) { code = e.Code; }
            }
            if (code != null)
            {
                store.FinishRequestOperation(id, kind, "failed", code);
                if (kind == "status" && selection.Flag("reply")) store.FinishRequestOperation(id, "reply", "pending", code);
                return Result(t, id, detail);
            }
            if (kind == "status" && selection.Flag("reply"))
            {
                p["baseline"] = Publication.Baseline(detail!);
                store.SaveBaseline(id, p.Str("baseline"));
            }
            Current(t);
            checkCurrent?.Invoke();
            code = await Dispatch(t, p, kind, version);
            return await AfterWrite(t, p, kind, code, false, checkCurrent);
        });
    }

    private Task<JObject> CheckPublication(JObject data)
    {
        var t = Target(data);
        string id = Id(data, "confirmationId");
        return Exclusive(t, async () =>
        {
            Current(t);
            var p = store.RequestPublications(t, id).FirstOrDefault() ?? throw Error("not_found");
            var op = p.Child("operations")!.Values().FirstOrDefault(row => row.Text("state") == "unknown");
            if (op == null) return Obj(new { publication = p, detail = (JObject?)null });
            string kind = op.Str("kind");
            var code = await Dispatch(t, p, kind, op.Str("expectedVersion"), true);
            var result = await AfterWrite(t, p, kind, code, true, null);
            SettleClose(t, result.Child("publication")!);
            return result;
        });
    }
}
