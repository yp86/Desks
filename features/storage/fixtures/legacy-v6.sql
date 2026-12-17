-- Synthetic notebooks created with the last Node.js Store on main (55225f8).
-- One project, a question and answer with an attachment and a saved diff, a
-- linked decision, and a second notebook with both authors' design steps.
-- The fixed workspace is a label only. No file operations target that path.
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE attachments (
    id TEXT PRIMARY KEY, deskId TEXT NOT NULL REFERENCES tasks(id), name TEXT NOT NULL, mime TEXT NOT NULL,
    bytes BLOB NOT NULL, createdAt TEXT NOT NULL, entryId TEXT REFERENCES entries(id), position INTEGER
  , inReply INTEGER NOT NULL DEFAULT 0);
INSERT INTO "attachments" VALUES('9ec7bbe1-5836-4c9f-991c-2ef76001faaa','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','테스트 자료.txt','text/plain',X'EAB3B5ECB18520ECB2A8EBB68020ED8C8CEC9DBC202331','2026-12-13T13:54:23.249Z','f17479dd-7bfa-4770-9321-fee48556f68a',0,0);
CREATE TABLE buildReceipts(attempt TEXT NOT NULL, fingerprint TEXT NOT NULL, recordId TEXT NOT NULL REFERENCES buildRecords(id), PRIMARY KEY(attempt,fingerprint));
CREATE TABLE buildRecords(id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES buildRuns(runId), kind TEXT NOT NULL, body TEXT NOT NULL, createdAt TEXT NOT NULL);
CREATE TABLE buildRuns(runId TEXT PRIMARY KEY REFERENCES runs(id), state TEXT NOT NULL);
CREATE TABLE buildSummaries (
    runId TEXT PRIMARY KEY REFERENCES buildRuns(runId), status TEXT NOT NULL, model TEXT NOT NULL,
    result TEXT, resultModel TEXT, error TEXT, effort TEXT NOT NULL, resultEffort TEXT, settingsScope TEXT
  );
CREATE TABLE cliOutput (
    runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
    provider TEXT NOT NULL, stream TEXT NOT NULL, text TEXT NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(runId,seq)
  );
CREATE TABLE cliUsage (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), stepId TEXT, stage TEXT NOT NULL,
    provider TEXT NOT NULL, model TEXT, transport TEXT NOT NULL, resumed INTEGER NOT NULL,
    status TEXT NOT NULL, inputTokens INTEGER, cachedInputTokens INTEGER, cacheWriteTokens INTEGER,
    outputTokens INTEGER, reasoningOutputTokens INTEGER, promptChars INTEGER, attachments TEXT NOT NULL,
    startedAt TEXT NOT NULL, reportedCostUsd REAL, effort TEXT
  , modelKind TEXT);
CREATE TABLE conversations (
    taskId TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, requestId TEXT NOT NULL UNIQUE,
    titlePending INTEGER NOT NULL DEFAULT 1
  );
CREATE TABLE decisionSources (
    projectId TEXT NOT NULL REFERENCES projects(id), decisionId TEXT NOT NULL, entryId TEXT REFERENCES entries(id),
    PRIMARY KEY(projectId,decisionId)
  );
INSERT INTO "decisionSources" VALUES('69d53432-37fb-440d-a868-80ddd69f43e5','ab20c965-84d7-4b70-b585-ab5dba290c6c','c61befc2-a27f-4a32-9564-eedba833e8af');
CREATE TABLE decisions (
    id TEXT NOT NULL, projectId TEXT NOT NULL REFERENCES projects(id), version INTEGER NOT NULL,
    text TEXT NOT NULL, withdrawn INTEGER NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(projectId,version)
  );
INSERT INTO "decisions" VALUES('ab20c965-84d7-4b70-b585-ab5dba290c6c','69d53432-37fb-440d-a868-80ddd69f43e5',1,'변경을 승인했습니다.',0,'2026-12-13T13:54:23.301Z');
CREATE TABLE designSearchBodies (
          stepId TEXT NOT NULL REFERENCES designSteps(id) ON DELETE CASCADE, part TEXT NOT NULL, body TEXT NOT NULL,
          PRIMARY KEY(stepId,part)) WITHOUT ROWID;
