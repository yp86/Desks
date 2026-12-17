using System.Security.Cryptography;

namespace Desks;

internal sealed partial class Store
{
    private void RecoverDesignSteps()
    {
        string missing = Msg("앱이 종료되어 단계 결과를 받지 못했어요. 다시 시도해 주세요.");
        Exec("UPDATE designSteps SET status='queued',text=? WHERE status='running' AND stage IN ('reviewOpening','reviewExchange')", missing);
        Exec("UPDATE designSteps SET status='failed',text=? WHERE status='running'", missing);
        foreach (var step in All("""
            SELECT s.id,s.text FROM designSteps s JOIN runs r ON r.id=s.runId
            WHERE r.purpose='blindChoice' AND r.status='running' AND s.status='completed'
            """))
        {
            if (Blind.Failure(new JObject(), step.Str("text")) is { } reason)
                Exec("UPDATE designSteps SET status='failed',text=? WHERE id=?", reason, step["id"]);
        }
    }

    public JObject StartDesign(JObject data, JObject providers) => Tx(() =>
    {
        string requestId = Required(data.Text("requestId"), "요청 ID", 256);
        string mode = data["mode"].Missing() ? "joint" : data.Str("mode");
        string purpose = mode switch
        {
            "blind" => "blindChoice", "consensus" => "consensus", "joint" => "jointDesign",
            _ => throw new DeskError("실행 방식을 확인해 주세요.")
        };
        int? maxTurns = mode != "consensus" ? null : data["maxTurns"].Missing() ? 4 : data.Int("maxTurns");
        if (maxTurns is not (null or 2 or 4 or 6)) throw new DeskError("응답 턴 상한은 2, 4, 6 중에서 선택해 주세요.");
        var existing = One("SELECT r.id,j.baseline FROM runs r LEFT JOIN jointDesigns j ON j.runId=r.id WHERE r.requestId=?", requestId);
        if (existing == null)
        {
            foreach (string p in Providers)
                if (!providers.Child(p).Flag("available"))
                    throw new DeskError(mode == "blind" ? Msg("가리고 고르기를 시작하려면 Codex와 Claude를 모두 연결해 주세요.")
                        : p + " CLI를 연결한 후 " + (maxTurns != null ? "합의모드를" : "방향 비교를") + " 시작해 주세요.");
            CancelHeld(data.Str("deskId"), new JArray());
        }
        var run = Queue(data.With(new { requestId, purpose, toOwner = true, cancelQuestionId = (string?)null }), joint: true);
        if (existing != null)
        {
            if (!Same((TryParse(existing.Text("baseline")) as JObject)?["maxTurns"], Token(maxTurns))) throw new DeskError(DuplicateInstruction);
            return run;
        }
        string desk = run.Str("deskId"), id = run.Str("id");
        var task = One("SELECT * FROM tasks WHERE id=?", desk);
        var project = Project(run.Text("projectId")).Assign(new { folder = run["folder"] });
        var seats = CollaborationSeats(desk, providers);
        string[] kinds = mode == "joint" ? ["design", "review"] : ["design"];
        CheckFast(seats, providers, seats.SelectMany(s => kinds.Select(kind => (s.Str("provider"), kind))));
        var seat = ModelRules.StageSeat(seats.First(s => s.Text("provider") == run.Text("provider")), "design");
        BeginDesign(run, seat);
        var baseline = Obj(new { project, task, seats, maxTurns });
        if (mode == "blind") baseline["blindFirst"] = Providers[RandomNumberGenerator.GetInt32(2)];
        Exec("INSERT INTO jointDesigns(runId,baseline,maxTurns) VALUES(?,?,?)", id, Json(baseline), maxTurns);
        Drafts(id, 1);
        return Run(id);
    });

    private void BeginDesign(JObject run, JObject seat)
    {
        var through = One("SELECT max(seq) n FROM entries WHERE deskId=?", run["deskId"]).Long("n");
        Exec("UPDATE runs SET status='running',throughSeq=?,decisionVersion=?,model=?,effort=? WHERE id=?",
            through, DecisionVersion(run.Str("projectId")), seat["model"], seat["effort"], run["id"]);
    }

