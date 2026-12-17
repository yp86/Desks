namespace Desks;

internal static class Answers
{
    private static readonly JObject Notebook = ParseObject(Messages.Resource("answers.schema.json"));
    private static readonly JObject Consensus = ParseObject(Messages.Resource("review.schema.json"));
    private static readonly JObject Build = ParseObject(Messages.Resource("build.schema.json"));
    private static readonly JObject Patterns = ParseObject(Messages.Resource("patterns.schema.json"));
    public static JObject Summary => Obj(Build.Child("summary")!);

    public static bool AcceptsGoals(JObject run) => !run.Flag("joint") && !run.Flag("build") && !run.Flag("independentReview") &&
        run.Text("purpose") is "chat" or "design" or "implement";

    public static bool ReadOnlyReview(JObject run) => run.Text("purpose") is "review" or "projectReview" &&
        !run.Flag("build") && !run.Flag("consensusReview") && !run.Flag("requestIntake");

    public static JObject Schema(JObject run)
    {
        if (run.Child("mergeCheckSchema") is { } custom) return Obj(custom);
        if (run.Flag("workPatternMaterials")) return Obj(Patterns);
        bool auto = run.Text("purpose") == "auto";
        var schema = Obj(Notebook.Child(auto ? "auto" : "notebook")!);
        var fields = schema.Child("properties")!;
        void Add(string key, JToken? value)
        {
            fields[key] = value;
            schema.ArrayOf("required").Add(key);
        }
        if (auto && run.Flag("selectWorkPattern"))
        {
            if (run.Flag("patternOnly")) { fields.RemoveAll(); schema.ArrayOf("required").Clear(); }
            Add("workPatternIds", Notebook["taskGoalOutput"]);
            if (run.Flag("patternOnly")) return schema;
        }
        if (run.Child("build") is { } build) Add("payload", Build[build.Str("stage")]);
        else if (run.Child("joint").Text("stage") is "version" or "response")
        {
            Add("issues", Consensus["agreement"]);
            if (run.Child("joint").Text("stage") == "response")
            {
                string[] options = run.Child("joint").Flag("mustRevise") ? ["revise"] : ["agree", "revise"];
                Add("verdict", Obj(new { type = "string", @enum = options }));
                Add("targetId", Obj(new { type = "string" }));
            }
        }
        if (run.Flag("consensusReview"))
        {
            Add("answers", Consensus["answers"]);
            if (run.Flag("reviewTurn")) foreach (var field in Consensus.Child("turn")!.Properties()) Add(field.Name, field.Value);
            return schema;
        }
        if (AcceptsGoals(run))
        {
            Add("addedTaskGoals", Notebook["taskGoalOutput"]);
            Add("completedTaskGoals", Notebook["completedGoalOutput"]);
        }
        if (run.Flag("needsConversationTitle")) Add("title", Obj(new { type = "string" }));
        return schema;
    }

    public static DeskError Invalid(string message, string? raw) =>
        new(message, details: raw == null ? null : Obj(new { responseText = raw }));

    public static JObject PatternResult(JObject? result, string message, string? raw)
    {
        if (result?["items"] is not JArray items || items.Any(i => i is not JObject item ||
            string.IsNullOrWhiteSpace(item.Text("text")) || item["evidence"] is not JArray evidence ||
            evidence.Any(e => e.Text("entryId") == null || e.Text("quote") == null) ||
            !item["overlapDecisionId"].Missing() && item.Text("overlapDecisionId") == null)) throw Invalid(message, raw);
        var clean = new JArray(items.OfType<JObject>().Select(i => Obj(new
        {
            text = i["text"], overlapDecisionId = i["overlapDecisionId"], evidence = i.Rows("evidence").Select(e => e.Pick("entryId", "quote"))
        })));
        return Obj(new { status = "completed", items = clean, text = Json(new { items = clean }) });
    }

    // Preserve the legacy single-question format while rejecting ambiguous grouped answers.
    public static JObject Read(JObject? result, JObject run, string? session, string message, string? raw)
    {
        DeskError Bad() => Invalid(message, result.Flag("text") ? result.Text("text") : raw);
        static bool Options(JToken? options) => options is JArray array && array.All(v => v.Type == JTokenType.String);
        if (result == null || result.Text("status") is not ("completed" or "decision") || result.Text("text") == null ||
            !Options(result["options"])) throw Bad();
        if ((result["questions"] ?? new JArray()) is not JArray questions || questions.Any(q =>
            q is not JObject row || string.IsNullOrWhiteSpace(row.Text("question")) || !Options(row["options"]) ||
            row.Strings("options").Any(string.IsNullOrWhiteSpace))) throw Bad();

        JObject? question = null;
        if (result.Text("status") == "decision")
        {
            string text = result.Text("question") ?? throw Bad();
            if (questions.Count > 0)
            {
                text = text.Trim();
                if (text == "") text = string.Join('\n', questions.Select((q, i) => $"{i + 1}. {q.Str("question")}"));
                question = Obj(new { text, options = new JArray(), questions });
            }
            else
            {
                if (string.IsNullOrWhiteSpace(text)) throw Bad();
                question = Obj(new { text, options = result["options"] });
            }
        }
        else if (string.IsNullOrWhiteSpace(result.Text("text")) || questions.Count != 0) throw Bad();

        var answer = new JObject();
        if (run.Child("consensusReview") is { } review) answer.Assign(Review.Fields(result, review, run.Child("reviewTurn")));
        if (run.Child("joint") is { } joint) answer.Assign(Agreement.Fields(result, joint.Str("stage"), joint.Flag("mustRevise")));
        if (run.Flag("needsConversationTitle")) answer.Assign(result.Pick("title"));
        if (AcceptsGoals(run) && result.Text("status") == "completed") answer.Assign(result.Pick("addedTaskGoals", "completedTaskGoals"));
        if (run.Flag("build")) answer.Assign(result.Pick("payload"));
        answer["text"] = result["text"];
        if (session != null) answer["sessionId"] = session;
        if (question != null) answer["question"] = question;
        return answer;
    }
}
