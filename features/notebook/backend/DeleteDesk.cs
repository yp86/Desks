namespace Desks;

internal sealed partial class Store
{
    private string? DeleteReason(string deskId)
    {
        if (Closing(deskId)) return Msg("요청 반영 처리가 끝난 뒤 일감을 삭제해 주세요.");
        if (ActiveRun(deskId) != null) return Msg(RequestRules.StillStopping);
        return Summarizing(deskId) ? Msg("합의 과정 요약이 끝난 뒤 일감을 삭제해 주세요.") : null;
    }

    public JObject DeleteTask(JObject data) => Tx(() =>
    {
        string id = data.Str("deskId");
        var task = One("SELECT id,projectId,goal,goalItems FROM tasks WHERE id=?", id).Require("작업을 찾을 수 없어요.");
        if (DeleteReason(id) is { } reason) throw new DeskError(reason);
        var goals = Goals(task);
        var detached = GoalNotebooks(id).Select(n => new Detached(n, LinkedGoal(n, goals)
            .Require("작업 목표 항목을 확인해 주세요."))).ToList();
        var impact = Impact(data, ["deleteTask", id], detached);
        if (data.Flag("preview")) return impact;
        Detach(detached);
        var providers = All("SELECT id,provider FROM runs WHERE deskId=?", id).ToDictionary(r => r.Str("id"), r => r.Str("provider"));
        if (providers.Count > 0)
        {
            foreach (var other in All("SELECT id,goalItems FROM tasks WHERE projectId=? AND id<>? AND goalItems LIKE '%checkedBy%'", task["projectId"], id))
            {
                var items = Parse(other.Str("goalItems")).OfType<JObject>().ToList();
                if (FillProviders(items, runId => providers.GetValueOrDefault(runId))) SaveGoals(other.Str("id"), items);
            }
        }
        DeleteRecords(id);
        Exec("DELETE FROM tasks WHERE id=?", id);
        return task.Pick("id", "projectId");
    });

    private void DeleteRecords(string deskId)
    {
        const string entries = "SELECT id FROM entries WHERE deskId=?";
        const string runs = "SELECT id FROM runs WHERE deskId=?";
        Exec("UPDATE notebookReferences SET entryId=NULL,throughSeq=0,context='{}' WHERE deskId=?", deskId);
        Exec($"DELETE FROM decisionSources WHERE entryId IN ({entries})", deskId);
        Exec($"DELETE FROM entryArtifacts WHERE entryId IN ({entries})", deskId);
        Exec("DELETE FROM attachments WHERE deskId=?", deskId);
        Exec("DELETE FROM questions WHERE deskId=?", deskId);
        Exec($"DELETE FROM supplements WHERE runId IN ({runs})", deskId);
        Exec("DELETE FROM entries WHERE deskId=?", deskId);
        Exec($"DELETE FROM buildReceipts WHERE recordId IN (SELECT id FROM buildRecords WHERE runId IN ({runs}))", deskId);
        foreach (string table in new[] { "buildRecords", "buildSummaries", "buildRuns", "designSteps", "jointDesigns", "generatedImages", "cliUsage" })
            Exec($"DELETE FROM {table} WHERE runId IN ({runs})", deskId);
        Exec("DELETE FROM runs WHERE deskId=?", deskId);
        Exec("DELETE FROM seats WHERE deskId=?", deskId);
    }

    public JObject DeleteProject(JObject data) => Tx(() =>
    {
        string id = data.Str("projectId");
        Project(id);
        const string repositories = "SELECT id FROM repositories WHERE projectId=?";
        if (One($"SELECT 1 FROM worktreeMerges WHERE repositoryId IN ({repositories}) AND phase NOT IN ('applied','ended','stale') " +
            $"UNION ALL SELECT 1 FROM mergeLocks WHERE repositoryId IN ({repositories}) LIMIT 1", id, id) != null)
            throw new DeskError("진행 중인 합치기를 종료한 뒤 프로젝트를 제거해 주세요.");
        var taskIds = All("SELECT id FROM tasks WHERE projectId=?", id).Select(t => t.Str("id")).ToArray();
        foreach (string key in taskIds.Prepend(id)) if (DeleteReason(key) is { } reason) throw new DeskError(reason);
        foreach (string key in taskIds.Prepend(id)) DeleteRecords(key);
        Exec("DELETE FROM tasks WHERE projectId=?", id);
        Exec("DELETE FROM decisionSources WHERE projectId=?", id);
        Exec("DELETE FROM decisions WHERE projectId=?", id);
        Exec("DELETE FROM mergeCommands WHERE projectId=?", id);
        Exec($"DELETE FROM worktreeMerges WHERE repositoryId IN ({repositories})", id);
        Exec("DELETE FROM repositories WHERE projectId=?", id);
        Exec("DELETE FROM extensionChecks WHERE scope=?", id);
        Exec("DELETE FROM extensionInventories WHERE scope=?", id);
        Exec("DELETE FROM projects WHERE id=?", id);
        return Obj(new { id, taskIds });
    });
}
