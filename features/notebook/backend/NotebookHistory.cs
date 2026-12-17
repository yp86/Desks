namespace Desks;

// A review sees the selected document and its inputs. It must not inherit
// another reviewer's conclusions or unrelated entries from the notebook.
internal static class NotebookHistory
{
    private static List<JObject> Independent(JObject run, JObject snapshot, List<JObject> entries)
    {
        var byId = entries.ToDictionary(e => e.Str("id"));
        var runs = snapshot.Rows("runs").ToDictionary(r => r.Str("id"));
        var inputs = new HashSet<string> { run.Str("id") };
        var selected = new Dictionary<string, JObject>();
        void Include(string id)
        {
            while (id != "")
            {
                inputs.Add(id);
                var answer = snapshot.Rows("questions").FirstOrDefault(q => q.Text("nextRunId") == id);
                var parent = runs.GetValueOrDefault(answer.Str("runId"));
                if (answer == null || parent == null || !byId.TryGetValue(parent.Str("resultEntryId"), out var question) ||
                    inputs.Contains(parent.Str("id"))) break;
                string text = answer.Str("text");
                if (answer.ArrayOf("questions").Count != 0) text += "\n" + Json(answer["questions"]);
                selected[question.Str("id")] = question.With(new { text, artifacts = (JObject?)null });
                id = parent.Str("id");
            }
        }

        var next = run;
        bool design = false;
        var seen = new HashSet<string>();
        while (byId.TryGetValue(next.Str("refId"), out var entry) && seen.Add(entry.Str("id")))
        {
            if (!runs.TryGetValue(entry.Str("runId"), out var producer)) break;
            string id = producer.Str("id"), purpose = producer.Str("purpose");
            bool follow = producer.Flag("independentReview") && snapshot.Rows("questions").Concat(snapshot.Rows("supplements"))
                .Any(q => q.Text("runId") == id && Equal(q["nextRunId"], next["id"]));
            if (follow) { Include(next.Str("id")); Include(id); }
            else if (run.Text("purpose") == "projectReview") break;
            string key = entry.Str("id");
            if (entry.Text("author") == "user") { selected[key] = entry; break; }
            if (purpose == "projectReview" && !follow && !design)
            {
                Include(id);
                if (entry.Flag("artifacts")) selected[key] = entry.With(new { text = "" });
                break;
            }
            if (purpose is not ("review" or "projectReview"))
            {
                bool source = purpose is "chat" or "design" or "jointDesign" or "consensus";
                if (design && !source) break;
                Include(id);
                if (entry.Text("kind") == "result" && (source || entry.Flag("artifacts")))
                    selected[key] = source ? entry : entry.With(new { text = "" });
                if (source || purpose is not ("implement" or "agreedBuild")) break;
                design = true;
            }
            if (!producer.Flag("refId") && !follow) Include(id);
            next = producer;
        }
        return entries.Where(e => selected.ContainsKey(e.Str("id")) || e.Text("author") == "user" && inputs.Contains(e.Str("runId")))
            .Select(e => selected.GetValueOrDefault(e.Str("id")) ?? e).ToList();
    }

    public static List<JObject> Entries(JObject run, JObject snapshot)
    {
        bool independent = run.Flag("independentReview");
        long since = run.Flag("sessionId") && !independent ? run.Long("cursor") : 0;
        long through = run.Long("throughSeq", long.MaxValue);
        var delivered = snapshot.Rows("supplements").ToDictionary(m => m.Str("entryId"));
        var sameSession = snapshot.Rows("runs").Where(r => run.Flag("sessionId") && Equal(r["sessionId"], run["sessionId"]))
            .Select(r => r.Str("id")).ToHashSet();
        var entries = snapshot.Rows("entries").Where(e =>
        {
            if (!Equal(e["deskId"], run["deskId"]) || e.Long("seq") <= since || e.Long("seq") > through) return false;
            if (run.Flag("blindReferenceRunId") && Equal(e["runId"], run["blindReferenceRunId"]) && e.Text("kind") == "result") return false;
            if (e.Text("kind") != "supplement") return e.Text("kind") is "request" or "answer" or "result" or "question" or "error" or "external-request";
            string? status = delivered.GetValueOrDefault(e.Str("id")).Text("status");
            return status == "attached" || status == "delivered" && !sameSession.Contains(e.Str("runId"));
        }).ToList();
        return independent ? Independent(run, snapshot, entries) : entries;
    }

    public static HashSet<string> AttachmentIds(JObject run, JObject snapshot)
    {
        var entries = Entries(run, snapshot);
        var ids = entries.Where(e => !run.Flag("independentReview") || e.Text("author") == "user" || e.Text("kind") == "result" && e.Flag("text"))
            .Select(e => e.Str("id")).ToHashSet();
        var requests = entries.Where(e => e.Text("kind") == "request").Select(e => e.Str("runId")).ToHashSet();
        foreach (var row in snapshot.Rows("supplements").Where(m => requests.Contains(m.Str("nextRunId")))) ids.Add(row.Str("entryId"));
        return ids;
    }

    public static JArray ReferenceIds(JObject run, JObject snapshot)
    {
        var ids = Entries(run.With(new { sessionId = (string?)null }), snapshot).Where(e => e.Text("author") == "user").Select(e => e.Str("id")).ToList();
        if (run.Child("joint") is { } joint)
        {
            var answers = joint.Rows("answers").Concat(joint.Rows("clarifications")).Concat(joint.Rows("sources")
                .SelectMany(s => (TryParse(s.Text("answers")) as JArray ?? new()).OfType<JObject>()));
            ids.AddRange(answers.Where(a => a.Flag("referenceInputId")).Select(a => a.Str("referenceInputId")));
        }
        return new JArray(ids);
    }
}
