namespace Desks;

internal sealed partial class Store
{
    private const string DuplicateInstruction = "같은 요청 ID를 다른 지시에 사용할 수 없어요.";
    private const string InvalidSeat = "좌석과 작업 종류를 확인해 주세요.";
    internal const string PatternPrefix = "work-pattern/";
    private const string IntakePrefix = "request-intake/";

    private JObject Run(string? id) =>
        One("SELECT * FROM runs WHERE id=?", id).Require("실행 기록을 찾을 수 없어요.");

    private static JObject Source(JObject data, string? purpose, bool independent = false)
    {
        var origin = data.Text("inputOrigin");
        var action = data.Text("inputAction");
        if ((!data["inputOrigin"].Missing() && origin is not ("typed" or "app"))
            || (!data["inputAction"].Missing() && action is not ("review" or "implement" or "independentReview"))
            || (action != null && (origin == null || (action == "independentReview") != independent
                || (action == "review" && purpose is not ("review" or "projectReview"))
                || (action == "implement" && purpose != "implement"))))
            throw new DeskError("입력 출처를 확인해 주세요.");
        return Obj(new { origin, action });
    }

    public JObject Submit(JObject data) => Submit(data, available: true).Run;

    internal (JObject Run, bool Created) Submit(JObject data, bool available)
    {
        string key = Required(data.Text("requestId"), "요청 ID", 256);
        if (key.StartsWith(IntakePrefix, StringComparison.Ordinal) || key.StartsWith(FlowRules.Prefix, StringComparison.Ordinal))
            throw new DeskError("요청 ID를 확인해 주세요.");
        return Tx(() => QueueInstruction(data, available));
    }

    private JObject Queue(JObject data, bool answer = false, bool joint = false,
        IEnumerable<string>? sources = null, string? continuedKind = null) =>
        QueueInstruction(data, true, answer, joint, sources, continuedKind).Run;

