# Desks architecture

[한국어](ARCHITECTURE.md) · English · [Setup and checks](DEVELOPMENT.en.md) · [Feature map](AI-ARCHITECTURE.md)

## Components

The Windows app and browser share a local [C# server](../features/api/backend/Desks.Server.csproj). It handles HTTP, SQLite storage and task execution on .NET 10 and invokes the user’s signed-in Codex and Claude Code CLIs.

```mermaid
flowchart TD
  Desk["Desks.exe · WebView2"] --> UI["TypeScript → generated/"]
  Browser["Browser"] --> UI
  UI -->|HTTP / SSE| API["Desks.Server · Kestrel"]
  MCP["desks-local · stdio"] -->|HTTP| API
  API --> Store["Store"]
  API --> Pool["WorkerPool / RunScheduler"]
  Pool --> Store
  Store --> DB[("desks.sqlite")]
  Pool --> CLI["Codex CLI / Claude Code"]
  Pool --> Git["Git / snapshots"]
  Pool --> Build["BuildRunner"]
  Build --> Copies[("desks.sqlite.builds")]
  Build --> Apply["EditProtection / ExclusiveApply"]
  Apply --> Folder[("Workspace")]
  Git --> Folder
  CLI --> Folder
```

- Each feature’s server code lives in `backend/`. The server references a separate [file access library](../features/files/backend/Desks.Files.csproj) and embeds SQL, response schemas, translations and the asset list.
- The [UI](../features/screen/app.ts) and [local MCP client](../features/local/client.ts) share [TypeScript contracts](../features/protocol/README.md). Browsers load JavaScript from `generated/`. Run `npm run build:ts` after TS edits.
- Node.js runs development tools, tests, the optional MCP client, npm-installed CLIs and some project commands. The Windows app and server run on .NET.

## Processes and startup

1. [Desks.cmd](../Desks.cmd) and `npm start` use the [launcher](../desktop/Restart-Desks.ps1) to restore an existing window at the same path or build the app and server in Release mode. The [Windows app](../desktop/Program.cs) starts `Desks.Server.exe --native-host`.
2. The [host](../features/desktop/backend/NativeHost.cs) checks the app name and protocol at `http://127.0.0.1:43817/api/health` by default. If compatible, the new process prints `SHARED` and the address, then exits. The original launcher still owns the server.
3. A new server claims and migrates the DB in [Store](../features/storage/backend/Store.cs). [Server.Run](../features/protocol/backend/Server.cs) prepares the CLIs and binds the port. Requests stay gated during recovery of background jobs, interrupted runs, external publications and merges.
4. The server sets the origin, starts the queue and connectors, then reports `OWNED` and the address. Closing the parent’s input pipe stops admission of new work. Jobs and subscriptions settle before the DB closes.

Stop the [console server](../features/api/backend/Program.cs) with Ctrl+C. Use `--db <file> --port 0` for a separate DB and automatic port. `--no-providers` disables discovery of installed AI CLIs.

## Data model

The default DB is `%LOCALAPPDATA%\Desks\desks.sqlite`. One server holds a `BEGIN EXCLUSIVE` lock on the sibling `.owner` file. [Migration](../features/storage/backend/Migration.cs) checks the schema version and existing structure. SQLite uses WAL and foreign keys. Feature-specific parts of `Store` share one data connection. Writes use synchronous transactions. CLI, network and Git waits occur outside them.

| Area | Stored state and constraints |
|---|---|
| [Notebooks](../features/storage/backend/Notebook.sql) | `projects` holds the primary folder. `tasks` records the owner, revision and selected repository. The project ID serves as `deskId` for project settings and the task ID for task runs and entries. |
| [AI settings](../features/providers/backend/SeatSettings.cs) | `seats` stores sessions and cursors by desk and provider. `modelSettings` selects the model and effort by call type. |
| [Execution](../features/execution/backend/Queue.cs) | `runs.requestId` is unique. Per desk, `active_desk` allows one queued, running or uncertain run and `open_question` allows one open question. |
| [History](../features/storage/backend/Snapshot.cs) | `entries` holds sequence numbers and path summaries, `entryArtifacts` full snapshots, `attachments` original bytes and `cliUsage` per-call usage within each run. |
| [Implementation agreement](../features/storage/backend/Build.sql) | `buildRuns` tracks progress, `buildRecords` versions and evidence, and `buildReceipts` processed replies. File contents live in `desks.sqlite.builds`. |

Stop the server and back up the DB and archive together from the same point in time. [Storage and recovery](USER-GUIDE.en.md#storage-and-recovery)

## Run lifecycle

1. **Submit.** After a reload while awaiting a response, the [send plan](../features/screen/send-plan.ts) checks receipt with the original request ID and payload. [Store.Submit](../features/execution/backend/Queue.cs) returns the existing run for a matching instruction and attachments and rejects different content under the same ID. A new request saves the instruction, attachment bindings, working folder, run and notebook revision together.
2. **Claim.** The [scheduler](../features/execution/backend/RunScheduler.cs) serializes [claims](../features/execution/backend/Claim.cs) and job registration. In identical or nested folders, ordinary implementation excludes other implementations and project reviews. Claims also check build leases and merge locks.
3. **Execute.** The [worker](../features/execution/backend/Worker.cs) distinguishes ordinary work, collaboration turns and implementation agreements. An `auto` run invokes the [classifier](../features/providers/backend/Routing.cs) in a temporary folder, then requeues the same run. The actual turn uses the role settings saved at submission.
4. **Settle.** For ordinary runs, [Finish](../features/execution/backend/Finish.cs) records the result, question, seat cursor and follow-up scheduling in one transaction. Answering a question creates a new run. Late replies to terminal runs are ignored. [Task flows](../features/flow/README.md) check held instructions and stop state before scheduling the next step.

### Notebook context and snapshots

The [prompt](../features/notebook/backend/Prompt.cs) includes conversation since the seat’s cursor and changes to decisions and goals. [Notebook references](../features/notebook/backend/References.cs) are pinned at submission. Per-run tools read registered reference folders on demand. [Work patterns](../features/patterns/README.md) take lower priority than current instructions and active project decisions.

[ProviderRunner](../features/providers/backend/ProviderRunner.cs) can recover from a non-resumable session by reconstructing notebook context and retrying once in a fresh session. Independent reviews open a fresh session for selected material and preserve the ordinary seat cursor.

Ordinary implementation edits the working folder directly. [Snapshot collection](../features/snapshot/README.md) compares the final files with the original commit and uncommitted contents. Even a failed run may have edited files. Git object reads reuse one process per collection and fall back to individual reads on failure.

### Additional instructions

[Ordinary runs](../features/execution/backend/Supplements.cs) accept `append` while queued. A live `steer` becomes `delivered` or `unconfirmed` based on CLI acknowledgment. A `next` instruction follows a successful run. A `replace` instruction takes priority after cancellation or completion. Unscheduled pending instructions become `held`. Collaboration uses stage-specific cards for answers.

### Collaboration

One run occupies the desk. `jointDesigns` pins the baseline and `designSteps` tracks versions, states and attempts per turn.

| Mode | Progression |
|---|---|
| [Direction comparison](../features/consensus/backend/Turns.cs) | Two proposals, cross-reviews and synthesis share a run. |
| [Pick blind](../features/consensus/backend/Design.cs) | Display anonymous proposals, withholding authors and usage until selection. Record the choice. |
| [Design agreement](../features/consensus/backend/Issues.cs) | A complete revised version requires the other seat’s agreement. Carry issues and user decisions into the next turn. |
| [Consensus review](../features/consensus/backend/ReviewRounds.cs) | Use [pinned materials](../features/consensus/backend/ReviewMaterials.cs) and both previous responses. Update the issue ledger when both seats reply. |

### Implementation agreement

1. The [runner](../features/build/backend/BuildRunner.cs) coordinates review of units and acceptance criteria, then implementation in a [working copy](../features/build/backend/BuildWorkspace.cs). Plan preview waits for user confirmation before proceeding.
2. Record targets, versions and authorization before [applying to originals](../features/build/backend/Publish.cs). Recheck each file. Hold changes that overwrite [user edits](../features/edits/README.md) and preserve proposals and originals separately.
3. Bind [review evidence](../features/build/backend/ReviewProofs.cs) to the current attempt, submission, validation input and criteria. `inspect` reads a pinned file, `command` runs in an isolated copy and `userCheck` accepts the user’s verdict. Failed mandatory criteria block approval. Unperformed manual checks become [follow-ups](../features/build/backend/FollowUps.cs).

### Cancellation and recovery

- [Cancellation](../features/execution/backend/Stop.cs) drops queued work and checks termination and application outcomes for active attempts. A late exit cannot remove a newer attempt’s registration. [Windows process management](../features/execution/backend/WindowsJob.cs)
- On [restart](../features/storage/backend/Recovery.cs), interrupted ordinary implementation becomes `uncertain` and keeps the folder reserved. Confirm termination and inspect the files before releasing it with `resolve`. Interrupted ordinary read tasks fail.
- [Build recovery](../features/build/backend/IntentRecovery.cs) reconciles applied files with external edits. Partial application or uncertain termination retains the lease. [Worktree merges](../features/workspaces/README.md) check both folder locks and actual Git state.
- [External requests](../features/requests/README.md) separate acceptance from publication. An unknown publication outcome requires checking the original confirmation ID and source. [Automatic intake](../features/requests/backend/Polling.cs) posts a status and receipt when the source status is blank. Recovery reuses the stored publication key.

## CLI integration

[CLI arguments](../features/providers/backend/Arguments.cs) and [Codex thread settings](../features/providers/backend/CodexTurn.cs) depend on the role.

| Role | Codex | Claude Code |
|---|---|---|
| Chat and design | `workspace-write`, `on-request`, `auto_review`. Role instructions restrict edits. | `auto` mode permits read tools, Bash, skills, web tools and subagents. |
| Ordinary implementation | Edit and verify in the working folder. | Add `Edit` and `Write`. |
| [Ordinary review](../features/notebook/backend/Answers.cs) | `review` and `projectReview` use `read-only` and `never`. | In `default` mode the [Bash guard](../features/providers/backend/ReviewGuard.cs) allows inspection commands only. |
| Implementation agreement | Read-only app-server with shell and web search disabled. Stage-specific Desks tools handle edits and checks. | Read and search tools, skills and stage-specific Desks tools. |

[Invocation](../features/providers/backend/Invocation.cs) uses Codex app-server when a live control channel is available. An unsupported initial handshake can fall back to `exec --json` outside implementation agreement. Claude uses `stream-json` and acknowledges [live input](../features/providers/backend/ClaudeInput.cs) by echoing the UUID.

Desks passes flags disabling hooks, apps, computer and browser control to Codex. Claude uses `--strict-mcp-config`. Classification, isolated consensus reviews, external request analysis and implementation agreements disable Claude hooks and skill shell execution. Other calls can run user and project hooks. [Usage](../features/usage/README.md) is recorded per call. Weekly quota is queried separately.

## HTTP API

[Query routes](../features/api/backend/Routes.cs) and [command handlers](../features/api/backend/Commands.cs) correspond to the [response types](../features/protocol/api.ts) and [command bodies](../features/protocol/commands.ts).

- `GET /api/state?deskId=` returns a summary. Load detailed changes, design turns and review evidence on demand through `entry`, `designStep` and `buildDetail`.
- [SSE](../features/api/backend/Events.cs) events `change` and `extensions` signal refreshes. [UI state](../features/screen/state.ts) ignores stale responses after a notebook switch.
- `POST /api/{operation}` accepts up to 512 KiB of JSON, or 4 MiB for `mergeAction` and `editWorkPattern`. `upload` accepts raw bytes up to 4 MiB per file. HTTP 202 acknowledges a background job.

## Security boundaries

- The [HTTP handler](../features/api/backend/Handler.cs) checks Host and any supplied Origin against the loopback address and rejects cross-site requests. Static assets follow the [allowlist](../features/api/backend/assets.json). [Legacy URLs](../features/api/backend/asset-aliases.json) redirect to canonical paths.
- The [reply renderer](../features/notebook/response.ts) escapes HTML. [File links](../features/files/backend/FileLinks.cs) check resolved paths against registered folders. [Attachments](../features/notebook/backend/Attachments.cs) check notebook ownership, size and type.
- [File access](../features/files/README.md) distinguishes reference reads, snapshots and build archives. Snapshots omit private file contents. Each CLI’s sandbox and allowed tools determine its access. Answering a question does not expand permissions.
