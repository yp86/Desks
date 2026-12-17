namespace Desks;

internal sealed partial class Store
{
    private const string NotSkill = "(activityType IS NULL OR activityType NOT IN ('skill-call','skill-read','subagent'))";
    private string SummaryModel => Setting("summaryModel") ?? "gpt-6.1-terra";
    private string SummaryEffort => Setting("summaryEffort") ?? "high";

    private static JObject DecodeFlow(JObject row)
    {
        row["steps"] = Parse(row.Str("steps"));
        return row;
    }

    private List<JObject> TaskCards(string? deskId)
    {
        var tasks = All("""
            SELECT t.*,b.alias,b.name repositoryName,coalesce(b.folder,p.folder) folder,
            EXISTS(SELECT 1 FROM requestLinks l WHERE l.taskId=t.id) AS hasRequestOrigin,
            (SELECT l.closePublicationId FROM requestLinks l WHERE l.taskId=t.id) AS closePublicationId
            FROM tasks t JOIN projects p ON p.id=t.projectId LEFT JOIN repositories b ON b.id=t.repositoryId ORDER BY t.rowid
            """);
        var goals = tasks.ToDictionary(t => t.Str("id"), Goals);
        foreach (var t in tasks)
        {
            var id = t.Str("id");
            var projectId = t.Str("projectId");
            var closure = t.Flag("done") && t.Flag("closePublicationId") ? RequestClosure(projectId, id) : null;
            t.Remove("closePublicationId");
            t.Assign(new
            {
                hasRequestOrigin = t.Flag("hasRequestOrigin"), done = t.Flag("done"),
                goalItems = NotebookGoals(t, goals[id], goals.GetValueOrDefault(t.Str("parentTaskId"))),
                requestAttention = closure.Flag("statusDone") && !closure.Flag("delivered")
            });
            if (id == deskId) t.Assign(new
            {
                deferReason = DeferReason(t), deleteReason = DeleteReason(id), externalRequest = RequestRecord(projectId, id)
            });
        }
        return tasks;
    }

    private IEnumerable<JObject> RunCards(bool compact, string? deskId)
    {
        string fields = deskId == null ? "r.*" :
            "r.id,r.deskId,r.projectId,r.provider,r.model,r.effort,r.fast,r.purpose,r.modelKind,r.independentReview,r.workPatternVersion,r.workPatternSelection,r.workPatternSent,r.status,r.createdAt,r.updatedAt,r.refId,r.resultEntryId,r.sessionId,r.contextPercent";
        var rows = compact ? All($"""
        SELECT (SELECT outcome FROM jointDesigns j WHERE j.runId=r.id) outcome,{fields},
        (SELECT count(*) FROM entries e WHERE e.runId=r.id AND kind='activity' AND {NotSkill}) activityCount,
        (SELECT max(seq) FROM cliOutput WHERE runId=r.id) cliOutputSeq,
        (SELECT max(seq) FROM entries e WHERE e.runId=r.id AND activityType='progress') progressSeq,
        CASE WHEN ? IS NULL OR r.deskId=? THEN
          (SELECT json_group_array(DISTINCT text) FROM entries e WHERE e.runId=r.id AND kind='activity' AND activityType IN ('skill-call','skill-read')) END skillNames,
        CASE WHEN ? IS NULL OR r.deskId=? THEN
          (SELECT count(*) FROM entries e WHERE e.runId=r.id AND kind='activity' AND activityType='subagent') END subagentCount,
        CASE WHEN r.status IN ('running','uncertain') AND (? IS NULL OR ? IN ('office',r.projectId)) THEN
          (SELECT text FROM entries e WHERE e.runId=r.id AND kind='activity' AND {NotSkill}
            AND activityType IS NOT 'codex-retry' ORDER BY seq DESC LIMIT 1) END latestActivity,
        -- An unconfirmed exit has no known cause, so the list shows when the run was last seen working.
        CASE WHEN r.status='uncertain' THEN (SELECT createdAt FROM entries e WHERE e.runId=r.id AND kind='activity' AND {NotSkill}
            AND activityType IS NOT 'codex-retry' ORDER BY seq DESC LIMIT 1) END latestActivityAt
        FROM runs r ORDER BY r.rowid
        """, deskId, deskId, deskId, deskId, deskId, deskId)
            : All("SELECT * FROM runs ORDER BY rowid");
        foreach (var run in rows)
        {
            if (run.Text("purpose") == "blindChoice")
            {
                yield return run.Pick("id", "deskId", "projectId", "purpose", "status", "createdAt", "updatedAt", "resultEntryId")
                    .Assign(new { provider = (string?)null, skillNames = new JArray() });
                continue;
            }
            run.Remove("modelSnapshot");
            if (compact) run["skillNames"] = TryParse(run.Text("skillNames")) ?? new JArray();
            yield return run;
        }
    }

