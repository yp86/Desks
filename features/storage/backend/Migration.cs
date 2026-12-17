namespace Desks;

internal sealed partial class Store
{
    private int Version => One("PRAGMA user_version").Int("user_version");
    private bool Table(string name) => One("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", name) != null;

    private bool Column(string table, string name) =>
        One("SELECT 1 FROM pragma_table_info(?) WHERE name=?", table, name) != null;

    // Definitions are constants in this migration. Never accept identifiers from a request.
    private void Add(string table, params string[] definitions)
    {
        foreach (var definition in definitions)
            if (!Column(table, definition.Split(' ')[0])) Exec($"ALTER TABLE {table} ADD COLUMN {definition}");
    }

    private void Migrate(string? locale)
    {
        if (Version > 6) throw new DeskError("더 새로운 Desks가 저장한 공책이에요. 업데이트한 뒤 다시 열어 주세요.");
        Exec(Messages.Resource("Notebook.sql"));
        if (Version < 1) Tx(() =>
        {
            foreach (var row in All("SELECT id,artifacts FROM entries WHERE artifacts IS NOT NULL"))
                SaveArtifacts(row.Str("id"), ParseObject(row.Str("artifacts")));
            Exec("PRAGMA user_version=1");
        });
        if (Version < 2) Tx(() => Exec("ALTER TABLE projects ADD COLUMN goal TEXT NOT NULL DEFAULT ''; PRAGMA user_version=2"));
        Add("projects", "referenceFolders TEXT NOT NULL DEFAULT '[]'", "claudeCommands INTEGER NOT NULL DEFAULT 0");
        Add("cliUsage", "reportedCostUsd REAL", "effort TEXT", "modelKind TEXT");
        Add("questions", "questions TEXT NOT NULL DEFAULT '[]'");
        Add("tasks", "revision INTEGER NOT NULL DEFAULT 0");
        Add("requestSettings", "pollIntervalSeconds INTEGER NOT NULL DEFAULT 60");
        Add("requestLinks", "drawerNote TEXT NOT NULL DEFAULT ''", "intakePending INTEGER NOT NULL DEFAULT 0");
        if (Column("requestLinks", "rejectPublicationId"))
            Exec("ALTER TABLE requestLinks RENAME COLUMN rejectPublicationId TO closePublicationId");
        Add("requestLinks", "closePublicationId TEXT", "closeKind TEXT", "acceptedReplies TEXT NOT NULL DEFAULT '[]'");
        Add("tasks", "deferredAt TEXT CHECK (deferredAt IS NULL OR done=0)");
        // An intentionally reopened request must stay open.
        if (!Column("requestLinks", "closePending")) Tx(() => Exec("""
            ALTER TABLE requestLinks ADD COLUMN closePending INTEGER NOT NULL DEFAULT 0;
                    UPDATE requestLinks AS l SET closePending=1
                    WHERE closePublicationId IS NOT NULL AND EXISTS(
                      SELECT 1 FROM tasks WHERE id=l.taskId AND NOT done AND deferredAt IS NULL
                    ) AND NOT EXISTS(SELECT 1 FROM runs WHERE deskId=l.taskId AND status IN ('queued','running','uncertain'))
                      AND NOT EXISTS(SELECT 1 FROM questions WHERE deskId=l.taskId AND status='open')
                      AND EXISTS(SELECT 1 FROM requestOperations s WHERE s.publicationId=l.closePublicationId AND s.kind='status'
                        AND (s.state IN ('sending','unknown') OR (s.state='succeeded' AND EXISTS(
                          SELECT 1 FROM requestOperations r WHERE r.publicationId=s.publicationId AND r.kind='reply'
                            AND r.state IN ('pending','sending') AND r.code IS NULL))))
            """));
        Tx(() =>
        {
            Add("tasks", "repositoryId TEXT REFERENCES repositories(id)", "parentTaskId TEXT REFERENCES tasks(id)",
                "parentGoalId TEXT CHECK ((parentTaskId IS NULL) = (parentGoalId IS NULL))");
            Exec("CREATE UNIQUE INDEX IF NOT EXISTS task_parent_goal ON tasks(parentTaskId,parentGoalId) WHERE parentTaskId IS NOT NULL");
            if (!Column("runs", "folder"))
                Exec("ALTER TABLE runs ADD COLUMN folder TEXT; UPDATE runs SET folder=(SELECT folder FROM projects WHERE id=runs.projectId)");
            Exec("""
                DROP INDEX IF EXISTS active_writer;
                        CREATE UNIQUE INDEX IF NOT EXISTS active_folder_writer ON runs(folder)
                          WHERE purpose='implement' AND status IN ('running','uncertain')
                """);
        });
        if (!Table("notebookSearchBodies")) Tx(() =>
        {
            Exec("CREATE TABLE notebookSearchBodies (seq INTEGER PRIMARY KEY REFERENCES entries(seq) ON DELETE CASCADE, body TEXT NOT NULL)");
            long after = 0;
            while (true)
            {
                var batch = All("SELECT seq,kind,text FROM entries WHERE seq>? AND kind IN " +
                    "('request','supplement','question','answer','result','error') ORDER BY seq LIMIT 100", after);
                if (batch.Count == 0) break;
                foreach (var row in batch)
                {
                    after = row.Long("seq");
                    IndexEntry(after, row.Str("kind"), row.Str("text"));
                }
            }
        });
        Add("runs", "autoPurpose INTEGER NOT NULL DEFAULT 0", "contextPercent INTEGER",
            "independentReview INTEGER NOT NULL DEFAULT 0", "workPatternVersion INTEGER", "workPatternRequest TEXT",
            "workPatternSelection TEXT", "workPatternSent TEXT", "blindReferenceRunId TEXT");
        Add("entries", "inputOrigin TEXT", "inputAction TEXT");
        Add("supplements", "withdrawnSeq INTEGER");
        Tx(() => Add("runs", "modelKind TEXT", "modelSnapshot TEXT"));
        Add("seats", "contextHashes TEXT");
        Tx(() =>
        {
            Add("seats", "fast INTEGER NOT NULL DEFAULT 0");
            Add("runs", "fast INTEGER NOT NULL DEFAULT 0");
        });
        if (!Column("entries", "activityType")) Tx(() => Exec("""
            ALTER TABLE entries ADD COLUMN activityType TEXT;
                    ALTER TABLE entries ADD COLUMN designStepId TEXT REFERENCES designSteps(id);
                    ALTER TABLE entries ADD COLUMN designAttempt INTEGER;
                    CREATE INDEX entry_progress ON entries(runId,seq) WHERE activityType='progress'
            """));
        if (Version < 3) AddConsensus();
        Tx(() =>
        {
            Exec(Messages.Resource("Build.sql"));
            if (Version < 4) Exec("PRAGMA user_version=4");
        });
        Tx(() =>
        {
            if (Setting("language") is not ("en" or "ko")) Set("language", Messages.Default(locale));
            if (!Column("buildSummaries", "effort")) Exec("""
                ALTER TABLE buildSummaries ADD COLUMN effort TEXT NOT NULL DEFAULT 'low';
                          ALTER TABLE buildSummaries ADD COLUMN resultEffort TEXT;
                          UPDATE buildSummaries SET resultEffort='low' WHERE result IS NOT NULL
                """);
            Add("buildSummaries", "settingsScope TEXT");
        });
        if (Version < 5) Tx(() => Exec("""
            DELETE FROM decisionSources WHERE entryId IN (SELECT id FROM entries WHERE deskId IN (SELECT id FROM projects) AND kind<>'goal');
                    DELETE FROM entryArtifacts WHERE entryId IN (SELECT id FROM entries WHERE deskId IN (SELECT id FROM projects) AND kind<>'goal');
                    DELETE FROM supplements WHERE runId IN (SELECT id FROM runs WHERE deskId=projectId);
                    DELETE FROM questions WHERE runId IN (SELECT id FROM runs WHERE deskId=projectId);
                    DELETE FROM generatedImages WHERE runId IN (SELECT id FROM runs WHERE deskId=projectId);
                    DELETE FROM cliUsage WHERE runId IN (SELECT id FROM runs WHERE deskId=projectId);
                    DELETE FROM entries WHERE id IN (SELECT id FROM entries WHERE deskId IN (SELECT id FROM projects) AND kind<>'goal');
                    DELETE FROM runs WHERE deskId=projectId;
                    UPDATE seats SET sessionId=NULL, cursor=0, decisionVersion=0, contextHashes=NULL
                      WHERE deskId IN (SELECT id FROM projects);
                    PRAGMA user_version=5;
            """));
        if (Version < 6) Tx(() =>
        {
            foreach (var row in All("SELECT id,text FROM entries WHERE kind='activity' AND activityType='subagent'"))
            {
                string safe = Desks.CliOutput.Sanitize(row.Str("text"));
                if (safe != row.Text("text")) Exec("UPDATE entries SET text=? WHERE id=?", safe == "" ? "—" : safe, row["id"]);
            }
            Exec("PRAGMA user_version=6");
        });
        Tx(() =>
        {
            if (!Column("taskFlows", "steps")) Exec("""
                ALTER TABLE taskFlows ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
                        UPDATE taskFlows SET steps=json_array(json_object('purpose','implement','provider',implementer),json_object('purpose','review','provider',reviewer));
                        ALTER TABLE taskFlows DROP COLUMN implementer;
                        ALTER TABLE taskFlows DROP COLUMN reviewer;
                """);
            Add("taskFlows", "deleted INTEGER NOT NULL DEFAULT 0");
            Add("taskFlowRuns", "implementationInterrupted INTEGER NOT NULL DEFAULT 0");
            if (!Column("taskFlowRuns", "stepIndex")) Exec("""
                ALTER TABLE taskFlowRuns ADD COLUMN stepIndex INTEGER NOT NULL DEFAULT 0;
                        UPDATE taskFlowRuns SET stepIndex=1 WHERE currentRunId IN (SELECT id FROM runs WHERE purpose='review');
                """);
        });
        DesignIndex();
        Add("tasks", "goalItems TEXT");
        db.CreateFunction("folders_overlap", (string a, string b) =>
            FileNames.Contains(a, b) || FileNames.Contains(b, a) ? 1 : 0);
        if (!Column("attachments", "inReply")) Tx(() =>
        {
            Add("attachments", "inReply INTEGER NOT NULL DEFAULT 0");
            foreach (var row in All("SELECT deskId,text FROM entries WHERE kind IN ('question','result') AND instr(text,'/api/attachment?')>0"))
                KeepReplyImages(row.Str("deskId"), row.Str("text"));
        });
        PruneUploads();
        Tx(() =>
        {
            foreach (var provider in Providers)
            {
                Exec("INSERT OR IGNORE INTO seats(deskId,provider) SELECT id,? FROM projects", provider);
                Exec("""
                    INSERT OR IGNORE INTO seats(deskId,provider,model,effort,fast)
                    SELECT t.id,s.provider,s.model,s.effort,s.fast FROM tasks t JOIN seats s ON s.deskId=t.projectId AND s.provider=?
                    """, provider);
            }
        });
    }

