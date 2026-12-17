namespace Desks;

internal sealed partial class Store
{
    private void RecoverCliUsage() =>
        Exec("UPDATE cliUsage SET status='interrupted' WHERE status='running'");

    public void RecordUsage(string runId, string? stepId, string stage, JObject usage) => Exec("""
        INSERT INTO cliUsage
        (id,runId,stepId,stage,provider,model,transport,resumed,status,inputTokens,cachedInputTokens,
         cacheWriteTokens,outputTokens,reasoningOutputTokens,promptChars,attachments,startedAt,reportedCostUsd,effort,modelKind)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status,model=coalesce(excluded.model,cliUsage.model),
          inputTokens=excluded.inputTokens,cachedInputTokens=excluded.cachedInputTokens,
          cacheWriteTokens=excluded.cacheWriteTokens,outputTokens=excluded.outputTokens,
          reasoningOutputTokens=excluded.reasoningOutputTokens,reportedCostUsd=excluded.reportedCostUsd
        WHERE cliUsage.status='running'
        """,
        usage["id"], runId, stepId, stage, usage["provider"], usage["model"], usage["transport"], usage.Flag("resumed"),
        usage["status"], usage["inputTokens"], usage["cachedInputTokens"], usage["cacheWriteTokens"], usage["outputTokens"],
        usage["reasoningOutputTokens"], usage["promptChars"], Json(usage.Rows("attachments").Select(f => f.Pick("id", "mime", "size"))),
        Now(), usage["reportedCostUsd"], usage["effort"], usage["modelKind"]);

    public List<JObject> UsageForRun(string runId)
    {
        var rows = All("""
            SELECT u.* FROM cliUsage u JOIN runs r ON r.id=u.runId WHERE u.runId=?
            AND (r.purpose<>'blindChoice' OR r.status IN ('completed','cancelled')) ORDER BY u.rowid
            """, runId);
        foreach (var row in rows)
        {
            var (estimatedCostUsd, costReferenceModel) = Costs.Estimate(row);
            row.Assign(new { estimatedCostUsd, costReferenceModel, resumed = row.Flag("resumed"), attachments = Parse(row.Str("attachments")) });
        }
        return rows;
    }

    public JObject TaskUsageForRun(string runId)
    {
        var records = All("""
            SELECT u.provider,u.model,u.inputTokens,u.cachedInputTokens,u.cacheWriteTokens,
            u.outputTokens,u.reportedCostUsd,coalesce(u.effort,CASE
              WHEN u.stage LIKE 'design.%' THEN (SELECT seat.value ->> 'effort' FROM jointDesigns j,
                json_each(j.baseline,'$.seats') seat WHERE j.runId=r.id AND seat.value ->> 'provider'=u.provider)
              WHEN u.stage LIKE 'build.%' THEN (SELECT seat.value ->> 'effort' FROM buildRuns b,
                json_each(b.state,'$.seats') seat WHERE b.runId=r.id AND seat.value ->> 'provider'=u.provider)
              WHEN u.stage=r.purpose AND u.provider=r.provider AND u.stage<>'auto' THEN r.effort
            END) effort FROM runs r JOIN cliUsage u ON u.runId=r.id
            WHERE r.deskId=(SELECT deskId FROM runs WHERE id=?) AND (r.purpose<>'blindChoice' OR r.status IN ('completed','cancelled'))
            ORDER BY u.provider,u.model,effort
            """, runId);
        var groups = new Dictionary<(string?, string?, string?), JObject>();
        int pricedCalls = 0;
        double? estimatedCostUsd = null;
        long? totalTokens = null;
        bool partialTokens = false;
        foreach (var call in records)
        {
            var key = (call.Text("provider"), call.Text("model"), call.Text("effort"));
            if (!groups.TryGetValue(key, out var info))
            {
                info = call.Pick("provider", "model", "effort").Assign(new
                {
                    calls = 0, inputTokens = (long?)null, cachedInputTokens = (long?)null, outputTokens = (long?)null
                });
                groups.Add(key, info);
            }
            info["calls"] = info.Int("calls") + 1;
            foreach (string field in new[] { "inputTokens", "cachedInputTokens", "outputTokens" })
            {
                if (call[field].Missing()) { partialTokens = true; continue; }
                info[field] = info.Long(field) + call.Long(field);
                if (field != "cachedInputTokens") totalTokens = (totalTokens ?? 0) + call.Long(field);
            }
            if (Costs.Estimate(call).Usd is { } usd)
            {
                pricedCalls++;
                estimatedCostUsd = (estimatedCostUsd ?? 0) + usd;
            }
        }
        return Obj(new { groups = groups.Values, calls = records.Count, pricedCalls, estimatedCostUsd, totalTokens, partialTokens });
    }

    public List<JObject> UsageTotalsForDesk(string deskId) => All("""
        SELECT u.runId, sum(u.inputTokens) inputTokens, sum(u.cachedInputTokens) cachedInputTokens,
        sum(u.outputTokens) outputTokens FROM runs r JOIN cliUsage u ON u.runId=r.id
        WHERE r.deskId=? GROUP BY u.runId
        """, deskId);
}
