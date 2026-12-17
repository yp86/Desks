namespace Desks;

internal sealed partial class Store
{
    private string ReviewRequest => Msg("공책의 대상 결과를 원래 지시와 참고 자료에 비추어 리뷰해 주세요.");

    public JObject CreateTaskFlow(JObject data)
    {
        string id = Required(data.Text("requestId"), "요청 ID", 128);
        string name = Required(data.Text("name"), "흐름 이름", 80);
        var input = data.ArrayOf("steps");
        if (!data.ContainsKey("steps") && data.Flag("implementer") && data.Flag("reviewer"))
            input = new JArray(Obj(new { purpose = "implement", provider = data["implementer"] }), Obj(new { purpose = "review", provider = data["reviewer"] }));
        if (input.Count is < 1 or > 5) throw new DeskError("흐름에는 작업을 1개부터 5개까지 넣을 수 있어요.");
        var steps = new JArray();
        foreach (var step in input)
        {
            string purpose = step.Str("purpose"), provider = step.Str("provider");
            int count = steps.Count + 1;
            if (purpose is not ("chat" or "implement" or "review") || !Provider(provider))
                throw new DeskError(Msg("{count}단계의 작업과 담당 AI를 선택해 주세요.", new { count }));
            if (purpose == "review" && steps.Last.Text("provider") == provider)
                throw new DeskError(Msg("{count}단계의 공책 리뷰는 바로 앞 단계와 다른 AI를 선택해 주세요.", new { count }));
            steps.Add(Obj(new { purpose, provider }));
        }
        return Tx(() =>
        {
            var existing = One("SELECT * FROM taskFlows WHERE id=?", id);
            if (existing != null && (existing.Flag("deleted") || existing.Text("name") != name || existing.Text("steps") != Json(steps)))
                throw new DeskError("이미 저장된 흐름이에요. 흐름 목록을 다시 확인해 주세요.");
            if (existing == null) Exec("INSERT INTO taskFlows(id,name,steps) VALUES(?,?,?)", id, name, Json(steps));
            return Obj(new { id, name, steps });
        });
    }

    public bool DeleteTaskFlow(JObject data)
    {
        Exec("UPDATE taskFlows SET deleted=1 WHERE id=?", Required(data.Text("flowId"), "흐름 ID", 128));
        return true;
    }

    public JObject StartTaskFlow(JObject data, JObject? providers = null) => Tx(() =>
    {
        if (data["revision"]?.Type != JTokenType.Integer || !data.ContainsKey("expectedOwner"))
            throw new DeskError("공책 상태가 바뀌었어요. 수신자를 다시 확인해 주세요.");
        string id = data.Str("flowId"), desk = data.Str("deskId");
        var flow = DecodeFlow(One("SELECT * FROM taskFlows WHERE id=?", id).Require("저장된 흐름을 다시 선택해 주세요."));
        string key = FlowRules.Prefix + "start/" + Required(data.Text("requestId"), "요청 ID", 180);
        var existing = One("SELECT f.flowId,r.refId,r.prompt FROM taskFlowRuns f JOIN runs r ON r.id=f.firstRunId WHERE r.requestId=?", key);
        if (existing != null && existing.Text("flowId") != id) throw new DeskError("같은 요청 ID를 다른 흐름에 사용할 수 없어요.");
        if (existing == null)
        {
            if (flow.Flag("deleted")) throw new DeskError("삭제한 흐름은 새로 시작할 수 없어요.");
            if (HeldIds(desk).Length != 0) throw new DeskError("공책의 보류된 지시를 먼저 처리한 뒤 흐름을 시작해 주세요.");
            if (providers != null && flow.Rows("steps").FirstOrDefault(step => !providers.Child(step.Str("provider")).Flag("available")) is { } missing)
                throw new DeskError(Msg("{provider}의 CLI를 연결한 뒤 흐름을 시작해 주세요.", new { provider = ProviderLabel(missing.Text("provider")) }));
        }
        var input = data.Pick("deskId", "revision", "expectedOwner", "prompt", "refId", "files", "workPatternVersion")
            .Assign(flow.Rows("steps").First()).Assign(new { requestId = key, inputOrigin = "typed" });
        if (input.Text("purpose") == "review")
        {
            if (existing == null) CheckBook(TaskOnDesk(desk), data);
            var resultId = existing != null ? existing.Text("refId") :
                One("SELECT id FROM entries WHERE deskId=? AND kind='result' ORDER BY seq DESC LIMIT 1", desk).Text("id");
            if (resultId == null) throw new DeskError("공책에 리뷰할 결과가 있어야 이 흐름을 시작할 수 있어요.");
            if (data.Flag("refId") && data.Text("refId") != resultId) throw new DeskError("리뷰할 결과가 바뀌었어요. 최신 공책을 확인해 주세요.");
            input["refId"] = resultId;
            input.Remove("revision");
            input.Remove("expectedOwner");
            if (input["prompt"].Missing() || input.Text("prompt")?.Trim() == "")
                input.Assign(new { prompt = existing.Text("prompt") ?? ReviewRequest, inputOrigin = "app" });
        }
        var run = Queue(input);
        if (existing == null) Exec("INSERT INTO taskFlowRuns(firstRunId,currentRunId,flowId) VALUES(?,?,?)", run["id"], run["id"], id);
        return run;
    });