    private void AddConsensus()
    {
        // SQLite ignores a change of foreign_keys while a transaction is active.
        Exec("PRAGMA foreign_keys=OFF");
        try
        {
            Tx(() =>
            {
                if (!Column("jointDesigns", "ledger")) Exec("""
                    ALTER TABLE jointDesigns ADD COLUMN maxTurns INTEGER;
                              ALTER TABLE jointDesigns ADD COLUMN ledger TEXT NOT NULL DEFAULT '[]';
                              ALTER TABLE jointDesigns ADD COLUMN outcome TEXT
                    """);
                if (!Column("designSteps", "turn"))
                {
                    Exec("""
                        CREATE TABLE designStepsNew (
                            id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES jointDesigns(runId), round INTEGER NOT NULL,
                            stage TEXT NOT NULL, provider TEXT NOT NULL, targetId TEXT REFERENCES designSteps(id),
                            status TEXT NOT NULL DEFAULT 'queued', attempt INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '',
                            question TEXT, answers TEXT NOT NULL DEFAULT '[]', turn INTEGER NOT NULL DEFAULT 0, verdict TEXT, issues TEXT,
                            UNIQUE(runId,round,turn,stage,provider));
                                    INSERT INTO designStepsNew(rowid,id,runId,round,stage,provider,targetId,status,attempt,text,question,answers) SELECT rowid,id,runId,round,stage,provider,targetId,status,attempt,text,question,answers FROM designSteps;
                                    DROP TABLE designSteps;
                                    ALTER TABLE designStepsNew RENAME TO designSteps
                        """);
                    if (One("PRAGMA foreign_key_check(designSteps)") != null || One("PRAGMA foreign_key_check(entries)") != null)
                        throw new DeskError("공책 데이터의 연결을 확인하지 못해 업데이트를 되돌렸어요.");
                }
                Exec("PRAGMA user_version=3");
            });
        }
        finally { Exec("PRAGMA foreign_keys=ON"); }
    }

