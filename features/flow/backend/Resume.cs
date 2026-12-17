namespace Desks;

internal sealed partial class Store
{
    public JObject ResumeTaskFlow(JObject data) => Tx(() =>
    {
        string id = data.Str("runId");
        var run = Run(id);
        string desk = run.Str("deskId");
        var flow = TaskFlowForRun(id);
        string? resume = FlowRules.ResumeKind(flow, run);
        var task = TaskOnDesk(desk);
        if (flow == null || resume == null || One("SELECT id FROM runs WHERE deskId=? ORDER BY rowid DESC LIMIT 1", desk).Text("id") != id)
            throw new DeskError("이 흐름을 이어갈 수 없어요. 공책의 현재 담당자와 실행을 확인해 주세요.");
        if (resume == "next")
        {
            var held = All("""
                SELECT s.id,s.entryId,e.text FROM supplements s JOIN entries e ON e.id=s.entryId
                WHERE e.deskId=? AND s.status='held' ORDER BY s.rowid
                """, desk);
            if (!Equal(data["heldIds"] ?? new JArray(), new JArray(held.Select(m => m["id"]))))
                throw new DeskError("보류된 지시가 바뀌었어요. 공책에서 확인한 뒤 흐름을 이어가 주세요.");
            if (held.Count == 0) return QueueNextStep(run, flow, run.Str("resultEntryId"));
            if (task.Text("owner") == run.Text("provider")) return QueueSupplements(run, flow, run.Str("resultEntryId"), held);
        }
        if (task.Text("owner") != run.Text("provider")) throw new DeskError(Msg("{who} 좌석으로 공책을 옮긴 뒤 흐름을 이어가 주세요.", new { who = ProviderLabel(run.Text("provider")) }));
        string prompt = Msg("직전 실행의 지시와 변경 내용을 확인하고, 중단된 단계부터 이어서 진행해 주세요.");
        bool review = run.Text("purpose") == "review";
        var next = Queue(run.Pick("deskId", "provider", "purpose", "workPatternVersion").Assign(new
        {
            refId = review ? run["refId"] : run["resultEntryId"], requestId = FlowRules.Prefix + "resume/" + id,
            inputOrigin = "app", prompt = review ? ReviewPrompt(flow, prompt) : prompt
        }));
        AdvanceFlow(flow, next);
        return next;
    });

    private void AdvanceFlow(JObject? flow, JObject next)
    {
        if (flow != null) Exec("UPDATE taskFlowRuns SET currentRunId=? WHERE firstRunId=?", next["id"], flow["firstRunId"]);
    }

    public JToken StopTaskFlow(string id, bool afterStep = false) => Tx<JToken>(() =>
    {
        var flow = TaskFlowForRun(id);
        if (flow == null || flow.Flag("stopped")) return false;
        var run = Run(id);
        var question = One("SELECT id FROM questions WHERE runId=? AND status='open'", id);
        bool active = run.Text("status") is "queued" or "running";
        if (!active && question == null && (afterStep || FlowRules.ResumeKind(flow, run) == null)) return false;
        if (afterStep)
        {
            if (flow.Int("stepIndex") + 1 >= flow.ArrayOf("steps").Count || flow.Flag("stopAfterStep")) return false;
            Exec("UPDATE taskFlowRuns SET stopAfterStep=1 WHERE firstRunId=?", flow["firstRunId"]);
        }
        else
        {
            Exec("UPDATE taskFlowRuns SET stopped=1 WHERE firstRunId=?", flow["firstRunId"]);
            if (question != null) Exec("UPDATE questions SET status='cancelled',updatedAt=? WHERE id=?", Now(), question["id"]);
        }
        Entry(run.Str("deskId"), "user", "activity", Msg(afterStep ? "현재 단계까지만 마치고 흐름을 끝내요." : "작업 흐름을 중단했어요."));
        Exec("UPDATE tasks SET revision=revision+1 WHERE id=?", run["deskId"]);
        return Obj(new { waitingForAnswer = question != null, idle = !active });
    });
}
