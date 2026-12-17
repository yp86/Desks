CREATE TABLE IF NOT EXISTS buildRuns(runId TEXT PRIMARY KEY REFERENCES runs(id), state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS buildRecords(id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES buildRuns(runId), kind TEXT NOT NULL, body TEXT NOT NULL, createdAt TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS buildHistory ON buildRecords(runId,kind);
CREATE TABLE IF NOT EXISTS buildReceipts(attempt TEXT NOT NULL, fingerprint TEXT NOT NULL, recordId TEXT NOT NULL REFERENCES buildRecords(id), PRIMARY KEY(attempt,fingerprint));

  CREATE TABLE IF NOT EXISTS desksSettings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS buildSummaries (
    runId TEXT PRIMARY KEY REFERENCES buildRuns(runId), status TEXT NOT NULL, model TEXT NOT NULL,
    result TEXT, resultModel TEXT, error TEXT, effort TEXT NOT NULL, resultEffort TEXT, settingsScope TEXT
  );