    private void DesignIndex()
    {
        db.CreateFunction("design_search_parts", (string status, string text, string? question, string answers) =>
            NotebookSearch.Parts(status, text, question, answers));
        const string insert = """
            INSERT INTO designSearchBodies(stepId,part,body)
            SELECT s.id,p.key,p.value FROM {0} s,json_each(design_search_parts(s.status,s.text,s.question,s.answers)) p
            WHERE p.value<>''
            """;
        Tx(() =>
        {
            bool current = Setting("designSearchVersion") == "2";
            if (!Table("designSearchBodies"))
            {
                Exec("""
                    CREATE TABLE designSearchBodies (
                              stepId TEXT NOT NULL REFERENCES designSteps(id) ON DELETE CASCADE, part TEXT NOT NULL, body TEXT NOT NULL,
                              PRIMARY KEY(stepId,part)) WITHOUT ROWID;
                    """);
                Exec(string.Format(insert, "designSteps"));
            }
            else if (!current)
            {
                const string grouped = """
                    (SELECT s.* FROM designSteps s WHERE EXISTS (SELECT 1 FROM json_each(s.answers) a
                    WHERE json_array_length(a.value,'$.questions')>0) OR json_array_length(s.question,'$.questions')>0)
                    """;
                Exec($"DELETE FROM designSearchBodies WHERE stepId IN (SELECT id FROM {grouped})");
                Exec(string.Format(insert, grouped));
            }
            if (!current) Set("designSearchVersion", "2");
            Exec("""
                CREATE TRIGGER IF NOT EXISTS indexDesignInsert AFTER INSERT ON designSteps
                        WHEN NEW.question IS NOT NULL OR NEW.text<>'' OR NEW.answers<>'[]' BEGIN INSERT INTO designSearchBodies(stepId,part,body)
                      SELECT NEW.id, p.key, p.value FROM json_each(
                        design_search_parts(NEW.status,NEW.text,NEW.question,NEW.answers)) p WHERE p.value<>''; END;
                        CREATE TRIGGER IF NOT EXISTS indexDesignUpdate AFTER UPDATE OF text,question,answers,status ON designSteps
                        WHEN NEW.text<>OLD.text OR NEW.question IS NOT OLD.question OR NEW.answers<>OLD.answers
                          OR (NEW.status='question')<>(OLD.status='question') BEGIN
                          DELETE FROM designSearchBodies WHERE stepId=NEW.id;
                          INSERT INTO designSearchBodies(stepId,part,body)
                      SELECT NEW.id, p.key, p.value FROM json_each(
                        design_search_parts(NEW.status,NEW.text,NEW.question,NEW.answers)) p WHERE p.value<>''; END;
                """);
        });
    }
}