    public JObject Snapshot(JObject? options = null) => Read(() =>
    {
        bool summaries = options.Flag("summaries"), compact = options.Flag("compact");
        string? deskId = options.Text("deskId");
        var repositories = All("""
            SELECT id,projectId,name,alias,folder,type,branch,"commit"
            FROM repositories WHERE status='active' ORDER BY rowid
            """).ToLookup(r => r.Str("projectId"));
        var projects = All("SELECT id,name,folder,createdAt,goal,referenceFolders,claudeCommands FROM projects ORDER BY rowid");
        foreach (var p in projects) p.Assign(new
        {
            repositories = repositories[p.Str("id")], referenceFolders = Parse(p.Str("referenceFolders")), claudeCommands = p.Flag("claudeCommands")
        });

        string entries = summaries ? "SELECT * FROM entries e" : FullEntries;
        if (compact) entries += " WHERE (e.kind<>'activity' OR e.runId IS NULL)";
        if (compact && deskId != null) entries += " AND (e.deskId=? OR e.seq IN (SELECT MAX(seq) FROM entries WHERE kind<>'activity' GROUP BY deskId))";
        var flow = deskId == null ? null : One("""
            SELECT f.*,t.name,t.steps,r.status,r.purpose
            FROM taskFlowRuns f JOIN taskFlows t ON t.id=f.flowId JOIN runs r ON r.id=f.currentRunId
            WHERE r.id=(SELECT id FROM runs WHERE deskId=? ORDER BY rowid DESC LIMIT 1)
            """, deskId);
        if (flow != null) DecodeFlow(flow)["resume"] = FlowRules.ResumeKind(flow, flow);
        return Obj(new
        {
            projects, notebookReferences = ReferenceLinks(deskId),
            taskFlows = All("SELECT id,name,steps FROM taskFlows WHERE NOT deleted ORDER BY rowid").Select(DecodeFlow),
            taskFlowRun = flow, tasks = TaskCards(deskId),
            globalSettings = new
            {
                language = Language, newConversationProvider = ConversationProvider, summaryModel = SummaryModel, summaryEffort = SummaryEffort,
                markdownOpener = Setting("markdownOpener") ?? "desks", fileOpenerRules = FileOpenerRules(), seatCharactersHidden = Setting("seatCharactersHidden") == "true"
            },
            builds = All("""
                SELECT b.runId,b.state,a.status summaryStatus,a.model summaryModel,a.effort summaryEffort,a.result summaryResult,a.resultModel,a.resultEffort,a.error summaryError
                FROM buildRuns b JOIN runs r ON r.id=b.runId LEFT JOIN buildSummaries a ON a.runId=b.runId
                WHERE r.status IN ('queued','running','uncertain') OR r.deskId=? OR (json_extract(b.state,'$.phase')='unresolved' AND r.rowid=(SELECT max(t.rowid) FROM runs t WHERE t.deskId=r.deskId))
                """, deskId).Select(BuildCard),
            seats = All("SELECT deskId,provider,model,effort,fast,sessionId,cursor,decisionVersion FROM seats ORDER BY rowid"),
            modelSettings = All("SELECT * FROM modelSettings"),
            designSteps = All("""
                SELECT s.id,s.runId,s.round,s.turn,s.stage,s.provider,s.targetId,s.status,s.attempt,s.verdict,
                coalesce(json_array_length(s.question,'$.issues'),0) AS issueCount,
                coalesce((SELECT json_extract(value,'$.fast') FROM json_each(j.baseline,'$.seats')
                  WHERE json_extract(value,'$.provider')=s.provider),0) AS fast
                FROM designSteps s JOIN runs r ON r.id=s.runId JOIN jointDesigns j ON j.runId=r.id
                WHERE r.purpose<>'blindChoice' AND (r.status='running' OR r.deskId=?) ORDER BY s.rowid
                """, deskId),
            blindChoices = BlindChoices(deskId),
            consensus = All("""
                SELECT j.runId,j.maxTurns,j.round,r.purpose,
                CASE WHEN r.purpose='consensus' THEN j.ledger END ledger FROM jointDesigns j JOIN runs r ON r.id=j.runId
                WHERE r.purpose IN ('consensus','consensusReview') AND (r.status='running' OR r.deskId=?) ORDER BY j.rowid
                """, deskId).Select(LedgerSummary),
            entries = All(entries + " ORDER BY e.seq", compact && deskId != null ? [deskId] : []).Select(row => EntryView(row, summaries)),
            runs = RunCards(compact, deskId),
            attachments = All("SELECT id,deskId,name,mime,length(bytes) size,entryId FROM attachments WHERE entryId IS NOT NULL ORDER BY position"),
            supplements = All("SELECT * FROM supplements ORDER BY rowid"),
            questions = All("SELECT * FROM questions ORDER BY rowid").Select(QuestionView),
            decisions = projects.SelectMany(p => DecisionsAt(p.Str("id"), 9007199254740991L, true))
        });
    });
}
