namespace Desks;

internal static partial class NotebookPrompt
{
    public static string Summary(JToken? source) =>
        string.Join('\n', Instructions.Strings("summary").Prepend(SourceMaterial.ReplyStyle).Append(Json(source)));

    public static string Classify(JObject run, JObject snapshot, JArray candidates, bool patternOnly)
    {
        var folders = Project(run, snapshot).Rows("referenceFolders").ToList();
        string Instruction(string text) => SourceMaterial.MentionFiles(text, folders);
        var visible = run.Flag("independentReview") || run.Flag("blindReferenceRunId")
            ? NotebookHistory.Entries(run.With(new { sessionId = (string?)null }), snapshot) : snapshot.Rows("entries").ToList();
        bool InRange(JObject entry) => Equal(entry["deskId"], run["deskId"]) && entry.Long("seq") <= run.Long("throughSeq", long.MaxValue);
        var context = visible.Where(e => InRange(e) && !Equal(e["runId"], run["id"]) &&
            e.Text("kind") is "request" or "result" or "question" or "answer").TakeLast(4)
            .Select(e => new JArray(e["author"]!, Shorten(e.Text("author") == "user" ? Instruction(e.Str("text")) : e.Str("text"), 1800)));
        var attached = snapshot.Rows("supplements").Where(m => m.Text("status") == "attached").Select(m => m.Str("entryId")).ToHashSet();
        var additions = snapshot.Rows("entries").Where(e => Equal(e["runId"], run["id"]) &&
            e.Text("kind") == "supplement" && attached.Contains(e.Str("id"))).Select(e => Instruction(e.Str("text")));
        string message = Instruction(run.Str("prompt").Split("\n\n[참고 문서 · ", 2)[0]);
        var data = Obj(new { context, message, additions });
        var lines = new List<string>();
        if (patternOnly)
        {
            lines.Add("이번 지시에 참고할 작업 방식만 고른다. 작업을 수행하거나 도구를 사용하지 않는다.");
            data.Assign(run.Pick("purpose"));
        }
        else lines.AddRange(Instructions.Strings("classify"));
        if (candidates.Count != 0)
        {
            lines.AddRange(Instructions.Strings("patternSelection").Take(run.Flag("independentReview") ? 3 : 2));
            data["workPatternCandidates"] = candidates;
            if (run.Flag("refId") && visible.Find(e => InRange(e) && Equal(e["id"], run["refId"])) is { } target)
                data["target"] = Shorten(target.Str("text"), 1800);
            var task = snapshot.Rows("tasks").FirstOrDefault(t => Equal(t["id"], run["deskId"]));
            if (task?["goalItems"] is JArray goals) data["goals"] = new JArray(goals.Where(g => !g.Flag("done")).Select(g => g["text"]));
            if (snapshot["decisions"] is JArray choices)
                data["decisions"] = new JArray(choices.Where(d => !d.Flag("withdrawn")).Select(d => d["text"]));
        }
        lines.Add(Json(data));
        return string.Join('\n', lines);
    }
}
