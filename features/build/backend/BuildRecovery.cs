namespace Desks;

internal sealed partial class Store
{
    private static bool ReviewCandidate(JObject s) =>
        s.Text("phase") == "blocked" && s.Text("resume") == "review" && !s.Flag("attempt") && !ExecutionRules.HoldAfterStop(s);

    internal static bool CanResumeReview(JObject s, JObject? receipt)
    {
        if (!ReviewCandidate(s)) return false;
        var a = receipt.Child("attempt");
        if (a == null || a.Text("stage") != "review" || !Equal(a["unit"], s["unit"]) || !Equal(a["version"], s["version"]) ||
            !Equal(a["input"], s["input"]) || !Equal(a["criteria"], s["criteriaVersion"])) return false;
        string[] languages = ["ko", "en"];
        var machine = Unit(s, s.Int("unit")).Rows("criteria").Where(c => c.Text("method") != "userCheck").Select(c => c.Text("id")).ToHashSet();
        if (machine.Any(id => languages.Any(l => s.Text("message") == Messages.Format(l, "{id} 필수 기준을 확인해야 해요.", new { id })))) return true;
        var problems = receipt.Child("result").Rows("verificationProblems").ToList();
        return receipt.Text("disposition") == "invalid" && problems.Count > 0 && problems.All(p => machine.Contains(p.Text("criterion"))) &&
            languages.Any(l => s.Text("message") == string.Join("\n", problems.Select(p => p.Text("message")).Prepend(Messages.Format(l, "검증 미완료"))));
    }

    private void RecoverBuildRuns()
    {
        foreach (var row in All("SELECT b.runId,b.state FROM buildRuns b JOIN runs r ON r.id=b.runId WHERE r.status='running'"))
        {
            string id = row.Str("runId");
            var s = ParseObject(row.Str("state"));
            if (ReviewCandidate(s))
            {
                var receipt = One("SELECT body FROM buildRecords WHERE runId=? AND kind='receipt' ORDER BY rowid DESC LIMIT 1", id);
                if (CanResumeReview(s, TryParse(receipt.Text("body")) as JObject))
                {
                    s.ArrayOf("clarifications").Add(s.Str("message"));
                    s.Assign(new { message = "", phase = "review", queuedAt = Now() });
                    SaveBuild(id, s);
                }
            }
            if (s.Child("attempt") is not { } attempt || s.Flag("dispatch")) continue;
            RecordBuild(id, "interrupted", attempt);
            Pause(s, "blocked", Msg(s.Flag("stopRequested") ? "중단을 마치려면 종료 상태를 다시 확인해 주세요." :
                "앱이 종료됐어요. 저장한 작업과 원본 상태를 다시 확인해 주세요."));
            s["lease"] = ExecutionRules.HoldAfterStop(s);
            try { RetireProcesses(WorkerGroup(id)); }
            catch (DeskError e) { s.Assign(new { terminationPending = true, lease = true, message = e.Message }); }
            SaveBuild(id, s);
        }
    }
}