    private (JObject Run, bool Created) QueueInstruction(JObject data, bool available, bool answer = false,
        bool joint = false, IEnumerable<string>? sources = null, string? continuedKind = null)
    {
        string deskId = data.Str("deskId"), provider = data.Str("provider");
        string? refId = data.Flag("refId") ? data.Text("refId") : null;
        string? blindReferenceRunId = data.Text("blindReferenceRunId");
        var task = TaskOnDesk(deskId).Require("작업을 찾을 수 없어요.");
        string projectId = task.Str("projectId");
        string purpose = StorageRules.NotebookPurpose(data.Str("purpose"))!;
        if (purpose == "review" && refId == null && !data.ContainsKey("expectedOwner")) purpose = "projectReview";
        bool independentReview = data.Flag("independentReview");
        if ((data.ContainsKey("independentReview") && data["independentReview"]?.Type != JTokenType.Boolean)
            || (independentReview && purpose is not ("review" or "projectReview"))) throw new DeskError(InvalidSeat);
        var source = Source(data, purpose, independentReview);
        string requestId = Required(data.Text("requestId"), "요청 ID", 256);
        bool handoff = source.Flag("action") || (!requestId.StartsWith(FlowRules.Prefix, StringComparison.Ordinal) &&
            refId != null && data.Flag("expectedOwner") && data.Text("expectedOwner") != provider && purpose is "review" or "implement");
        bool eligible = !joint && !handoff && !independentReview &&
            purpose is "auto" or "chat" or "implement" or "review" or "projectReview" &&
            !requestId.StartsWith(IntakePrefix, StringComparison.Ordinal) && !requestId.StartsWith(PatternPrefix, StringComparison.Ordinal)
            && One("SELECT 1 FROM workPatternAnalyses WHERE taskId=?", deskId) == null;
        var workPatternVersion = data["workPatternVersion"];
        if (!workPatternVersion.Missing() && (!eligible || data.Long("workPatternVersion") < 1 ||
            One("SELECT 1 FROM workPatternVersions WHERE projectId=? AND version=?", projectId, workPatternVersion) == null))
            throw new DeskError("작업 방식 판을 확인해 주세요.");
        string patternRequest = workPatternVersion == null ? "auto" : workPatternVersion.Missing() ? "off" : "pinned";
        string prompt = Body(data.Text("prompt"), "지시", 200000);
        if (One("SELECT * FROM runs WHERE requestId=?", requestId) is { } existing)
        {
            var first = One("SELECT id,inputOrigin,inputAction FROM entries WHERE runId=? AND kind IN ('request','answer')", existing["id"]);
            if (first == null || !StorageRules.SameInstruction(existing, first,
                Obj(new { deskId, provider, purpose, independentReview, patternRequest, workPatternVersion, refId, prompt, blindReferenceRunId, source }))
                || !SameFiles(first.Str("id"), data["files"])) throw new DeskError(DuplicateInstruction);
            return (existing, false);
        }
        if (!available) throw new DeskError("선택한 AI의 CLI를 연결한 후 다시 시도해 주세요.");
        if (!Provider(provider) || (!joint && purpose is not ("auto" or "chat" or "implement" or "review" or "projectReview")))
            throw new DeskError(InvalidSeat);
        var seat = One("SELECT * FROM seats WHERE deskId=? AND provider=?", deskId, provider).Require("해당 AI 좌석을 찾을 수 없어요.");
        if (data.Flag("toOwner") || data.ContainsKey("revision")) CheckBook(task, data);
        if (data.Flag("toOwner") && task.Text("owner") != provider) throw new DeskError("공책의 수신자를 확인해 주세요.");
        if (task.Flag("owner") && task.Text("owner") != provider) CancelHeld(deskId, data["cancelHeld"]);
        if (task.Flag("done")) throw new DeskError("완료한 작업을 다시 열어 주세요.");
        if (Closing(deskId)) throw new DeskError(ClosingMessage);
        if (data.ContainsKey("expectedOwner"))
        {
            var latest = One("SELECT id FROM entries WHERE deskId=? AND kind IN ('result','question','error') ORDER BY seq DESC LIMIT 1", deskId);
            if (!Equal(task["owner"], data["expectedOwner"]) ||
                (refId != null && latest.Text("id") != refId && !(joint && purpose is "agreedBuild" or "consensusReview")))
                throw new DeskError("공책의 담당자나 결과가 바뀌었어요. 최신 공책을 확인하고 다시 건네 주세요.");
        }
        if (ActiveRun(deskId) != null) throw new DeskError("현재 작업의 실행 상태를 먼저 확인해 주세요.");
        if (OpenQuestion(deskId) is { } open)
        {
            if (open.Text("id") != data.Text("cancelQuestionId")) throw new DeskError("답변을 기다리는 질문이 있어요.");
            Exec("UPDATE questions SET status='cancelled',updatedAt=? WHERE id=?", Now(), open["id"]);
            Entry(deskId, "user", "activity", Msg("이전 질문을 취소하고 새 지시를 보냈어요."));
        }
        else if (data.Flag("cancelQuestionId")) throw new DeskError("이 질문은 이미 처리됐어요. 책상 상태를 다시 확인해 주세요.");
        if (refId != null && One("SELECT id FROM entries WHERE deskId=? AND id=?", deskId, refId) == null)
            throw new DeskError("이 공책에서 참고할 기록을 선택해 주세요.");
        if (!data["blindReferenceRunId"].Missing() && (joint || independentReview || blindReferenceRunId == null || One("""
            SELECT 1 FROM runs r JOIN jointDesigns j ON j.runId=r.id WHERE r.id=? AND r.deskId=? AND r.purpose='blindChoice'
            AND r.status='completed' AND j.outcome IN ('A','B')
            """, blindReferenceRunId, deskId) == null)) throw new DeskError(Msg("이 공책에서 고른 답을 다시 선택해 주세요."));
        string id = Uid(), time = Now();
        // Pin the path now, revalidate its identity immediately before work.
        string? folder = task.Flag("repositoryId") ? One("SELECT folder FROM repositories WHERE id=?", task["repositoryId"]).Text("folder") : ProjectFolder(projectId);
        string modelKind = joint ? "design" : ModelRules.Role(purpose, continuedKind);
        var pair = ModelSetting(deskId, provider, modelKind) ?? seat;
        string? modelSnapshot = pair != seat && pair.Text("model") == "" ? Json(new { cliDefaults = new[] { modelKind } }) : null;
        if (purpose == "auto")
        {
            var saved = All("SELECT kind,model,effort FROM modelSettings WHERE deskId=? AND provider=?", deskId, provider);
            var settings = Obj(new { legacyModel = seat.Text("model"), cliDefaults = new JArray() });
            foreach (var kind in ModelRules.Main)
            {
                var setting = saved.Find(r => r.Text("kind") == kind);
                settings[kind] = (setting ?? seat).Pick("model", "effort");
                if (setting.Text("model") == "") settings.ArrayOf("cliDefaults").Add(kind);
            }
            if (pair != seat) settings["auto"] = pair.Pick("model", "effort");
            modelSnapshot = Json(settings);
        }
        var pinned = eligible && patternRequest == "auto" ?
            One("SELECT max(version) v FROM workPatternVersions WHERE projectId=?", projectId)!["v"] : workPatternVersion;
        Exec("""
            INSERT INTO runs(id,projectId,deskId,provider,purpose,status,prompt,refId,requestId,model,effort,fast,createdAt,
                updatedAt,autoPurpose,independentReview,folder,modelKind,modelSnapshot,workPatternVersion,workPatternRequest,blindReferenceRunId)
            VALUES(?,?,?,?,?,'queued',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, id, projectId, deskId, provider, purpose, prompt, refId, requestId, pair["model"], pair["effort"], seat["fast"],
            time, time, purpose == "auto", independentReview, folder, modelKind, modelSnapshot, pinned, patternRequest, blindReferenceRunId);
        string entryId = Entry(deskId, "user", answer ? "answer" : "request", prompt, id, null, sources, source);
        Bind(deskId, entryId, data["files"]);
        Exec("UPDATE tasks SET owner=?,revision=revision+1 WHERE id=?", provider, deskId);
        return (Run(id), true);
    }
}
