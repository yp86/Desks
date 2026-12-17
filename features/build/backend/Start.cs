namespace Desks;

internal sealed partial class Store
{
    private static JArray Items(JObject obj, string field)
    {
        if (obj[field] is JArray array) return array;
        var created = new JArray();
        obj[field] = created;
        return created;
    }

    private void CheckBuildFast(List<JObject> seats, JObject? providers, string writer, string reviewer, bool implement, string mode = "start")
    {
        List<(string, string)> roles = [(writer, "design"), (reviewer, "review")];
        if (implement) roles.Add((writer, "implement"));
        CheckFast(seats, providers, roles, mode);
    }

    public JObject StartBuild(JObject data, JObject providers) => Tx(() =>
    {
        string scope = data.Str("scope"), desk = data.Str("deskId");
        if (scope is not ("plan" or "implement") || !data["claudeCommands"].Missing() && data["claudeCommands"]!.Type != JTokenType.Boolean)
            throw new DeskError("진행 범위와 Claude 명령 권한을 확인해 주세요.");
        var ids = data.ArrayOf("followUpIds");
        if (!data["followUpIds"].Missing() && data["followUpIds"] is not JArray || ids.Any(i => i.Type != JTokenType.String) ||
            ids.Values<string>().Distinct().Count() != ids.Count) throw new DeskError("이어갈 확인 항목을 다시 선택해 주세요.");
        var old = One("SELECT id FROM runs WHERE requestId=?", data.Str("requestId"));
        if (old == null)
        {
            if (!Providers.All(p => providers.Child(p).Flag("available"))) throw new DeskError("두 좌석의 CLI를 연결해 주세요.");
            CancelHeld(desk, new JArray());
        }
        var run = Queue(data.With(new { purpose = "agreedBuild", toOwner = true, cancelQuestionId = (string?)null }), joint: true);
        string id = run.Str("id"), writer = run.Str("provider"), reviewer = Other(writer);
        var requestedIds = new JArray(ids.Values<string>().Order(StringComparer.Ordinal));
        if (old != null)
        {
            var saved = BuildState(id);
            var initial = saved.ContainsKey("initialPermission") ? saved["initialPermission"] : saved["claudeCommands"];
            var follow = saved.Child("followUpScope") ?? saved.Child("originalFollowUpScope");
            var prior = saved.Child("requestedCriterionEdit");
            var edit = data.Child("criterionEdit");
            if (!Equal(follow.ArrayOf("requestedIds"), requestedIds) || !Same(prior?["itemId"], edit?["itemId"]) ||
                !Same(prior?["expect"], edit?["expect"]) || saved.Text("scope") != scope ||
                !data["claudeCommands"].Missing() && !Equal(initial, data["claudeCommands"]) ||
                (saved["fromDesign"].Missing() ? saved.Flag("design") : saved.Flag("fromDesign")) != data.Flag("fromDesign"))
                throw new DeskError("요청 ID의 시작 조건이 달라요.");
            return run;
        }
        var latest = One("""
            SELECT id,folder,purpose,status,prompt,refId,resultEntryId FROM runs WHERE deskId=?
            AND rowid<(SELECT rowid FROM runs WHERE id=?) ORDER BY rowid DESC LIMIT 1
            """, desk, id);
        var references = new List<JObject>();
        var design = AdoptedDesign(run, latest, data, references);
        var seats = CollaborationSeats(desk, providers);
        CheckBuildFast(seats, providers, writer, reviewer, scope == "implement");
        long version = DecisionVersion(run.Str("projectId"));
        bool? permission = data["claudeCommands"].Missing() ?
            Project(run.Text("projectId")).Flag("claudeCommands") ? true : null : data.Flag("claudeCommands");
        var s = Obj(new
        {
            phase = "plan", writer, reviewer, unit = 0, units = new JArray(), criteriaVersion = 0, attempt = (JObject?)null,
            verdicts = 0, planRejections = 0, agreedCriteriaVersion = (int?)null, issues = new JArray(), approved = new JArray(),
            version = (string?)null, input = (string?)null, number = 0, lease = false, @base = (string?)null, expected = (string?)null,
            workspace = (string?)null, message = "", nextRole = (string?)null, clarifications = new JArray(), autoInputs = 0,
            scope, fromDesign = data.Flag("fromDesign"), initialPermission = permission, claudeCommands = permission, references, design,
            seats, decisionVersion = version, stamp = Uid(), parentGoal = ParentGoalForTask(desk)
        });
        ContinueBuild(run, s, data, latest, requestedIds);
        PinBuildInputs(s, run, design, references);
        if (data.Child("criterionEdit") is { } criterionEdit) PinCriterionEdit(s, ids, criterionEdit);
        Exec("INSERT INTO buildRuns VALUES(?,?)", id, Json(s));
        Exec("UPDATE runs SET status='running',decisionVersion=?,throughSeq=(SELECT max(seq) FROM entries WHERE deskId=?) WHERE id=?", version, desk, id);
        return Run(id);
    });

