namespace Desks;

internal sealed partial class Store
{
    public JObject BuildDetail(string runId, string deskId, string? id = null) => Read(() =>
    {
        if (Run(runId).Text("deskId") != deskId) throw new DeskError("이 공책의 구현 기록을 선택해 주세요.");
        if (!string.IsNullOrEmpty(id)) return BuildRecord(runId, id);
        var records = All(BuildChain + """
             SELECT id,kind,createdAt,json_extract(body,'$.disposition') disposition,
              coalesce(json_extract(body,'$.attempt.stage'),json_extract(body,'$.method')) stage,
              coalesce(json_extract(body,'$.attempt.provider'),json_extract(body,'$.author'),json_extract(body,'$.provider')) provider,
              json_extract(body,'$.number') number,json_extract(body,'$.role') role,json_extract(body,'$.pass') pass,
              json_type(body,'$.rule')='text' AS rule,json_type(body,'$.environmentError')='text' AS environmentError
            FROM buildRecords WHERE runId IN (SELECT id FROM chain) ORDER BY rowid
            """, runId);
        return BuildState(runId).Pick("units", "issues", "clarifications", "approved", "phase", "message").Assign(new { records });
    });

    public JObject BuildEvidence(string runId, string deskId, int unit) => Read(() =>
    {
        if (Run(runId).Text("deskId") != deskId) throw new DeskError("이 공책의 구현 기록을 선택해 주세요.");
        var approval = BuildState(runId).Rows("approved").FirstOrDefault(a => a.Int("unit") == unit).Require("인수된 단위를 선택해 주세요.");
        if (!approval.Flag("attempt") || approval.Rows("checks").All(c => !c.Flag("provider") || c.Flag("recordId"))) return approval;
        const string records = " FROM buildRecords WHERE runId IN (SELECT id FROM chain) ";
        var receipt = One(BuildChain + " SELECT body" + records + """
            AND kind='receipt' AND json_extract(body,'$.attempt.id')=? AND json_extract(body,'$.disposition')='accepted'
            AND json_extract(body,'$.result.verdict')='approve'
            """, runId, approval["attempt"]);
        var observed = TryParse(receipt.Text("body")).Child("result").Rows("evidence");
        foreach (var c in approval.Rows("checks").Where(c => !c.Flag("recordId")))
        {
            var e = observed.FirstOrDefault(e => Equal(e["criterion"], c["id"]) && Equal(e["method"], c["method"]) && e.Flag("pass") &&
                Equal(e["provider"], c["provider"]) && Equal(e["version"], approval["version"]) && Equal(e["input"], approval["input"]) &&
                (e.Text("method") == "userCheck" || Equal(e["attempt"], approval["attempt"])));
            if (e == null) continue;
            var row = e.Text("method") == "userCheck" ? One(BuildChain + " SELECT id" + records + """
                AND kind='userCheck' AND json_extract(body,'$.version')=? AND json_extract(body,'$.input')=?
                  AND json_extract(body,'$.criterion')=? AND json_extract(body,'$.observation')=? ORDER BY rowid LIMIT 1
                """, runId, e["version"], e["input"], e["criterion"], e["observation"]) :
                One(BuildChain + " SELECT id" + records + "AND kind='verification' AND json_extract(body,'$.attempt')=? AND json_extract(body,'$.proof')=?",
                    runId, e["attempt"], e.Str("proof"));
            if (row != null) c["recordId"] = row["id"];
        }
        return approval;
    });

    public string? BuildCheckpoint(JObject run, JObject patch, string? kind = null, JToken? body = null, string? recordId = null) =>
        Checkpoint(run, (_, _) => patch, kind, body, recordId);

    internal string? Checkpoint(JObject run, Func<string?, JObject, JObject> patch, string? kind = null, object? body = null,
        string? recordId = null) => Tx(() =>
    {
        string runId = run.Str("id");
        var s = BuildState(runId);
        if (s.Child("attempt") is not { } attempt || attempt.Text("id") != run.Child("build").Text("id")) throw new DeskError("종료된 구현 시도예요.");
        string? id = kind == null ? null : RecordBuild(runId, kind, body!, recordId);
        s.Assign(patch(id, s));
        SaveBuild(runId, s);
        return id;
    });

    public JObject RecheckTarget(string runId, int unit, string criterion)
    {
        var s = BuildState(runId);
        if (s.Text("phase") != "done") throw new DeskError("완료한 구현 합의에서만 다시 실행할 수 있어요.");
        var approved = s.Rows("approved").FirstOrDefault(a => a.Int("unit") == unit);
        var check = approved.Rows("checks").FirstOrDefault(c => c.Text("id") == criterion);
        var definition = Unit(s, unit).Rows("criteria").FirstOrDefault(c => c.Text("id") == criterion);
        if (!approved.Flag("input") || check == null || definition.Text("method") != "command") throw new DeskError("다시 실행할 검증 기준을 찾지 못했어요.");
        return Unit(s, unit)!.Pick("prepare").Assign(new { approved, check, definition });
    }

    public JObject RecordRecheck(string runId, int unit, string criterion, JObject body) => Tx(() =>
    {
        var s = BuildState(runId);
        var check = s.Rows("approved").FirstOrDefault(a => a.Int("unit") == unit).Rows("checks").FirstOrDefault(c => c.Text("id") == criterion)
            .Require("다시 실행할 검증 기준을 찾지 못했어요.");
        string recordId = RecordBuild(runId, "verification", body.With(new { role = "recheck", provider = "user" }));
        check.Assign(new { pass = body["pass"], recordId, rechecked = Now() });
        if (body.Flag("tests")) check["tests"] = body["tests"];
        else check.Remove("tests");
        if (body.Flag("error")) check["recheckError"] = body["error"];
        else check.Remove("recheckError");
        SaveBuild(runId, s);
        return body.Pick("pass", "tests").Assign(new { recordId });
    });

    public void RequestBuildStop(string runId, string? message = null) => Tx(() =>
    {
        var s = BuildState(runId);
        if (Run(runId).Text("status") != "running") throw new DeskError("이미 끝난 구현 합의예요.");
        s["stopRequested"] = true;
        if (!s.Flag("attempt") || s.Flag("dispatch"))
        {
            s["dispatch"] = false;
            Pause(s, "blocked", message ?? Msg("원본을 대조하고 중단하는 중이에요."));
        }
        s["lease"] = true;
        SaveBuild(runId, s);
    });
}