INSERT INTO "designSearchBodies" VALUES('1ee986ae-fdd6-4720-8acf-27f8fa66a5ca','text','검토 의견 4');
INSERT INTO "designSearchBodies" VALUES('6c6bf016-e906-4fe7-a436-9471c0bae018','text','검토 의견 1');
INSERT INTO "designSearchBodies" VALUES('95962347-6c28-43cb-886c-9d7d85c5ef30','text','검토 의견 0');
INSERT INTO "designSearchBodies" VALUES('981ec237-ba18-42a8-a77e-16136d19cd97','text','검토 의견 2');
INSERT INTO "designSearchBodies" VALUES('9caaedd6-c319-4cb0-a5b7-ea55de2c7cf8','text','검토 의견 3');
CREATE TABLE designSteps (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES jointDesigns(runId), round INTEGER NOT NULL,
    stage TEXT NOT NULL, provider TEXT NOT NULL, targetId TEXT REFERENCES designSteps(id),
    status TEXT NOT NULL DEFAULT 'queued', attempt INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '',
    question TEXT, answers TEXT NOT NULL DEFAULT '[]', turn INTEGER NOT NULL DEFAULT 0, verdict TEXT, issues TEXT,
    UNIQUE(runId,round,turn,stage,provider));
INSERT INTO "designSteps" VALUES('95962347-6c28-43cb-886c-9d7d85c5ef30','56538d20-0800-4545-aea0-9e77267d0a87',1,'draft','codex',NULL,'completed',1,'검토 의견 0',NULL,'[]',0,NULL,NULL);
INSERT INTO "designSteps" VALUES('6c6bf016-e906-4fe7-a436-9471c0bae018','56538d20-0800-4545-aea0-9e77267d0a87',1,'draft','claude',NULL,'completed',1,'검토 의견 1',NULL,'[]',0,NULL,NULL);
INSERT INTO "designSteps" VALUES('981ec237-ba18-42a8-a77e-16136d19cd97','56538d20-0800-4545-aea0-9e77267d0a87',1,'review','codex','6c6bf016-e906-4fe7-a436-9471c0bae018','completed',1,'검토 의견 2',NULL,'[]',0,NULL,NULL);
INSERT INTO "designSteps" VALUES('9caaedd6-c319-4cb0-a5b7-ea55de2c7cf8','56538d20-0800-4545-aea0-9e77267d0a87',1,'review','claude','95962347-6c28-43cb-886c-9d7d85c5ef30','completed',1,'검토 의견 3',NULL,'[]',0,NULL,NULL);
INSERT INTO "designSteps" VALUES('1ee986ae-fdd6-4720-8acf-27f8fa66a5ca','56538d20-0800-4545-aea0-9e77267d0a87',1,'synthesis','codex',NULL,'completed',1,'검토 의견 4',NULL,'[]',0,NULL,NULL);
CREATE TABLE desksSettings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO "desksSettings" VALUES('language','ko');
INSERT INTO "desksSettings" VALUES('designSearchVersion','2');
CREATE TABLE entries (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, deskId TEXT NOT NULL, author TEXT NOT NULL,
    kind TEXT NOT NULL, text TEXT NOT NULL, runId TEXT REFERENCES runs(id), artifacts TEXT, createdAt TEXT NOT NULL
  , inputOrigin TEXT, inputAction TEXT, activityType TEXT, designStepId TEXT REFERENCES designSteps(id), designAttempt INTEGER);
