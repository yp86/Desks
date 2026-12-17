
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=5000;
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS requiredExtensions (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, kind TEXT NOT NULL, identifier TEXT NOT NULL,
    name TEXT NOT NULL, source TEXT NOT NULL, UNIQUE(provider,kind,identifier)
  );
  CREATE TABLE IF NOT EXISTS extensionChecks (
    itemId TEXT NOT NULL REFERENCES requiredExtensions(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, status TEXT NOT NULL, checkedAt TEXT NOT NULL, PRIMARY KEY(itemId,scope)
  );
  CREATE TABLE IF NOT EXISTS extensionInventories (
    scope TEXT PRIMARY KEY, checkedAt TEXT NOT NULL, inventory TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, folderKey TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS repositories (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL, alias TEXT COLLATE NOCASE NOT NULL, folder TEXT NOT NULL, folderKey TEXT NOT NULL,
    type TEXT NOT NULL, requestId TEXT NOT NULL, operation TEXT, status TEXT NOT NULL DEFAULT 'pending',
    gitDir TEXT, commonDir TEXT, identity TEXT, branch TEXT, "commit" TEXT,
    UNIQUE(projectId,requestId)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS repository_alias ON repositories(projectId,alias) WHERE status<>'removed';
  CREATE UNIQUE INDEX IF NOT EXISTS repository_folder ON repositories(projectId,folderKey) WHERE status<>'removed';
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL,
    goal TEXT NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS requestSettings (
    projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    connectionId TEXT NOT NULL, scopeId TEXT NOT NULL, inboxId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    revision TEXT NOT NULL, summaries TEXT NOT NULL DEFAULT '[]', refreshedAt TEXT,
    pollIntervalSeconds INTEGER NOT NULL DEFAULT 60
  );
  CREATE TABLE IF NOT EXISTS requestLinks (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, connectionId TEXT NOT NULL,
    scopeId TEXT NOT NULL, requestId TEXT NOT NULL, inboxId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    taskId TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, acceptedAt TEXT NOT NULL,
    PRIMARY KEY(projectId,connectionId,scopeId,requestId)
  );
  CREATE TABLE IF NOT EXISTS requestDrafts (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, connectionId TEXT NOT NULL,
    scopeId TEXT NOT NULL, requestId TEXT NOT NULL, optionId TEXT, body TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(projectId,connectionId,scopeId,requestId)
  );
  CREATE TABLE IF NOT EXISTS requestPublications (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    connectionId TEXT NOT NULL, scopeId TEXT NOT NULL, requestId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    baseVersion TEXT NOT NULL, baseline TEXT, detailCode TEXT, createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS requestPublicationSource ON requestPublications(projectId,connectionId,scopeId,requestId);
  CREATE TABLE IF NOT EXISTS requestOperations (
    publicationId TEXT NOT NULL REFERENCES requestPublications(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    value TEXT NOT NULL, expectedVersion TEXT, publishKey TEXT NOT NULL UNIQUE, startedAt TEXT,
    retries INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'pending', code TEXT, receipt TEXT,
    PRIMARY KEY(publicationId,kind)
  );
  CREATE TABLE IF NOT EXISTS conversations (
    taskId TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, requestId TEXT NOT NULL UNIQUE,
    titlePending INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS seats (
    deskId TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', effort TEXT NOT NULL DEFAULT '',
    sessionId TEXT, cursor INTEGER NOT NULL DEFAULT 0, decisionVersion INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(deskId,provider)
  );
  CREATE TABLE IF NOT EXISTS modelSettings (
    deskId TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL,
    model TEXT NOT NULL, effort TEXT NOT NULL,
    PRIMARY KEY(deskId,provider,kind),
    FOREIGN KEY(deskId,provider) REFERENCES seats(deskId,provider) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), deskId TEXT NOT NULL, provider TEXT NOT NULL,
    purpose TEXT NOT NULL, status TEXT NOT NULL, prompt TEXT NOT NULL, refId TEXT, requestId TEXT NOT NULL UNIQUE,
    model TEXT NOT NULL, effort TEXT NOT NULL, sessionId TEXT, cursor INTEGER, throughSeq INTEGER,
    seenDecisionVersion INTEGER, decisionVersion INTEGER, resultEntryId TEXT, pid INTEGER,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS active_desk ON runs(deskId) WHERE status IN ('queued','running','uncertain');
  CREATE INDEX IF NOT EXISTS runs_status ON runs(status,projectId);
  CREATE TABLE IF NOT EXISTS taskFlows (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, steps TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS taskFlowRuns (
    firstRunId TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    currentRunId TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
    flowId TEXT NOT NULL REFERENCES taskFlows(id),
    stopAfterStep INTEGER NOT NULL DEFAULT 0, stopped INTEGER NOT NULL DEFAULT 0,
    implementationInterrupted INTEGER NOT NULL DEFAULT 0, stepIndex INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS cliOutput (
    runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
    provider TEXT NOT NULL, stream TEXT NOT NULL, text TEXT NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(runId,seq)
  );
  CREATE TABLE IF NOT EXISTS generatedImages (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cliUsage (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), stepId TEXT, stage TEXT NOT NULL,
    provider TEXT NOT NULL, model TEXT, transport TEXT NOT NULL, resumed INTEGER NOT NULL,
    status TEXT NOT NULL, inputTokens INTEGER, cachedInputTokens INTEGER, cacheWriteTokens INTEGER,
    outputTokens INTEGER, reasoningOutputTokens INTEGER, promptChars INTEGER, attachments TEXT NOT NULL,
    startedAt TEXT NOT NULL, reportedCostUsd REAL, effort TEXT
  );
  CREATE INDEX IF NOT EXISTS cli_usage_run ON cliUsage(runId);
  CREATE TABLE IF NOT EXISTS jointDesigns (
    runId TEXT PRIMARY KEY REFERENCES runs(id), baseline TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1,
    clarifications TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS designSteps (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES jointDesigns(runId), round INTEGER NOT NULL,
    stage TEXT NOT NULL, provider TEXT NOT NULL, targetId TEXT REFERENCES designSteps(id),
    status TEXT NOT NULL DEFAULT 'queued', attempt INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '',
    question TEXT, answers TEXT NOT NULL DEFAULT '[]', turn INTEGER NOT NULL DEFAULT 0, verdict TEXT, issues TEXT,
    UNIQUE(runId,round,turn,stage,provider));
  CREATE TABLE IF NOT EXISTS entries (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, deskId TEXT NOT NULL, author TEXT NOT NULL,
    kind TEXT NOT NULL, text TEXT NOT NULL, runId TEXT REFERENCES runs(id), artifacts TEXT, createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS entries_by_desk ON entries(deskId,seq);
  CREATE INDEX IF NOT EXISTS entries_latest ON entries(deskId,seq) WHERE kind<>'activity';
  CREATE TABLE IF NOT EXISTS entryArtifacts (entryId TEXT PRIMARY KEY REFERENCES entries(id), body TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS entry_activity ON entries(runId,kind,seq);
  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY, deskId TEXT NOT NULL REFERENCES tasks(id), name TEXT NOT NULL, mime TEXT NOT NULL,
    bytes BLOB NOT NULL, createdAt TEXT NOT NULL, entryId TEXT REFERENCES entries(id), position INTEGER
  );
  CREATE TABLE IF NOT EXISTS supplements (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), entryId TEXT NOT NULL REFERENCES entries(id),
    mode TEXT NOT NULL, status TEXT NOT NULL, nextRunId TEXT REFERENCES runs(id)
  );
  CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY, deskId TEXT NOT NULL, provider TEXT NOT NULL, runId TEXT NOT NULL UNIQUE REFERENCES runs(id),
    text TEXT NOT NULL, options TEXT NOT NULL, status TEXT NOT NULL, answerText TEXT, nextRunId TEXT REFERENCES runs(id),
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS open_question ON questions(deskId) WHERE status='open';
  CREATE TABLE IF NOT EXISTS decisions (
    id TEXT NOT NULL, projectId TEXT NOT NULL REFERENCES projects(id), version INTEGER NOT NULL,
    text TEXT NOT NULL, withdrawn INTEGER NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(projectId,version)
  );
  CREATE TABLE IF NOT EXISTS decisionSources (
    projectId TEXT NOT NULL REFERENCES projects(id), decisionId TEXT NOT NULL, entryId TEXT REFERENCES entries(id),
    PRIMARY KEY(projectId,decisionId)
  );


  CREATE TABLE IF NOT EXISTS mergeCommands(
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), definition TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS worktreeMerges(
    id TEXT PRIMARY KEY, repositoryId TEXT NOT NULL REFERENCES repositories(id),
    phase TEXT NOT NULL, stamp INTEGER NOT NULL, body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS merge_repository ON worktreeMerges(repositoryId);
  CREATE TABLE IF NOT EXISTS mergeLocks(
    owner TEXT NOT NULL, folder TEXT NOT NULL, repositoryId TEXT NOT NULL, helperDesk TEXT,
    PRIMARY KEY(owner,folder)
  );
  CREATE TABLE IF NOT EXISTS mergeReceipts(
    requestId TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, response TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notebookReferences (
    refId TEXT PRIMARY KEY, ownerDeskId TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    requestEntryId TEXT NOT NULL, raw TEXT NOT NULL, deskId TEXT NOT NULL, entryId TEXT,
    throughSeq INTEGER NOT NULL, context TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS notebookReferences_by_input ON notebookReferences(ownerDeskId,requestEntryId);

  CREATE TABLE IF NOT EXISTS workPatternAnalyses (
    taskId TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, token TEXT NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS workPatternVersions (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, version INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('initial','remeasure','user')),
    items TEXT NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(projectId,version)
  );
  -- Material frozen for one analysis request, so later renames, completions or re-classified runs never change it.
  CREATE TABLE IF NOT EXISTS workPatternSnapshots (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, cutoffSeq INTEGER NOT NULL,
    body TEXT NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(projectId,cutoffSeq)
  );
  CREATE TABLE IF NOT EXISTS workPatternLocks (
    projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    token TEXT NOT NULL, lockedAt TEXT NOT NULL
  );
  -- What the last analysis ended with. One row per project, replaced by the next analysis.
  CREATE TABLE IF NOT EXISTS workPatternOutcomes (
    projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    token TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, createdAt TEXT NOT NULL
  );
