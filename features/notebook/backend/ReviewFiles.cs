namespace Desks;

internal static class ReviewFiles
{
    public static async Task Sources(JObject run, string temp, CancellationToken ct)
    {
        var sources = run.Child("joint").Rows("sources").Where(s => s.Str("text").Length > 16000).ToList();
        if (sources.Count == 0) return;
        var dir = Directory.CreateDirectory(Path.Join(temp, "design")).FullName;
        run["sourceDir"] = dir;
        foreach (var source in sources)
        {
            var name = $"{source.Str("stage")}-{source.Str("provider")}-{source.Str("id")}.md";
            if (name.IndexOfAny(['/', '\\', ':', '\0']) >= 0) throw new DeskError("설계 자료 이름을 확인해 주세요.");
            var file = Path.Join(dir, name);
            source["file"] = file;
            await File.WriteAllTextAsync(file, source.Str("text"), ct);
        }
    }

    private static IEnumerable<JObject> Targets(JObject run, JObject snapshot)
    {
        if (run.Flag("independentReview")) return NotebookHistory.Entries(run, snapshot);
        var entries = snapshot.Rows("entries").Where(e => Equal(e["deskId"], run["deskId"]) &&
            e.Long("seq") <= run.Long("throughSeq", long.MaxValue)).ToDictionary(e => e.Str("id"));
        var selected = new List<JObject>();
        var id = run.Text("refId");
        while (id != null && entries.Remove(id, out var entry))
        {
            selected.Add(entry);
            id = snapshot.Rows("runs").FirstOrDefault(r => Equal(r["id"], entry["runId"])).Text("refId");
        }
        return selected;
    }

    public static async Task Prepare(Turn turn, string temp, NotebookAccess access)
    {
        var run = turn.Run;
        string dir = Path.Join(temp, "review");
        var index = new JArray();
        var documents = new JObject();
        var ct = turn.Cancellation;
        bool omitted = false;
        async Task Add(string id, JObject? artifacts, string? text = null)
        {
            if (index.Count == 0) Directory.CreateDirectory(dir);
            var row = Obj(new { entry = id });
            if (artifacts != null) row.Assign(artifacts.Pick("note"));
            if (!string.IsNullOrEmpty(text))
            {
                string name = index.Count + "-source.md";
                string file = Path.Join(dir, name);
                await File.WriteAllTextAsync(file, text, ct);
                documents[id] = file;
                row["document"] = name;
            }
            var files = new JArray();
            foreach (var file in artifacts.Rows("files").Take(Changes.PathLimit))
            {
                string diff = Changes.Material(file);
                string source = diff == Changes.Omitted ? "omitted.diff" : $"{index.Count}-{files.Count}.diff";
                if (diff != Changes.Omitted || !omitted) await File.WriteAllTextAsync(Path.Join(dir, source), diff, ct);
                if (diff == Changes.Omitted) omitted = true;
                files.Add(Obj(new { path = file["path"], source }));
            }
            row["files"] = files;
            int count = artifacts.Int("omittedPathCount") + artifacts.ArrayOf("files").Count - files.Count;
            if (count > 0) row["omittedPathCount"] = count;
            index.Add(row);
        }

        if (run.Child("reviewChanges") is { } changes) await Add(run.Str("id"), changes);
        else foreach (var entry in Targets(run, turn.Snapshot))
        {
            string id = entry.Str("id");
            var text = entry.Text("kind") == "result" && entry.Str("text").Length > 16000 ? entry.Text("text") : null;
            if (!entry.Flag("artifacts") && text == null) continue;
            var artifacts = entry.Flag("artifacts") && access.Artifacts != null ? access.Artifacts(id) : entry.Child("artifacts");
            await Add(id, artifacts, text);
        }
        if (index.Count == 0) return;
        await File.WriteAllTextAsync(Path.Join(dir, "index.json"), index.ToString(), ct);
        run.Assign(new { reviewDir = dir, reviewDocuments = documents, reviewEntries = index.Select(r => r["entry"]) });
    }
}