INSERT INTO "entries" VALUES(1,'14c8b110-6afb-4ebe-b576-42a590121ea7','69d53432-37fb-440d-a868-80ddd69f43e5','user','goal','원본 편집을 보존해 주세요.',NULL,NULL,'2026-12-13T13:54:23.245Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "entries" VALUES(2,'ebca8e8d-ccdd-4081-aa71-9848e7ebe1d2','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','user','goal','화면 기록 보존',NULL,NULL,'2026-12-13T13:54:23.247Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "entries" VALUES(3,'f17479dd-7bfa-4770-9321-fee48556f68a','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','user','request','  기존 기록을 확인합니다.
이모지 📝','eb5e7c8a-6762-4ebd-bf75-f214a6db9a40',NULL,'2026-12-13T13:54:23.251Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "entries" VALUES(4,'6bd162cd-a270-4bf1-ae03-6b8e9bedd35c','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','codex','question','선택지를 골라 주세요

첫 화면인가요?','eb5e7c8a-6762-4ebd-bf75-f214a6db9a40',NULL,'2026-12-13T13:54:23.258Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "entries" VALUES(5,'f96762f9-0013-45df-9df7-62ebdcb7fef5','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','user','answer','예','28250ac9-1791-456f-bf9f-4640b9a04aec',NULL,'2026-12-13T13:54:23.294Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "entries" VALUES(6,'c61befc2-a27f-4a32-9564-eedba833e8af','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','codex','result','결정에 따라 변경했습니다.','28250ac9-1791-456f-bf9f-4640b9a04aec','{"files":[{"path":"example.md"}]}','2026-12-13T13:54:23.298Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "entries" VALUES(7,'474bca87-09c1-4116-8a92-7c9e274ef78d','d3a3a91d-5558-4458-ab82-ba609af31fbf','user','move','codex 좌석에 공책을 놓았어요.',NULL,NULL,'2026-12-13T13:54:23.304Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "entries" VALUES(8,'2fc94fb7-bbfb-4f72-96ac-f64b37633703','d3a3a91d-5558-4458-ab82-ba609af31fbf','user','request','다른 의견 검토','56538d20-0800-4545-aea0-9e77267d0a87',NULL,'2026-12-13T13:54:23.306Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "entries" VALUES(9,'23bf98c1-4a95-484f-b342-68404950131a','d3a3a91d-5558-4458-ab82-ba609af31fbf','codex','result','검토 의견 4','56538d20-0800-4545-aea0-9e77267d0a87',NULL,'2026-12-13T13:54:23.324Z',NULL,NULL,NULL,NULL,NULL);
CREATE TABLE entryArtifacts (entryId TEXT PRIMARY KEY REFERENCES entries(id), body TEXT NOT NULL);
INSERT INTO "entryArtifacts" VALUES('c61befc2-a27f-4a32-9564-eedba833e8af','{"files":[{"path":"example.md","before":"before\n","after":"before\nafter\n"}]}');
CREATE TABLE extensionChecks (
    itemId TEXT NOT NULL REFERENCES requiredExtensions(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, status TEXT NOT NULL, checkedAt TEXT NOT NULL, PRIMARY KEY(itemId,scope)
  );
CREATE TABLE extensionInventories (
    scope TEXT PRIMARY KEY, checkedAt TEXT NOT NULL, inventory TEXT NOT NULL
  );
CREATE TABLE generatedImages (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL
  );
CREATE TABLE jointDesigns (
    runId TEXT PRIMARY KEY REFERENCES runs(id), baseline TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1,
    clarifications TEXT NOT NULL DEFAULT '[]'
  , maxTurns INTEGER, ledger TEXT NOT NULL DEFAULT '[]', outcome TEXT);
INSERT INTO "jointDesigns" VALUES('56538d20-0800-4545-aea0-9e77267d0a87','{"project":{"id":"69d53432-37fb-440d-a868-80ddd69f43e5","name":"이전 버전 이관 확인","folder":"C:\\DesksFixture\\workspace","folderKey":"c:\\desksfixture\\workspace","createdAt":"2026-12-13T13:54:23.245Z","goal":"원본 편집을 보존해 주세요.","referenceFolders":[],"claudeCommands":0},"task":{"id":"d3a3a91d-5558-4458-ab82-ba609af31fbf","projectId":"69d53432-37fb-440d-a868-80ddd69f43e5","name":"두 좌석 토론","goal":"","owner":"codex","done":0,"createdAt":"2026-12-13T13:54:23.302Z","revision":2,"deferredAt":null,"repositoryId":null,"parentTaskId":null,"parentGoalId":null,"goalItems":null},"seats":[{"provider":"claude","model":"","effort":"","fast":0,"modelSettings":{}},{"provider":"codex","model":"","effort":"","fast":0,"modelSettings":{}}],"maxTurns":null}',1,'[]',NULL,'[]',NULL);
CREATE TABLE mergeCommands(
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), definition TEXT NOT NULL
  );
CREATE TABLE mergeLocks(
    owner TEXT NOT NULL, folder TEXT NOT NULL, repositoryId TEXT NOT NULL, helperDesk TEXT,
    PRIMARY KEY(owner,folder)
  );
CREATE TABLE mergeReceipts(
    requestId TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, response TEXT NOT NULL
  );
CREATE TABLE modelSettings (
    deskId TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL,
    model TEXT NOT NULL, effort TEXT NOT NULL,
    PRIMARY KEY(deskId,provider,kind),
    FOREIGN KEY(deskId,provider) REFERENCES seats(deskId,provider) ON DELETE CASCADE
  );
CREATE TABLE notebookReferences (
    refId TEXT PRIMARY KEY, ownerDeskId TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    requestEntryId TEXT NOT NULL, raw TEXT NOT NULL, deskId TEXT NOT NULL, entryId TEXT,
    throughSeq INTEGER NOT NULL, context TEXT NOT NULL
  );
CREATE TABLE notebookSearchBodies (seq INTEGER PRIMARY KEY REFERENCES entries(seq) ON DELETE CASCADE, body TEXT NOT NULL);
INSERT INTO "notebookSearchBodies" VALUES(3,'기존 기록을 확인합니다. 이모지 📝');
INSERT INTO "notebookSearchBodies" VALUES(4,'선택지를 골라 주세요 첫 화면인가요?');
INSERT INTO "notebookSearchBodies" VALUES(5,'예');
INSERT INTO "notebookSearchBodies" VALUES(6,'결정에 따라 변경했습니다.');
INSERT INTO "notebookSearchBodies" VALUES(8,'다른 의견 검토');
INSERT INTO "notebookSearchBodies" VALUES(9,'검토 의견 4');
CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, folderKey TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL
  , goal TEXT NOT NULL DEFAULT '', referenceFolders TEXT NOT NULL DEFAULT '[]', claudeCommands INTEGER NOT NULL DEFAULT 0);
INSERT INTO "projects" VALUES('69d53432-37fb-440d-a868-80ddd69f43e5','이전 버전 이관 확인','C:\DesksFixture\workspace','c:\desksfixture\workspace','2026-12-13T13:54:23.245Z','원본 편집을 보존해 주세요.','[]',0);
CREATE TABLE questions (
    id TEXT PRIMARY KEY, deskId TEXT NOT NULL, provider TEXT NOT NULL, runId TEXT NOT NULL UNIQUE REFERENCES runs(id),
    text TEXT NOT NULL, options TEXT NOT NULL, status TEXT NOT NULL, answerText TEXT, nextRunId TEXT REFERENCES runs(id),
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  , questions TEXT NOT NULL DEFAULT '[]');
INSERT INTO "questions" VALUES('d3869909-d972-4645-b31b-eee7a7c62e13','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','codex','eb5e7c8a-6762-4ebd-bf75-f214a6db9a40','첫 화면인가요?','["예","아니요"]','answered','예','28250ac9-1791-456f-bf9f-4640b9a04aec','2026-12-13T13:54:23.258Z','2026-12-13T13:54:23.292Z','[]');
CREATE TABLE repositories (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL, alias TEXT COLLATE NOCASE NOT NULL, folder TEXT NOT NULL, folderKey TEXT NOT NULL,
    type TEXT NOT NULL, requestId TEXT NOT NULL, operation TEXT, status TEXT NOT NULL DEFAULT 'pending',
    gitDir TEXT, commonDir TEXT, identity TEXT, branch TEXT, "commit" TEXT,
    UNIQUE(projectId,requestId)
  );
CREATE TABLE requestDrafts (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, connectionId TEXT NOT NULL,
    scopeId TEXT NOT NULL, requestId TEXT NOT NULL, optionId TEXT, body TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(projectId,connectionId,scopeId,requestId)
  );
CREATE TABLE requestLinks (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, connectionId TEXT NOT NULL,
    scopeId TEXT NOT NULL, requestId TEXT NOT NULL, inboxId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    taskId TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, acceptedAt TEXT NOT NULL, drawerNote TEXT NOT NULL DEFAULT '', intakePending INTEGER NOT NULL DEFAULT 0, closePublicationId TEXT, closeKind TEXT, acceptedReplies TEXT NOT NULL DEFAULT '[]', closePending INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(projectId,connectionId,scopeId,requestId)
  );
CREATE TABLE requestOperations (
    publicationId TEXT NOT NULL REFERENCES requestPublications(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    value TEXT NOT NULL, expectedVersion TEXT, publishKey TEXT NOT NULL UNIQUE, startedAt TEXT,
    retries INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'pending', code TEXT, receipt TEXT,
    PRIMARY KEY(publicationId,kind)
  );
CREATE TABLE requestPublications (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    connectionId TEXT NOT NULL, scopeId TEXT NOT NULL, requestId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    baseVersion TEXT NOT NULL, baseline TEXT, detailCode TEXT, createdAt TEXT NOT NULL
  );
CREATE TABLE requestSettings (
    projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    connectionId TEXT NOT NULL, scopeId TEXT NOT NULL, inboxId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    revision TEXT NOT NULL, summaries TEXT NOT NULL DEFAULT '[]', refreshedAt TEXT,
    pollIntervalSeconds INTEGER NOT NULL DEFAULT 60
  );
CREATE TABLE requiredExtensions (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, kind TEXT NOT NULL, identifier TEXT NOT NULL,
    name TEXT NOT NULL, source TEXT NOT NULL, UNIQUE(provider,kind,identifier)
  );
CREATE TABLE runs (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), deskId TEXT NOT NULL, provider TEXT NOT NULL,
    purpose TEXT NOT NULL, status TEXT NOT NULL, prompt TEXT NOT NULL, refId TEXT, requestId TEXT NOT NULL UNIQUE,
    model TEXT NOT NULL, effort TEXT NOT NULL, sessionId TEXT, cursor INTEGER, throughSeq INTEGER,
    seenDecisionVersion INTEGER, decisionVersion INTEGER, resultEntryId TEXT, pid INTEGER,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  , folder TEXT, autoPurpose INTEGER NOT NULL DEFAULT 0, contextPercent INTEGER, independentReview INTEGER NOT NULL DEFAULT 0, workPatternVersion INTEGER, workPatternRequest TEXT, workPatternSelection TEXT, workPatternSent TEXT, blindReferenceRunId TEXT, modelKind TEXT, modelSnapshot TEXT, fast INTEGER NOT NULL DEFAULT 0);
INSERT INTO "runs" VALUES('eb5e7c8a-6762-4ebd-bf75-f214a6db9a40','69d53432-37fb-440d-a868-80ddd69f43e5','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','codex','implement','question','  기존 기록을 확인합니다.
이모지 📝',NULL,'7e07fb3f-6250-4fb1-ad2f-3a141a2173d8','','','test-session',0,3,0,0,'6bd162cd-a270-4bf1-ae03-6b8e9bedd35c',NULL,'2026-12-13T13:54:23.250Z','2026-12-13T13:54:23.258Z','C:\DesksFixture\workspace',0,NULL,0,NULL,'auto',NULL,NULL,NULL,'implement',NULL,0);
INSERT INTO "runs" VALUES('28250ac9-1791-456f-bf9f-4640b9a04aec','69d53432-37fb-440d-a868-80ddd69f43e5','92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','codex','implement','completed','예','6bd162cd-a270-4bf1-ae03-6b8e9bedd35c','answer:d3869909-d972-4645-b31b-eee7a7c62e13','','','test-session',3,5,0,0,'c61befc2-a27f-4a32-9564-eedba833e8af',NULL,'2026-12-13T13:54:23.294Z','2026-12-13T13:54:23.298Z','C:\DesksFixture\workspace',0,NULL,0,NULL,'off',NULL,NULL,NULL,'implement',NULL,0);
INSERT INTO "runs" VALUES('56538d20-0800-4545-aea0-9e77267d0a87','69d53432-37fb-440d-a868-80ddd69f43e5','d3a3a91d-5558-4458-ab82-ba609af31fbf','codex','jointDesign','completed','다른 의견 검토',NULL,'0a10f431-7034-40ad-a473-4fd2bc9807d2','','',NULL,NULL,8,NULL,1,'23bf98c1-4a95-484f-b342-68404950131a',NULL,'2026-12-13T13:54:23.306Z','2026-12-13T13:54:23.324Z','C:\DesksFixture\workspace',0,NULL,0,NULL,'auto',NULL,NULL,NULL,'design',NULL,0);
CREATE TABLE seats (
    deskId TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', effort TEXT NOT NULL DEFAULT '',
    sessionId TEXT, cursor INTEGER NOT NULL DEFAULT 0, decisionVersion INTEGER NOT NULL DEFAULT 0, contextHashes TEXT, fast INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(deskId,provider)
  );
INSERT INTO "seats" VALUES('69d53432-37fb-440d-a868-80ddd69f43e5','codex','','',NULL,0,0,NULL,0);
INSERT INTO "seats" VALUES('69d53432-37fb-440d-a868-80ddd69f43e5','claude','','',NULL,0,0,NULL,0);
INSERT INTO "seats" VALUES('92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','claude','','',NULL,0,0,NULL,0);
INSERT INTO "seats" VALUES('92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','codex','','','test-session',5,0,'null',0);
INSERT INTO "seats" VALUES('d3a3a91d-5558-4458-ab82-ba609af31fbf','claude','','',NULL,0,0,NULL,0);
INSERT INTO "seats" VALUES('d3a3a91d-5558-4458-ab82-ba609af31fbf','codex','','',NULL,0,0,NULL,0);
CREATE TABLE supplements (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), entryId TEXT NOT NULL REFERENCES entries(id),
    mode TEXT NOT NULL, status TEXT NOT NULL, nextRunId TEXT REFERENCES runs(id)
  , withdrawnSeq INTEGER);
CREATE TABLE taskFlowRuns (
    firstRunId TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    currentRunId TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
    flowId TEXT NOT NULL REFERENCES taskFlows(id),
    stopAfterStep INTEGER NOT NULL DEFAULT 0, stopped INTEGER NOT NULL DEFAULT 0,
    implementationInterrupted INTEGER NOT NULL DEFAULT 0, stepIndex INTEGER NOT NULL DEFAULT 0
  );
CREATE TABLE taskFlows (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, steps TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
  );
CREATE TABLE tasks (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL,
    goal TEXT NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
  , revision INTEGER NOT NULL DEFAULT 0, deferredAt TEXT CHECK (deferredAt IS NULL OR done=0), repositoryId TEXT REFERENCES repositories(id), parentTaskId TEXT REFERENCES tasks(id), parentGoalId TEXT CHECK ((parentTaskId IS NULL) = (parentGoalId IS NULL)), goalItems TEXT);
INSERT INTO "tasks" VALUES('92bf9ccc-9bb7-445c-9aff-a9b61a8c6e24','69d53432-37fb-440d-a868-80ddd69f43e5','구현과 재질의','화면 기록 보존','codex',0,'2026-12-13T13:54:23.247Z',4,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "tasks" VALUES('d3a3a91d-5558-4458-ab82-ba609af31fbf','69d53432-37fb-440d-a868-80ddd69f43e5','두 좌석 토론','','codex',0,'2026-12-13T13:54:23.302Z',3,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE workPatternAnalyses (
    taskId TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, token TEXT NOT NULL UNIQUE
  );
CREATE TABLE workPatternLocks (
    projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    token TEXT NOT NULL, lockedAt TEXT NOT NULL
  );
CREATE TABLE workPatternOutcomes (
    projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    token TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, createdAt TEXT NOT NULL
  );
CREATE TABLE workPatternSnapshots (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, cutoffSeq INTEGER NOT NULL,
    body TEXT NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(projectId,cutoffSeq)
  );
CREATE TABLE workPatternVersions (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, version INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('initial','remeasure','user')),
    items TEXT NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(projectId,version)
  );
CREATE TABLE worktreeMerges(
    id TEXT PRIMARY KEY, repositoryId TEXT NOT NULL REFERENCES repositories(id),
    phase TEXT NOT NULL, stamp INTEGER NOT NULL, body TEXT NOT NULL
  );
CREATE UNIQUE INDEX repository_alias ON repositories(projectId,alias) WHERE status<>'removed';
CREATE UNIQUE INDEX repository_folder ON repositories(projectId,folderKey) WHERE status<>'removed';
CREATE INDEX requestPublicationSource ON requestPublications(projectId,connectionId,scopeId,requestId);
CREATE UNIQUE INDEX active_desk ON runs(deskId) WHERE status IN ('queued','running','uncertain');
CREATE INDEX runs_status ON runs(status,projectId);
CREATE INDEX cli_usage_run ON cliUsage(runId);
CREATE INDEX entries_by_desk ON entries(deskId,seq);
CREATE INDEX entries_latest ON entries(deskId,seq) WHERE kind<>'activity';
CREATE INDEX entry_activity ON entries(runId,kind,seq);
CREATE UNIQUE INDEX open_question ON questions(deskId) WHERE status='open';
CREATE INDEX merge_repository ON worktreeMerges(repositoryId);
CREATE INDEX notebookReferences_by_input ON notebookReferences(ownerDeskId,requestEntryId);
CREATE UNIQUE INDEX task_parent_goal ON tasks(parentTaskId,parentGoalId) WHERE parentTaskId IS NOT NULL;
CREATE UNIQUE INDEX active_folder_writer ON runs(folder)
          WHERE purpose='implement' AND status IN ('running','uncertain');
CREATE INDEX entry_progress ON entries(runId,seq) WHERE activityType='progress';
CREATE INDEX buildHistory ON buildRecords(runId,kind);
CREATE TRIGGER indexDesignInsert AFTER INSERT ON designSteps
        WHEN NEW.question IS NOT NULL OR NEW.text<>'' OR NEW.answers<>'[]' BEGIN INSERT INTO designSearchBodies(stepId,part,body)
      SELECT NEW.id, p.key, p.value FROM json_each(
        design_search_parts(NEW.status,NEW.text,NEW.question,NEW.answers)) p WHERE p.value<>''; END;
CREATE TRIGGER indexDesignUpdate AFTER UPDATE OF text,question,answers,status ON designSteps
        WHEN NEW.text<>OLD.text OR NEW.question IS NOT OLD.question OR NEW.answers<>OLD.answers
          OR (NEW.status='question')<>(OLD.status='question') BEGIN
          DELETE FROM designSearchBodies WHERE stepId=NEW.id;
          INSERT INTO designSearchBodies(stepId,part,body)
      SELECT NEW.id, p.key, p.value FROM json_each(
        design_search_parts(NEW.status,NEW.text,NEW.question,NEW.answers)) p WHERE p.value<>''; END;
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('entries',9);
COMMIT;
PRAGMA user_version=6;
PRAGMA foreign_keys=ON;
