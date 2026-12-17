namespace Desks;

internal sealed partial class Store
{
    private void Replan(JObject s)
    {
        ClearBuildQuestion(s);
        s.Assign(new
        {
            phase = "plan", attempt = (JObject?)null, dispatch = false, needsPlan = false, planRejections = 0,
            agreedCriteriaVersion = (int?)null, mergeApprovals = new JArray(), lease = ExecutionRules.NeedsWorkspace(s),
            message = Msg("추가 지시와 현재 파일을 확인하고 두 좌석이 단위 기준을 다시 검토해 주세요.")
        });
    }

    private bool CheckReviewer(JObject s)
    {
        var commands = new List<string>();
        int index = 0;
        foreach (var unit in s.Rows("units").Skip(s.Int("unit")))
        {
            string reviewer = index++ > 0 && s.Flag("nextRole") ? Other(s.Str("nextRole")) : s.Str("reviewer");
            if (reviewer != "claude" || !unit.Rows("criteria").Any(c => c.Flag("required") && c.Text("method") == "command")) continue;
            var args = unit.ArrayOf("prepare").OfType<JArray>().Concat(unit.Rows("criteria").Where(c => c.Text("method") == "command").Select(c => c.ArrayOf("argv")));
            commands.AddRange(args.Select(argv => string.Join(" ", argv.Values<string>())));
        }
        if (commands.Count == 0 || Equal(s["claudeCommands"], true)) return true;
        string message = Msg(Equal(s["claudeCommands"], false) ? "Claude 검토 명령이 허용되지 않았어요. 역할이나 확인 기준을 변경해 주세요." :
            "Claude가 이번 구현 합의에서 격리된 사본으로 명령을 실행하며 검토해도 될까요? 예정된 테스트와 준비 명령, 문제를 재현하는 명령을 실행할 수 있어요.");
        Pause(s, "question", message + "\n\n" + Msg("예정된 명령") + "\n\n" + string.Join("\n", commands.Distinct().Select(c => "- " + c)), "implement");
        s["questionKind"] = "reviewPermission";
        return false;
    }

    private static JObject Reserve(JObject s)
    {
        string provider = s.Text("phase") is "plan" or "implement" ? s.Str("writer") : s.Str("reviewer");
        var attempt = Obj(new { id = Uid(), stage = s["phase"], provider, unit = s["unit"], version = s["version"], input = s["input"], criteria = s["criteriaVersion"] });
        s["attempt"] = attempt;
        return attempt;
    }

    private static string BuildKind(string stage) => stage switch { "plan" => "design", "implement" => "implement", _ => "review" };

    public JObject? ClaimBuild(JObject? providers = null) => Tx(() =>
    {
        var rows = All($"""
            SELECT b.runId,b.state,r.folder,r.rowid queueRow FROM buildRuns b JOIN runs r ON r.id=b.runId
            WHERE r.status='running' AND NOT {MergeBusy("r")} ORDER BY coalesce(json_extract(b.state,'$.queuedAt'),r.createdAt),r.rowid
            """).Select(row => (Row: row, State: ParseObject(row.Str("state")))).ToList();
        for (int i = 0; i < rows.Count; i++)
        {
            var (row, s) = rows[i];
            if (!ExecutionRules.CanDispatch(s)) continue;
            string id = row.Str("runId"), folder = row.Str("folder");
            var run = Run(id);
            string queuedAt = s.Text("queuedAt") ?? run.Str("createdAt");
            if (!s.Flag("lease"))
            {
                if (One($"""
                    SELECT 1 FROM runs r WHERE folders_overlap(?,r.folder) AND r.purpose IN ('implement','projectReview')
                      AND (r.status IN ('running','uncertain') OR (r.status='queued' AND NOT {MergeBusy("r")}
                      AND {FlowReady("r")} AND (r.createdAt,r.rowid)<(?,?)))
                    """, folder, Offline(providers), queuedAt, row["queueRow"]) != null) continue;
                bool busy = false;
                for (int j = 0; j < rows.Count; j++)
                {
                    if (j == i) continue;
                    var (peer, other) = rows[j];
                    if (!FileNames.Contains(peer.Str("folder"), folder) && !FileNames.Contains(folder, peer.Str("folder"))) continue;
                    if (other.Flag("lease") || j < i && other.Text("phase") is "implement" or "review" or "plan" or "checkPlan")
                    {
                        busy = true;
                        break;
                    }
                }
                if (busy) continue;
            }
            long version = DecisionVersion(run.Str("projectId"));
            if (version != s.Long("decisionVersion"))
            {
                ReopenPlan(s);
                if (s.ArrayOf("units").Count > 0)
                {
                    Replan(s);
                    s["message"] = Msg("변경된 프로젝트 결정을 기존 기준과 대조해 두 좌석이 다시 확인해 주세요.");
                }
            }
            s["decisionVersion"] = version;
            if (s.Flag("needsPlan")) Replan(s);
            if (s.Text("phase") is "implement" or "review")
            {
                if (AgreedPlan(id, s)) s["agreedCriteriaVersion"] = s["criteriaVersion"];
                else Replan(s);
            }
            if (s.Text("phase") == "implement" && !s.Flag("base") && !CheckReviewer(s)) { SaveBuild(id, s); continue; }
            var attempt = s.Flag("dispatch") ? s.Child("attempt")! : Reserve(s);
            s["dispatch"] = false;
            s["lease"] = true;
            SaveBuild(id, s);
            var seat = s.Rows("seats").First(p => p.Text("provider") == attempt.Text("provider"));
            return run.Assign(ModelRules.StageSeat(seat, BuildKind(attempt.Str("stage"))))
                .Assign(new { sessionId = (string?)null, decisionVersion = version, build = attempt });
        }
        return null;
    });
}