    public JObject ChooseBlindChoice(JObject data) => Tx(() =>
    {
        string choice = data.Str("choice"), id = data.Str("runId");
        if (choice is not ("A" or "B" or "neither")) throw new DeskError(Msg("고를 답을 확인해 주세요."));
        string desk = Run(id).Str("deskId");
        var round = BlindChoices(desk, id).FirstOrDefault();
        if (round != null && round.Text("status") == "revealed" && round.Text("selected") == choice) return round;
        if (round.Text("status") != "ready") throw new DeskError(Msg("공책을 새로 확인해 주세요. 두 답이 도착한 상태에서만 고를 수 있어요."));
        TaskOnDesk(desk);
        Exec("UPDATE jointDesigns SET outcome=? WHERE runId=?", choice, id);
        var revealed = BlindChoices(desk, id)[0];
        string label = choice == "neither" ? Msg("둘 다 아쉬워요") : Msg("{slot}안 선택", new { slot = choice });
        string body = string.Join("\n\n", revealed.Rows("cards").Select(c => $"{c["slot"]} · {ProviderLabel(c.Text("provider"))}\n{c["text"]}"));
        CompleteRun(id, Obj(new { author = "system", text = label + "\n\n" + body }));
        return revealed;
    });

    public JObject RetryBlindChoice(JObject data) => Tx(() =>
    {
        string id = data.Str("runId");
        var run = Run(id);
        TaskOnDesk(run.Text("deskId"));
        if (run.Text("purpose") != "blindChoice" || run.Text("status") != "running")
            throw new DeskError(Msg("가리고 고르기의 진행 상태가 바뀌었어요. 공책을 다시 확인해 주세요."));
        Exec("UPDATE designSteps SET status='queued',text='',question=NULL WHERE runId=? AND status='failed'", id);
        return BlindChoices(run.Text("deskId"), id)[0];
    });

    private void Drafts(string id, long round)
    {
        foreach (string provider in Providers) DesignStep(id, round, "draft", provider);
    }

    private void DesignStep(string runId, long round, string stage, string provider, string? target = null, int turn = 0, JObject? question = null) =>
        Exec("INSERT INTO designSteps(id,runId,round,stage,provider,targetId,turn,status,question) VALUES(?,?,?,?,?,?,?,?,?)",
            Uid(), runId, round, stage, provider, target, turn, question == null ? "queued" : "question", question == null ? null : Json(question));

    public JObject DesignDetail(string id, JObject? options = null)
    {
        var step = One("SELECT * FROM designSteps WHERE id=?", id).Require("단계를 찾을 수 없어요.");
        if (options.Flag("publicView") && Run(step.Text("runId")).Text("purpose") == "blindChoice")
            throw new DeskError(Msg("가리고 고르기 카드에서 답을 확인해 주세요."));
        foreach (string name in new[] { "question", "answers", "issues" }) step[name] = TryParse(step.Text(name));
        return step;
    }

    public List<JObject> Ledger(string runId)
    {
        var group = Group(runId);
        return Run(runId).Text("purpose") == "consensusReview" ? Parse(group.Str("ledger")).OfType<JObject>().ToList() : RoundLedger(runId, group);
    }

    private JObject Group(string runId) => One("SELECT * FROM jointDesigns WHERE runId=?", runId).Require("합의 기록을 찾을 수 없어요.");
    private List<JObject> RoundLedger(string id, JObject group)
    {
        var ledger = StoredLedger(id, group);
        foreach (var step in All("""
            SELECT rowid,turn,answers FROM designSteps WHERE runId=? AND round=?
            AND stage IN ('version','response') AND answers<>'[]' ORDER BY rowid
            """, id, group["round"]))
        {
            int index = 0;
            foreach (var answer in Parse(step.Str("answers")).OfType<JObject>())
            {
                string issueId = $"Q:{step["rowid"]}:{++index}";
                if (answer.Flag("issueId") || ledger.Any(i => i.Text("id") == issueId)) continue;
                if (!answer.ContainsKey("attempt") && ledger.Any(i => i.Text("state") == "userDecided" &&
                    answer.Text("question") == i.Str("id") + " " + i.Str("topic"))) continue;
                ledger.Add(Obj(new
                {
                    id = issueId, topic = answer["question"], state = "userDecided", decision = answer["text"],
                    decidedTurn = step["turn"], lastTurn = step["turn"], stance = new JObject(), evidence = new JArray()
                }));
            }
        }
        return ledger;
    }
}
