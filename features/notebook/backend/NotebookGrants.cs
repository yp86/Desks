using System.Text.RegularExpressions;

namespace Desks;

internal sealed record NotebookAccess(Func<string, JObject?>? Artifacts, Func<JArray, List<JObject>>? Read,
    Action<ToolSet, Func<JArray>>? Register)
{
    public static NotebookAccess From(Store? store, JObject run) => store == null ? new(null, null, null) : new(
        id => store.GetEntry(id).Child("artifacts"), ids => store.NotebookReferencesFor(run, ids),
        (tools, grants) => ReferenceTools.Books(tools, grants, store.ListReferenceEntries, store.ReadReferenceEntry));
}

// A model can only read the entries granted for this turn. Both providers fix
// their tools at startup, so the grant list may start empty and change on steer.
internal sealed class NotebookGrants
{
    private readonly NotebookAccess access;
    private readonly JObject run;
    private readonly Dictionary<string, JObject> visible;
    private readonly List<JObject> refs;
    private readonly List<JObject> folders;
    private readonly Lock gate = new();

    public NotebookGrants(Turn turn, NotebookAccess access, List<JObject> folders)
    {
        this.access = access;
        this.folders = folders;
        run = turn.Run;
        var snapshot = turn.Snapshot;
        var entries = NotebookHistory.Entries(run.With(new { sessionId = (string?)null }), snapshot);
        var inputs = entries.FindAll(e => e.Text("author") == "user");
        visible = entries.ToDictionary(e => e.Str("id"));
        JObject local = run;
        if (run.Flag("independentReview"))
        {
            // A flow step may refer to its original instruction, not to other reviews in the flow.
            var steps = inputs.Where(e => e.Text("kind") == "request" && e.Text("inputOrigin") == "app")
                .Select(e => e.Text("runId")).ToHashSet();
            var first = snapshot.Rows("runs").Where(r => steps.Contains(r.Text("id")))
                .Select(r => Regex.Match(r.Str("requestId"), @"^task-flow/step/([^/]+)/\d+$"))
                .Where(m => m.Success).Select(m => m.Groups[1].Value).ToHashSet();
            foreach (var e in snapshot.Rows("entries"))
                if (e.Text("deskId") == run.Text("deskId") && e.Text("kind") == "request" && e.Text("author") == "user" &&
                    e.Text("inputOrigin") == "typed" && first.Contains(e.Str("runId"))) visible[e.Str("id")] = e;
            local = run.With(new { refId = entries.FindLast(e => e.Text("kind") == "result" && e.Flag("text")).Text("id") });
        }
        refs = access.Read?.Invoke(NotebookHistory.ReferenceIds(run, snapshot)) ?? [];
        refs.AddRange(Store.LocalReferences(local, inputs, id => visible.GetValueOrDefault(id)));
        run["notebookReferences"] = new JArray(refs);
    }

    private JArray Grants() { lock (gate) return new JArray(refs); }
    public void AssignHashes(JObject hashes)
    {
        lock (gate) if (refs.Count != 0) hashes["notebookRefIds"] = new JArray(refs.Select(SourceMaterial.DeliveryKey));
    }

    public ToolSet Tools(Turn turn)
    {
        var tools = new ToolSet();
        ReferenceTools.Folders(tools, folders, turn.Cancellation);
        if (refs.Count != 0 || turn.OnControl != null && !run.Flag("joint")) access.Register?.Invoke(tools, Grants);
        return tools;
    }

    public Action<Steer?>? Wrap(Action<Steer?>? register) => register == null ? null :
        send => register(send == null ? null : (text, files, entryId) => Send(send, text, files, entryId));

    private async Task<Task?> Send(Steer send, string text, JArray files, string entryId)
    {
        var extra = string.IsNullOrEmpty(entryId) ? [] : access.Read?.Invoke(new JArray(entryId)) ?? [];
        extra.AddRange(Store.LocalReferences(run.With(new { refId = (string?)null }),
            [Obj(new { text, seq = long.MaxValue })], id => visible.GetValueOrDefault(id)));
        string language = run.Str("language");
        string instruction = SourceMaterial.MentionBooks(text, extra, entryId, language);
        string material = SourceMaterial.Books(extra, language);
        string prompt = string.Join("\n\n", new[] { SourceMaterial.MentionFiles(instruction, folders), material }.Where(s => s != ""));
        lock (gate) refs.AddRange(extra);
        void Revoke()
        {
            lock (gate) refs.RemoveAll(r => extra.Any(e => ReferenceEquals(r, e)));
        }
        async Task Confirm(Task receipt)
        {
            try { await receipt; }
            catch { Revoke(); throw; }
        }
        try
        {
            var receipt = await send(prompt, files, entryId);
            return receipt == null ? null : Confirm(receipt);
        }
        catch { Revoke(); throw; }
    }
}
