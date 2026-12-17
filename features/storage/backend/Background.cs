using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    public void RecoverBackground()
    {
        Exec("UPDATE buildSummaries SET status='failed',error='Desks가 종료되어 요약이 중단됐어요.' WHERE status='running'");
        foreach (var item in All("""
            SELECT l.projectId,l.token,a.taskId deskId,
              (SELECT r.id FROM runs r WHERE r.deskId=a.taskId ORDER BY r.rowid LIMIT 1) runId
            FROM workPatternLocks l LEFT JOIN workPatternAnalyses a ON a.token=l.token
            """))
        {
            try
            {
                var body = item.Pick("runId", "deskId").Assign(new
                {
                    reason = "shutdown", mode = WorkPattern(item.Str("projectId")) != null ? "remeasure" : "initial"
                });
                SaveWorkPatternOutcome(item.With(new { kind = "stopped", body }));
                if (item.Flag("runId"))
                    try { Cancel(item); } catch (DeskError) { }
            }
            catch (Exception e) { Console.Error.WriteLine("중단된 작업 방식 분석을 기록할 수 없어요. " + e.Message); }
        }
        Exec("DELETE FROM workPatternLocks; DELETE FROM workPatternSnapshots");
    }

    public JObject? AnalysisResult(string id) => One("SELECT status,resultEntryId FROM runs WHERE id=?", id);
    public JObject? FirstRun(string desk) => One("SELECT id FROM runs WHERE deskId=? ORDER BY rowid LIMIT 1", desk);

    public JObject ConfigureSummary(JObject data, JObject? provider) => Tx(() =>
    {
        string model = data.Str("model").Trim();
        if (!Regex.IsMatch(model, "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")) throw new DeskError("Codex 모델 ID를 확인해 주세요.");
        string effort = data.ContainsKey("effort") ? data.Str("effort") : SummaryEffort;
        var levels = provider.Child("modelEfforts").Strings(model).ToArray();
        if (!(levels.Length > 0 ? levels : ModelRules.CodexEfforts).Contains(effort))
            throw new DeskError("선택한 모델에서 사용할 요약 추론 강도를 확인해 주세요.");
        Set("summaryModel", model);
        Set("summaryEffort", effort);
        return Obj(new { summaryModel = model, summaryEffort = effort });
    });

    public JObject? ClaimSummary() => Tx(() =>
    {
        var job = One("SELECT runId,model,effort,settingsScope FROM buildSummaries WHERE status='queued' ORDER BY rowid LIMIT 1");
        if (job != null) Exec("UPDATE buildSummaries SET status='running' WHERE runId=?", job["runId"]);
        return job;
    });

    public void FinishSummary(string runId, JObject result) =>
        Exec("UPDATE buildSummaries SET status='ready',result=?,resultModel=model,resultEffort=effort,error=NULL WHERE runId=?", Json(result), runId);
    public void FailSummary(string runId, string error) =>
        Exec("UPDATE buildSummaries SET status='failed',error=? WHERE runId=?", error, runId);
}
