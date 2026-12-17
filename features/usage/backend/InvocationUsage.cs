namespace Desks;

// One row per CLI process. A failed resume and its fresh fallback are separate invocations.
internal sealed class InvocationUsage
{
    private static readonly string[] Fields = ["inputTokens", "cachedInputTokens", "cacheWriteTokens", "outputTokens", "reasoningOutputTokens"];
    private readonly Action<JObject>? publish;
    private readonly JObject record;
    private readonly HashSet<string> results = [];
    private JObject? baseline;
    private JObject claude = Counts(0).Assign(new { reportedCostUsd = 0d });

    public InvocationUsage(Turn turn, string transport, string prompt)
    {
        var run = turn.Run;
        publish = turn.OnUsage;
        record = Obj(new
        {
            id = Uid(), provider = run["provider"], model = run.Flag("model") ? run.Text("model") : null,
            effort = run.Str("effort"), stage = run.Child("build").Text("stage") ?? run.Child("joint").Text("stage") ?? run.Text("purpose"),
            transport, resumed = run.Flag("sessionId"), promptChars = prompt.Length,
            attachments = turn.Files.OfType<JObject>().Select(f => new
            {
                id = f["id"], mime = f["mime"], size = f["bytes"].Missing() ? (int?)null : AttachmentContent.Bytes(f["bytes"]).Length
            }),
            status = "running"
        }).Assign(Counts(null));
        if (!run.Flag("sessionId")) baseline = Counts(0);
        publish?.Invoke(Obj(record));
    }

    private static JObject Counts(int? value) => new(Fields.Select(key => new JProperty(key, value)));
    private static long? Tokens(long? value) => value is >= 0 and <= 9007199254740991 ? value : null;
    private static long? Count(JToken? row, string key) => Tokens(row.Long(key, -1));
    private static double? Cost(JToken? row, string key) =>
        row.Number(key, -1) is >= 0 and <= double.MaxValue and var cost ? cost : null;
    private void Update(JObject values)
    {
        if (!values.Properties().Any(p => !Equal(p.Value, record[p.Name]))) return;
        record.Assign(values);
        publish?.Invoke(Obj(record));
    }

    public void Model(string? model)
    {
        if (!string.IsNullOrEmpty(model)) Update(Obj(new { model }));
    }

    private static JObject CodexCounts(JObject total) =>
        new(Fields.Select(field => new JProperty(field, Count(total, field == "cacheWriteTokens" ? "cacheWriteInputTokens" : field))));

    public void Baseline(JObject? total)
    {
        if (record.Flag("resumed") && total != null) baseline = CodexCounts(total);
    }

    public void Codex(JObject? usage)
    {
        if (baseline == null || usage.Child("total") is not { } total) return;
        var counts = CodexCounts(total);
        foreach (string field in Fields) counts[field] = Tokens(Count(counts, field) - Count(baseline, field));
        Update(counts);
    }

    public void Exec(JObject? usage)
    {
        if (record.Flag("resumed") || usage == null) return;
        Update(Obj(new
        {
            inputTokens = Count(usage, "input_tokens"), cachedInputTokens = Count(usage, "cached_input_tokens"),
            cacheWriteTokens = Count(usage, "cache_write_input_tokens"), outputTokens = Count(usage, "output_tokens"),
            reasoningOutputTokens = Count(usage, "reasoning_output_tokens")
        }));
    }

    private static void Add(JObject values, JObject models)
    {
        foreach (var row in models.Properties().Select(p => p.Value))
        {
            long? cached = Count(row, "cacheReadInputTokens"), write = Count(row, "cacheCreationInputTokens");
            var extra = Obj(new
            {
                inputTokens = Tokens(Count(row, "inputTokens") + cached + write), cachedInputTokens = cached, cacheWriteTokens = write,
                outputTokens = Count(row, "outputTokens"), reasoningOutputTokens = Count(row, "thinkingTokens")
            });
            foreach (string field in Fields) values[field] = Tokens(Count(values, field) + Count(extra, field));
            values["reportedCostUsd"] = Cost(values, "reportedCostUsd") + Cost(row, "costUSD");
        }
    }

    public void Claude(JObject message)
    {
        JToken? key = message["result_index"].Missing() ? message["uuid"] : message["result_index"];
        if (!key.Missing() && !results.Add(Json(key))) return;
        bool resumed = record.Flag("resumed");
        if (!resumed && message.Child("modelUsage") is { Count: > 0 } models)
        {
            claude = Counts(0).Assign(new { reportedCostUsd = 0d });
            Add(claude, models);
        }
        else if (!key.Missing() && message.Child("model_usage_since_last_result") is { } delta) Add(claude, delta);
        else claude = Counts(null).Assign(new { reportedCostUsd = (double?)null });
        if (!resumed && Cost(message, "total_cost_usd") is { } cost) claude["reportedCostUsd"] = cost;
        Update(claude);
    }

    public void Finish(string status) => Update(Obj(new { status }));
}