    private JObject? TaskFlowForRun(string runId)
    {
        var row = One("SELECT f.*,t.steps FROM taskFlowRuns f JOIN taskFlows t ON t.id=f.flowId WHERE f.currentRunId=?", runId);
        return row == null ? null : DecodeFlow(row);
    }

    private string ReviewPrompt(JObject flow, string prompt) => !flow.Flag("implementationInterrupted") ? prompt :
        prompt + "\n\n" + Msg("종료 확인이 필요했던 구현 실행의 변경은 저장된 변경본에 빠져 있을 수 있어요. 현재 Git 변경도 확인하고, 이번 작업과 관련된 변경을 구분해 검토해 주세요.");

    private string StartNote(JObject? entry)
    {
        if (entry == null || entry.Text("inputOrigin") == "app") return "";
        string text = entry.Str("text").Trim();
        string heading = "\n\n" + Msg("이 흐름을 시작한 지시(이번 작업의 기준):") + "\n";
        if (text.Length <= FlowRules.NoteLimit) return heading + text;
        string clipped = text.Clip(FlowRules.NoteLimit);
        if (char.IsHighSurrogate(clipped[^1])) clipped = clipped[..^1];
        return heading + Msg("아래는 시작 지시의 앞부분이에요. 전체 지시는 아래 기록 ID를 notebook_read의 refId와 entryId에 넣어서 읽어 주세요.") + "\n" +
            Msg("참고할 공책 기록: {id}", new { id = entry["id"] }) + "\n\n" + clipped + "…";
    }

    private JObject QueueNextStep(JObject run, JObject flow, string resultId)
    {
        int index = flow.Int("stepIndex") + 1;
        var step = (JObject)flow.ArrayOf("steps")[index];
        string firstId = flow.Str("firstRunId"), purpose = step.Str("purpose");
        var first = One("SELECT id,text,inputOrigin FROM entries WHERE runId=? AND kind='request'", firstId);
        string note = StartNote(first);
        string prompt = purpose == "review" ? ReviewPrompt(flow, ReviewRequest + note) :
            Msg(purpose == "implement" && run.Text("purpose") == "review"
                ? "직전 공책 리뷰와 원래 요구사항을 확인해 필요한 변경만 반영해 주세요. 고칠 내용이 없으면 파일을 바꾸지 않고 마쳐 주세요."
                : purpose == "implement" ? "원래 지시와 직전 단계 결과를 바탕으로 구현하고 변경 내용과 검증 결과를 남겨 주세요."
                : "원래 지시와 직전 단계 결과를 바탕으로 검토하고, 필요한 논의나 설계 내용을 공책에 남겨 주세요.") + note;
        var input = step.With(new
        {
            deskId = run["deskId"], refId = resultId, requestId = $"{FlowRules.Prefix}step/{firstId}/{index}",
            inputOrigin = "app", workPatternVersion = purpose == "review" ? null : Run(firstId)["workPatternVersion"], prompt
        });
        if (purpose == "review") input["inputAction"] = "review";
        var next = Queue(input, sources: note.Length > 0 ? [first.Str("id")] : []);
        Exec("UPDATE taskFlowRuns SET currentRunId=?,stepIndex=? WHERE firstRunId=?", next["id"], index, firstId);
        return next;
    }
}
