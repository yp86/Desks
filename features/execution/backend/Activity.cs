using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    public List<JObject> Activities(string runId, long after = 0) => All($"""
        SELECT seq,text,createdAt FROM entries WHERE runId=? AND kind='activity' AND {NotSkill} AND seq>? ORDER BY seq LIMIT 100
        """, runId, after);
    public List<JObject> Skills(string runId) => All("""
        SELECT author AS provider,substr(activityType,7) AS kind,text AS name,count(*) AS count FROM entries
        WHERE runId=? AND kind='activity' AND activityType IN ('skill-call','skill-read')
        GROUP BY author,activityType,text ORDER BY author,min(seq)
        """, runId);
    public List<JObject> Subagents(string runId) => All("""
        SELECT author AS provider,text AS name,count(*) AS count FROM entries
        WHERE runId=? AND kind='activity' AND activityType='subagent' GROUP BY author,text ORDER BY author,min(seq)
        """, runId);
    public bool SubagentCoverageLimited(string runId) =>
        One("SELECT 1 FROM entries WHERE runId=? AND kind='activity' AND activityType='subagent-coverage' LIMIT 1", runId) != null;
    public List<JObject> Progress(string runId, long after = 0) => All("""
        SELECT e.seq,e.text,e.author,s.stage,e.designAttempt AS attempt FROM entries e
        LEFT JOIN designSteps s ON s.id=e.designStepId WHERE e.runId=? AND e.activityType='progress'
        AND e.seq>? ORDER BY e.seq LIMIT 100
        """, runId, after);

    public List<JObject> CliOutput(string runId, long after = 0)
    {
        var rows = All("SELECT seq,provider,stream,text,createdAt FROM cliOutput WHERE runId=? AND seq>? ORDER BY seq", runId, after);
        foreach (var row in rows)
            row["text"] = Regex.Replace(row.Str("text"),
                @"(?m)^��ġ ��:(\d+) ����:(\d+)\n((?:\+[^\n]*\n)+)�Ű� ���� ��Ͽ� �μ��� �����ϴ�\.(?=\n +\+ CategoryInfo *: ParserError:[^\n]*\n +\+ FullyQualifiedErrorId *: MissingArgument *$)",
                "위치 줄:$1 문자:$2\n$3매개 변수 목록에 인수가 없습니다.");
        return rows;
    }

    public bool RecordCliOutput(string runId, string provider, string stream, string? value)
    {
        if (value == null || stream is not ("stdout" or "stderr")) return false;
        string text = Desks.CliOutput.Sanitize(value);
        if (text.Length == 0) return false;
        if (text.Length > 8000) text = text[..4000] + "\n…\n" + text[^3997..];
        return Tx(() =>
        {
            long seq = One("SELECT coalesce(max(seq),0)+1 seq FROM cliOutput WHERE runId=?", runId).Long("seq");
            Exec("INSERT INTO cliOutput(runId,seq,provider,stream,text,createdAt) VALUES(?,?,?,?,?,?)", runId, seq, provider, stream, text, Now());
            Exec("DELETE FROM cliOutput WHERE runId=? AND seq<=?", runId, seq - 64);
            return true;
        });
    }

    public bool? Activity(string runId, string? value, string type = "activity", JObject? joint = null)
    {
        string text = Desks.CliOutput.Sanitize(value ?? "").Clip(4000);
        return text == "" ? null : WriteActivity(runId, text, type, joint, null);
    }

    public bool? Skill(JObject run, JObject info)
    {
        string? kind = info.Text("kind");
        string name = (kind == "subagent" ? Desks.CliOutput.Sanitize(info.Str("name")) : info.Str("name").Trim()).Clip(200);
        if (name == "" || kind is not ("call" or "read" or "subagent")) return null;
        return WriteActivity(run.Str("id"), name, kind == "subagent" ? kind : "skill-" + kind, run.Child("joint"), run.Child("build"));
    }

    private bool? WriteActivity(string id, string text, string type, JObject? joint, JObject? build) => Tx<bool?>(() =>
    {
        var run = Run(id);
        if (run.Text("status") != "running") return null;
        var attempt = run.Text("purpose") == "agreedBuild" ? BuildState(id).Child("attempt") : null;
        if (build != null && attempt.Text("id") != build.Text("id")) return null;
        var step = joint == null ? null : One("SELECT provider FROM designSteps WHERE runId=? AND id=? AND attempt=? AND status='running'",
            id, joint["id"], joint["attempt"]);
        if (joint != null && step == null) return null;
        string actor = attempt.Text("provider") ?? step.Text("provider") ?? run.Str("provider");
        string entry = Entry(run.Str("deskId"), actor, "activity", text, id);
        if (type != "activity") Exec("UPDATE entries SET activityType=?,designStepId=?,designAttempt=? WHERE id=?", type, joint?["id"], joint?["attempt"], entry);
        Exec("UPDATE runs SET updatedAt=? WHERE id=?", Now(), id);
        return true;
    });
}