    private JObject? AdoptedDesign(JObject run, JObject? latest, JObject data, List<JObject> references)
    {
        string? adopted = null;
        var visited = new HashSet<string>();
        for (string? id = run.Text("refId"); id != null && visited.Add(id);)
        {
            var item = One("""
                SELECT e.id,e.kind,e.author,e.runId,r.refId,r.purpose,r.status,r.resultEntryId,j.outcome
                FROM entries e JOIN runs r ON r.id=e.runId LEFT JOIN jointDesigns j ON j.runId=r.id WHERE e.id=? AND e.deskId=?
                """, id, run["deskId"]);
            if (item != null && item.Text("kind") == "error" && item.Text("purpose") == "agreedBuild" &&
                item.Text("status") == "cancelled" && item.Text("resultEntryId") == id &&
                (id != run.Text("refId") || latest.Text("id") == item.Text("runId") &&
                 (data.ArrayOf("followUpIds").Count > 0 || data.Text("scope") == "implement" && run.Text("prompt") == latest.Text("prompt"))) &&
                BuildState(item.Str("runId")).Flag("cancelledFollowUps"))
            {
                id = item.Text("refId");
                continue;
            }
            if (item == null || item.Text("kind") != "result")
            {
                if (id == run.Text("refId")) throw new DeskError("같은 공책의 결과를 선택해 주세요.");
                break;
            }
            if (item.Text("purpose") == "consensus")
            {
                if (item.Text("outcome") is not ("agreed" or "userDecided")) throw new DeskError("미합의 설계로 구현을 시작할 수 없어요.", "unagreed_design");
                adopted = id;
                break;
            }
            references.Add(item.Pick("id", "author", "runId", "purpose"));
            id = item.Text("refId");
        }
        if (data.Flag("fromDesign") && (adopted == null || adopted != run.Text("refId"))) throw new DeskError("이 공책에서 채택된 설계를 선택해 주세요.");
        if (adopted == null) return null;
        var accepted = One("""
            SELECT j.runId sourceRun,j.outcome,j.round,a.provider reviewer,v.provider author,v.id,v.text
            FROM jointDesigns j JOIN runs r ON r.id=j.runId JOIN designSteps a ON a.runId=r.id AND a.round=j.round AND a.verdict='agree'
            JOIN designSteps v ON v.id=a.targetId WHERE r.resultEntryId=? AND r.deskId=? AND j.outcome IN ('agreed','userDecided')
            """, adopted, run["deskId"]).Require("이 공책에서 채택된 최신 설계를 선택해 주세요.");
        var decisions = Ledger(accepted.Str("sourceRun")).Where(i => i.Text("state") == "userDecided");
        var answers = All("SELECT provider,stage,answers FROM designSteps WHERE runId=? AND round=? AND answers<>'[]' ORDER BY rowid",
            accepted["sourceRun"], accepted["round"]);
        foreach (var a in answers) a["answers"] = Parse(a.Str("answers"));
        return accepted.Assign(new { entryId = adopted, hash = Archive.Digest(accepted.Str("text")), decisions, answers });
    }

    private void PinBuildInputs(JObject s, JObject run, JObject? design, List<JObject> references)
    {
        List<JObject> following = design == null ? [] : All("""
            SELECT e.id,e.text FROM entries e WHERE e.deskId=? AND e.seq>? AND e.runId IS NOT ? AND e.author='user'
            AND e.kind IN ('request','answer','supplement') AND NOT EXISTS (SELECT 1 FROM supplements s WHERE s.entryId=e.id AND s.status='withdrawn')
            ORDER BY e.seq
            """, run["deskId"], GetEntry(design.Text("entryId"))?["seq"], run["id"]);
        var entries = new List<string>();
        var clarifications = Items(s, "clarificationEntryIds");
        foreach (var entry in following)
        {
            s.ArrayOf("clarifications").Add(entry.Str("text"));
            entries.Add(entry.Str("id"));
            clarifications.Add(entry.Str("id"));
        }
        entries.AddRange(All("SELECT id FROM entries WHERE runId IN (?,?) AND author='user' ORDER BY seq", run["id"], design?["sourceRun"]).Select(e => e.Str("id")));
        foreach (var r in references)
            entries.AddRange(All("SELECT id FROM entries WHERE runId=? AND kind='request'", r["runId"]).Select(e => e.Str("id")));
        s["requestEntryId"] = One("SELECT id FROM entries WHERE runId=? AND kind='request'", run["id"]).Text("id");
        s["notebookReferenceEntryIds"] = new JArray(entries.Concat(clarifications.Values<string>())
            .Concat(design.Rows("answers").SelectMany(a => a.Rows("answers").Select(v => v.Text("referenceInputId"))))
            .Where(v => !string.IsNullOrEmpty(v)).Distinct());
        var attached = All("""
            SELECT id FROM attachments WHERE deskId=? AND entryId IN (SELECT value FROM json_each(?))
            ORDER BY (SELECT seq FROM entries WHERE entries.id=attachments.entryId),position
            """, run["deskId"], Json(entries));
        s["attachmentIds"] = new JArray(s.ArrayOf("attachmentIds").Values<string>().Concat(attached.Select(a => a.Text("id"))).Distinct());
    }
}
