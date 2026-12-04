import {normalizeTemplate} from './worktree-merge-checks.mjs';

export const mergeSchema = `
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
  );`;

// All three dispatchers use the same folder and helper exception. A queued
// request stays in its original queue until the verification worker releases it.
export const runBlockedByMerge = (run='r') => `EXISTS(SELECT 1 FROM mergeLocks ml
  WHERE folders_overlap(ml.folder,${run}.folder) AND ml.helperDesk IS NOT ${run}.deskId)`;

export function mergeCommands(db,projectId) {
  return db.prepare('SELECT definition FROM mergeCommands WHERE projectId=? ORDER BY rowid').all(projectId)
    .map(row=>{
      const command=JSON.parse(row.definition);
      try{return {...command,...normalizeTemplate(command)};}
      catch(error){return {...command,manualOnly:true,registrationError:error.message};}
    });
}

export function addMergeState(db,state) {
  const summaries=db.prepare(`SELECT m.repositoryId,m.id,m.phase,m.stamp,
    json_extract(m.body,'$.message') message,json_extract(m.body,'$.head') head
    FROM worktreeMerges m WHERE m.rowid=(SELECT max(last.rowid) FROM worktreeMerges last WHERE last.repositoryId=m.repositoryId)`).all();
  const byRepo=new Map(summaries.map(s=>[s.repositoryId,s]));
  for(const project of state.projects){
    project.mergeCommands=mergeCommands(db,project.id);
    for(const repo of project.repositories)if(byRepo.has(repo.id))repo.merge=byRepo.get(repo.id);
  }
  if(!db.prepare('SELECT 1 FROM mergeLocks LIMIT 1').get())return;
  const queued=db.prepare(`SELECT r.id FROM runs r WHERE (r.status='queued' OR
    (r.status='running' AND r.purpose IN ('agreedBuild','jointDesign','consensus'))) AND ${runBlockedByMerge()}`).all();
  const waiting=new Set(queued.map(row=>row.id));
  for(const run of state.runs)if(waiting.has(run.id))run.mergeWait='합치기가 끝나면 시작해요';
}
