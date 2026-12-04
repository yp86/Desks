# Desks architecture

[한국어](ARCHITECTURE.md) · English

The Windows app and browser share a loopback HTTP server on the user’s PC. The server records notebooks and execution state in SQLite and delegates model calls to the Codex and Claude Code CLIs the user has signed in to. [Build and test](DEVELOPMENT.en.md) · [Use the app](USER-GUIDE.en.md)

[Components](#components) · [Startup](#processes-and-startup) · [Modules](#modules) · [Data model](#data-model) · [Run lifecycle](#run-lifecycle) · [CLI integration](#cli-integration) · [HTTP API](#http-api) · [Security boundaries](#security-boundaries)

## Components

```mermaid
flowchart LR
  subgraph Windows["Windows app (desktop/)"]
    Win["DeskWindow<br/>WinForms and tray"] --> View["WebView2"]
  end
  View -- "HTTP / SSE<br/>127.0.0.1:43817" --> Server
  Browser["Browser (npm run serve)"] -- "HTTP / SSE" --> Server
  subgraph Node["Node.js server"]
    Server["server.mjs<br/>Routing and run pump"] --> Store["store.mjs<br/>SQLite transactions"]
    Server --> CLI["cli.mjs<br/>CLI discovery, prompts and execution"]
    Server --> Build["build-runner.mjs<br/>Implementation agreement"]
    Build --> CLI
    Server --> Inventory["extension-inventory.mjs<br/>Installed extensions"]
    CLI --> Turn["codex-turn.mjs<br/>Codex app-server"]
    CLI --> Snap["cli-snapshots.mjs<br/>Git changes"]
    CLI --> Att["attachments.mjs<br/>Attachment conversion"]
    CLI --> Usage["weekly-usage.mjs<br/>Weekly quota"]
  end
  Store --> DB[("%LOCALAPPDATA%\Desks\desks.sqlite")]
  Build --> Objects[("desks.sqlite.builds<br/>File contents and working copies")]
  CLI --> Codex["codex CLI"]
  CLI --> Claude["claude CLI"]
  Inventory --> Codex
  Inventory --> Claude
  CLI -- "Ordinary implementation and project review" --> Folder[("Project folder")]
  Build -- "Compare and apply submitted files" --> Folder
```

The server uses Node built-ins including `node:sqlite` and `node:test`. The Markdown renderer, marked, is bundled in `public/vendor/`. The UI consists of ES modules served from an explicit static-file list, with no frontend build step. Local CLI processes send requests, relevant replies, changed paths and attachments to the provider. Reviewers can read individual saved changes on demand.

## Processes and startup

`npm start` runs `node server.mjs --desktop`.

```mermaid
sequenceDiagram
  participant N as node server.mjs --desktop
  participant D as Desks.exe
  participant H as node server.mjs --native-host
  participant W as WebView2
  N->>N: Build if desktop inputs are newer than the binary
  N->>D: Launch detached
  D->>D: Check single instance using a named event
  D->>H: Start host with stdin connected
  H->>H: Probe /api/health
  alt Compatible server already running
    H-->>D: SHARED http://127.0.0.1:43817
  else Start a new server
    H->>H: startDesks(), lock database, discover CLIs, recover
    H-->>D: OWNED http://127.0.0.1:43817
  end
  D->>W: Open server URL
  Note over D,H: Closing stdin on app exit shuts down an owned server and its active runs
```

| Arguments | Behavior |
|---|---|
| `--desktop` | Build if needed, start the Windows app and exit the launcher. |
| `--native-host` | Print `OWNED` and the address for a server it starts. Exit on stdin close. If a compatible server already exists, print `SHARED` and the address, then exit the host. |
| None | Run the standalone server (`npm run serve`) until **Ctrl+C**. |

A second app instance signals `Local\Desks.ShowOffice` to reopen the existing window. An SQLite `BEGIN EXCLUSIVE` lock on `desks.sqlite.owner` gives one process ownership of a notebook database. The native host verifies the app name and protocol version from `/api/health` before sharing a server.

WebView2 sends the rendered desk state to the Windows host. The mini bar compares it with the previous state, determines which notebook needs attention and selects a sound. Selecting a row or a tray notification sends the desk ID back to the UI. Visibility, position, always-on-top and sound settings persist in `%LOCALAPPDATA%\Desks\minibar.json`. [Window](../desktop/Program.cs) · [Mini bar](../desktop/MiniBar.cs)

## Modules

| Area | Source | Responsibility |
|---|---|---|
| Local server and notebooks | [server](../server.mjs), [store](../store.mjs) | `pump` selects runnable work and `work` drives calls. Store transactions group scheduling, state transitions and notebook entries. |
| CLI integration | [cli](../cli.mjs), [Codex turns](../codex-turn.mjs), [provider catalog](../provider-catalog.mjs) | Discovery, ordinary prompts, output parsing and session recovery. Codex steering and interrupts use app-server JSON-RPC. |
| Attachments and review material | [attachments](../attachments.mjs), [CLI snapshots](../cli-snapshots.mjs) | Validate formats, convert inputs per CLI and collect Git changes for ordinary implementation and project review. |
| Direction comparison and design agreement | [store](../store.mjs), [consensus](../consensus.mjs), [consensus view](../public/consensus-view.js) | Schedule stages, persist responses, resolve issues and derive seat state. |
| Implementation agreement | [state](../build-state.mjs), [runner](../build-runner.mjs), [output](../build-output.mjs) | Plan and review transitions, submitted versions, verification evidence and stage response schemas. |
| Working copies and writes | [files](../build-files.mjs), [tools](../build-tools.mjs), [sandbox](../build-sandbox.mjs), [boundary](../build-boundary.cs), [apply](../build-apply.ps1) | Store content by hash, expose stage tools, check original-folder write boundaries and run commands on verification copies. The applier checks prior bytes per file. |
| Writer process lifetime | [process guard](../process-guard.mjs), [PowerShell guard](../process-guard.ps1) | Group Windows implementation processes and children in a Job Object and verify termination. |
| Usage and inventory | [weekly usage](../weekly-usage.mjs), [inventory](../extension-inventory.mjs), [extensions UI](../public/extensions.js) | Read quota and compare detected skills/plugins per user or project against required items. |
| Browser UI | [app](../public/app.js), [response](../public/response.js), [document preview](../document-preview.mjs), [seat motion](../public/seat-motion.js) | Compose instructions, refresh state, render replies, preview project Markdown and animate seats. |
| Windows UI | [Program](../desktop/Program.cs), [tray](../desktop/DeskTray.cs), [mini bar](../desktop/MiniBar.cs), [sounds](../desktop/DeskSounds.cs) | Own the WebView2 window and server lifetime, tray, task mini bar and notification sounds. |

## Data model

`desksSettings.language` stores the display language for all windows. The app initializes it from Windows if unset. A state refresh applies the saved value. To add a language, register it in [languages.js](../public/languages.js) and translate [browser strings](../public/locales), [server messages](../locales) and [Windows resources](../desktop/Labels.resx). Notebook contents and user input remain in their original language.

SQLite uses WAL mode and foreign keys. Startup checks both `PRAGMA user_version` and the actual schema before migrating. Implementation agreement reads archived contents by hash under `desks.sqlite.builds/objects`. Stop the server and copy the database and the complete sibling archive together. [Storage and recovery](USER-GUIDE.en.md#storage-and-recovery)

```mermaid
erDiagram
  projects ||--o{ tasks : contains
  projects ||--o{ decisions : versions
  projects ||--o{ runs : schedules
  tasks ||--o{ attachments : holds
  runs ||--o{ entries : records
  runs ||--o| questions : asks
  runs ||--o{ supplements : receives
  runs ||--o| jointDesigns : coordinates
  jointDesigns ||--o{ designSteps : stages
  runs ||--o| buildRuns : implements
  buildRuns ||--o{ buildRecords : verifies
  buildRecords ||--o| buildReceipts : acknowledges
  entries ||--o| entryArtifacts : snapshots
  requiredExtensions ||--o{ extensionChecks : checks
  projects ||--o{ seats : deskId
  tasks ||--o{ seats : deskId
```

Project desks and task desks both use `deskId`. It equals the project ID on a project desk and the task ID on a task desk.

| Table | Key columns | Meaning |
|---|---|---|
| `projects` | `folder`, unique `folderKey`, `goal`, `referenceFolders`, `claudeCommands` | Registers a primary folder once and stores named reference paths. Claude review-command pre-authorization for new agreements defaults to off. |
| `repositories` | case-insensitive `alias`, `folder`, `type`, `status`, `gitDir`, `commonDir`, `identity` | Registered worktrees and separate checkouts move from pending to active to removed. Saved filesystem/Git identities detect replacements. |
| `tasks` | `owner`, `done`, `revision`, `repositoryId` | The owner holds the notebook. Revision supports optimistic concurrency. A null repository uses the primary folder. |
| `seats` | PK(`deskId`, `provider`), `model`, `effort`, `sessionId`, `cursor`, `decisionVersion` | Per-desk provider settings, CLI session and the last notebook position delivered to that seat. |
| `runs` | `purpose`, `status`, unique `requestId`, `folder`, `throughSeq`, `decisionVersion`, `pid` | One scheduled task can contain multiple model calls. Its fixed folder determines scheduling conflicts. |
| `jointDesigns`, `designSteps` | `runId`, `baseline`, `round` and `stage`, `provider`, `targetId`, `attempt` | Baseline, rounds, owners, target versions, responses and retries for comparisons and agreements. |
| `entries` | `seq`, `kind`, `author`, `runId` | Event kinds include `goal`, `request`, `answer`, `supplement`, `activity`, `move`, `result`, `question`, `error`. |
| `entryArtifacts` | `body` | Full snapshot JSON. `entries.artifacts` retains a path summary. |
| `buildRuns` | `runId`, `state` | Current unit, version, validation inputs, roles, pending user response and `followUps` for assumptions, holds, disagreements and manual checks. |
| `buildRecords` | `id`, `runId`, `kind`, `body` | Plans, submissions and checks. Version file entries reference content hashes. |
| `buildReceipts` | `attempt`, `fingerprint`, `recordId` | Identifies processed responses and prevents duplicate application. |
| `attachments` | `bytes` (BLOB), `entryId`, `position` | Uploaded originals. A missing entry ID means the file has not been sent. |
| `supplements` | `mode`, `status`, `nextRunId` | Instructions added to an active or queued run. |
| `questions` | `status`, `options`, `nextRunId` | One open decision request per desk. |
| `decisions` | PK(`projectId`, `version`), `withdrawn` | Versioned project decisions, edits and withdrawals. |
| `requiredExtensions` | `id`, unique (`provider`, `kind`, `identifier`), `name`, `source` | Required extensions shared by all desks. |
| `extensionChecks` | PK(`itemId`, `scope`), `status`, `checkedAt` | Last result per user environment (empty scope) or project ID. Removing the registration removes its checks. |
| `extensionInventories` | PK(`scope`), `inventory`, `checkedAt` | Installed items and timestamps by environment, provider and kind. An incomplete lookup preserves the previous list and time. |

Before the first check, installation is unknown. A returned identifier means installed. Absence from a complete list means installation is needed. Absence from a partial list remains unknown. Claude `project` and `local` plugin entries are matched to registered project paths. Unresolvable scopes make an inventory incomplete.

### Integrity rules

| Index or constraint | Guarantee |
|---|---|
| `active_desk` | One queued, running or uncertain run per desk. |
| `active_folder_writer` | One running or uncertain ordinary implementation per working folder. The scheduler also checks overlapping folders. |
| `open_question` | One open question per desk. |
| Unique `runs.requestId` | Repeating a request returns the existing run. |

The partial `entries_latest` index on `deskId` and `seq` excludes activity so `/api/state` can find the latest entries for other desks without scanning activity rows. Startup adds it to existing databases.

## Run lifecycle

Moving a notebook updates its owner and revision. Sending an instruction or starting collaboration schedules a run. Ordinary tasks have one run status. Collaboration also tracks individual stages.

| Request | Purpose | Unit of work | Result |
|---|---|---|---|
| Chat/design, notebook review, project review, implementation | `chat`, `review`, `projectReview`, `implement` | One seat’s notebook task | Answer, design, saved changes or question |
| Compare directions | `jointDesign` | Two proposals, cross-reviews, synthesis | Comparison and recommendation |
| Design agreement | `consensus` | Drafts, version, responses | Adopted text or unresolved report |
| Implementation agreement | `agreedBuild` | Unit plan, criteria review, implementation and review | Submitted versions and acceptance evidence or disagreement |

Explanations, plans and ordinary design requests classify as `chat`. Historical `design` runs still display as design. In collaboration, the stage determines whether the seat is designing or reviewing.

```mermaid
stateDiagram-v2
  [*] --> queued: submit / answer / follow-up
  queued --> running: claim()
  queued --> cancelled: cancel
  running --> completed: result
  running --> question: status=decision
  running --> failed: error or non-writing run interrupted
  running --> cancelled: stop
  running --> uncertain: implementation interrupted
  uncertain --> cancelled: user confirms termination
  question --> [*]: answer schedules a new run
```

1. `Store.submit` checks the owner, revision, open questions and held instructions. It creates the queued run and request entry in one transaction.
2. `pump()` claims ordinary tasks, build stages or design stages through `claim`, `claimBuild` and `claimDesign`. Implementation coordinates with writers and project reviews in identical or nested folders. Claiming fixes the session, seat cursor, notebook end (`throughSeq`) and decision version.
3. `work()` gathers attachments for the requests being delivered (up to 32 MiB combined) and calls `executeRun()`. CLI activity is limited to 4,000 characters and announced over SSE.
4. `Store.finish()` atomically records results, questions or errors, updates the seat session and cursor, and schedules eligible follow-ups.
5. `Store.recover()` leaves interrupted ordinary implementation uncertain and reserves the writer slot until the user checks process termination and files. Interrupted read tasks and active design stages fail. A build attempt missing its result becomes blocked and retains folder ownership while partial application or termination is unresolved.

### Compare directions

One parent run occupies the desk. `jointDesigns` captures the goal and seat settings. `designSteps` stores proposals, reviews, synthesis and questions per round. Start with `startDesign`, read originals through `GET /api/designStep?id=` and use `resumeDesign` to answer a question or retry the failed stage. Stage CLIs use fresh sessions and leave ordinary seat cursors intact. Steps with `joint.mode='joint'` use comparison instructions and `consensus` selects the agreement prompt.

### Design agreement

One parent `consensus` run uses `startDesign` with `mode:'consensus'` and a response limit of 2, 4 or 6, plus `resumeDesign` and `designSteps`. Two `draft` stages precede the first `version`, then `response` turns start at 1. Each addresses the prior version. A `revise` verdict includes the complete replacement text. Agreement requires `agree` from the opposite seat.

[consensus.mjs](../consensus.mjs) defines issue rules and response schemas. `jointDesigns` holds `ledger`, `maxTurns` and `outcome` (`agreed`, `userDecided`, `unresolved`). Consecutive `keep` verdicts without new evidence escalate an issue. The question is recorded with issue IDs on the next response stage, or the current stage if passed along with agreement. Send `answers` keyed by issue ID to `resumeDesign`. Recording the response, merging the ledger and scheduling the next stage is atomic. State includes a summary. Read the full ledger through `GET /api/ledger?runId=`. [Seat display functions](../public/consensus-view.js)

Answers to ordinary questions during the first version or a response also become decisions in the current round. An answering seat mid-response must revise the version on that turn. The opposite seat must agree to the revision. The CLI output schema and storage layer enforce both requirements.

### Implementation agreement

`POST /api/startBuild` checks the notebook owner, revision and open questions. The writer proposes units and acceptance criteria, and the reviewer checks the plan. With plan preview enabled, implementation waits for the user after plan agreement.

1. **Create a working copy.** Enumerate tracked files and non-ignored untracked files. Store supported contents by hash and reconstruct a separate copy. The writer edits it with Desks tools allowed for this stage.
2. **Apply to originals.** Record targets, before/after state and authorization. Check the authorization and original bytes for each file. External edits, new instructions or project decisions can interrupt application. Compare proposals against originals. Absorb edits to a submitted file automatically up to twice per unit. A change outside the files named by criteria refreshes the validation input for review. If a merge would discard the user’s lines, restore their edit in the working copy, retain the proposal and record a follow-up.
3. **Review pinned inputs.** Review binds to the submitted version, validation input and agreed criteria. `inspect` reads a location in a fixed file. `command` runs a registered command in a fresh isolated copy. `userCheck` stores the user’s pass/fail choice and observation. For the same version, input and criterion, the latest check wins. A failed mandatory criterion blocks approval. An unperformed manual check is deferred to follow-ups. Historical observations without a verdict do not count as a pass.
4. **Approve or record disagreement.** Approval stores evidence and the unit submission before advancing. After two objections to the plan, continue with the latest plan. Outstanding findings after a third review mark the unit `held`. Record objections and findings as `unresolved` in `followUps`, indicating the notebook owner’s side. Older stopped builds keep their user-accept and resume actions.

Agents record reversible assumptions in response `assumptions`, pinned into later calls as `assumption` follow-ups. If an agent asks a question, the server first asks it once to make the choice. `dependsOn` references an earlier unit number. A unit dependent on an unresolved unit becomes `held` (`skipped`) without starting. A review finding with `cause: external` must point to an out-of-scope file in the review snapshot’s `outsideChanges`.

The final card, result and summary expose the follow-ups. `buildAction` with `confirmFollowUps` marks selected items `confirmed`. Selected corrections can become instructions for a new `startBuild`. The card counts external changes under `absorbed`. New builds inherit `projects.claudeCommands` unless the request explicitly overrides it. Use `POST /api/buildAction` for instructions and user choices and `GET /api/buildDetail` for versions, verification and merges. A historical version-to-version diff is distinct from a comparison with today’s originals. [State and verification tests](../test/build.test.mjs)

### Additional instructions

| Mode | When | Transition |
|---|---|---|
| `append` | Run is still queued | Mark `attached` and include in the first prompt. |
| `steer` | Active turn with live input | Codex uses app-server `turn/steer`. Move from `sending` to `delivered` or `unconfirmed`. See Claude delivery below. |
| `next` | Work for the next turn | `pending` becomes `scheduled` on success or `held` on failure, question or interruption. |
| `replace` | Stop and continue with a different instruction | Stop the current run and schedule a new one for the same seat. |

Held instructions must be resolved or withdrawn before moving or completing a notebook.

### Constructing notebook prompts

New conversations enter as `auto`. An independent CLI in a temporary folder classifies the message using recent conversation and requeues the same run. Codex prefers 6.1 Terra from its model list and Claude uses Haiku. The actual task uses the seat’s model and effort. Explicit handoff reviews, implementation and answers to open questions already have an assigned purpose.

Omitting `answer.purpose` retains the previous role. An explicit `chat` or `implement` changes the next turn. A `review` or `projectReview` with `independentReview: true` opens a fresh session and selects the proposal, requirements, attachments and snapshots related to its target. Its session and cursor do not overwrite the ordinary seat.

`notebookPrompt` sends changes since the seat last saw the notebook. The prompt can include the following material.

- Role, project folder and rules for `completed` and `decision` responses.
- Project/task names and goals when new or changed. Registered reference folder names and paths refresh when changed. Per-run read tools list, search or read these folders on demand.
- Project decisions since the seat’s last version, and the original instruction and later conversation needed to rebuild a new session.
- On project desks, new or changed child task status. On resume, requests, replies and changed paths after the seat cursor. For the seat’s own previous replies, only newly collected paths need delivery.
- A temporary per-file index for pinned notebook review changes or Git changes at project-review start. Ordinary implementation stores unified diffs with three lines of context against the working folder just before execution. An unterminated final line carries Git’s `\ No newline at end of file` marker. Each result retains up to 1,000 paths and lists the first 100 in the prompt. Omitted file bodies and paths beyond the cap are counted separately. Temporary materials are removed on CLI exit.
- The current instruction and its supplements. `shorten` bounds long items by keeping the beginning and end.

## CLI integration

| Behavior | Codex | Claude Code |
|---|---|---|
| Discovery | PATH, `%APPDATA%\npm`, desktop app package, `~/.local/bin`, WinGet links | PATH, `~/.local/bin`, WinGet links and packages |
| Execution | `codex app-server` JSON-RPC starts or resumes a thread and starts, steers or interrupts a turn. An incompatible initial connection in ordinary work can fall back to `codex exec --json`. Implementation agreement requires app-server. | `claude -p --output-format stream-json --include-partial-messages`. Ordinary single-agent runs keep input open with `--input-format stream-json --replay-user-messages`. |
| Structured replies | `--output-schema` or app-server `outputSchema` | `--json-schema` |
| Chat/design and review | Approval review on behalf of the user, with role instructions restricting edits | `--tools Read,Glob,Grep,Bash,Skill,WebSearch,WebFetch,Agent --permission-mode auto`. Subagents inherit the tool ceiling. Role instructions restrict shell writes. |
| Ordinary implementation | Approval review for project edits and validation | Adds `Edit,Write` in auto permission mode |
| Implementation agreement | Stage-specific Desks tools | `Read,Glob,Grep,Skill` plus stage tools, without web tools or subagents |
| Extensions | Ordinary work uses Codex plugin and web-search settings and permits subagents. Hooks, app connections, computer and browser control are disabled. | `--strict-mcp-config`. Hooks follow user settings except in classification, isolated agreement review/external request analysis and implementation agreement. Classification and isolated reviews also disable slash commands. |
| Resume | `thread/resume`, or fallback `exec resume <id>` | `--resume <id>` |
| Attachments | Images via `--image` or input blocks. PDFs via `pdftotext`. The server caches up to 32 recent extractions and concurrent identical PDFs share one extraction. | Original images and PDFs as base64 blocks |
| Weekly quota | `account/rateLimits/read` without a model call | Parses `claude -p /usage` |
| Per-call tokens | Parent-thread totals. A resumed call needs its prior cumulative baseline. | Fresh sessions use latest per-model totals including subagents. Resumed calls sum deduplicated per-result increments or report unknown when unavailable. |

Ordinary Codex notebooks use `workspace-write`, `approvalPolicy=on-request` and `approvalsReviewer=auto_review` for new and resumed sessions. Codex reviews approval requests. Classification and fallback also use `codex exec --approve-for-me`. Classification disables shell tools in a temporary folder. Implementation agreement uses `read-only` and `approvalPolicy=never`, with stage tools for edits and checks.

If a session is missing or incompatible with the model, Desks rebuilds notebook context and retries once in a fresh session. A resumed build review receives newly recorded user observations. A fresh session receives the latest observation per criterion for that version/input. On Windows, writer CLIs use a Job Object and a termination-request file. Other ordinary child processes are stopped with `taskkill /t /f`.

### Codex settings in Desks

The desktop app and CLI share baseline configuration. Desks passes overrides as command arguments, thread options or turn settings. [Codex settings](https://learn.chatgpt.com/docs/config-file/config-basic) · [App-server integration](../codex-turn.mjs) · [CLI invocation](../cli.mjs)

- **Ordinary notebook and fallback.** Both use Codex web-search settings. Search queries, page opens and in-page finds appear in activity. Ordinary notebooks allow subagents. Classification, summaries and implementation agreement disable them. Desks turns off hooks, apps, computer and browser control.
- **Subagents.** V1 counts app-server `spawnAgent` or exec `spawn_agent` attempts once per ID. Activity records observed starts, failures and interruptions and notes missing results at turn end. V2 counts successful creations from `subAgentActivity` with `started` and shows the path. Codex 0.170.0 `exec --json` can omit V2 creation events. The fallback skill list explains this limitation. Historical records do not distinguish V1/V2.
- **MCP.** Registered reference folders enable Desks lookup tools. Implementation agreement adds them to its stage-specific `desks` server. In the tested Windows configuration, user MCP servers remained listed for ordinary and agreement runs. A temporary agreement thread also reported non-Desks tools via `mcpServerStatus/list`. Approval evidence comes from Desks’ own version-bound records.
- **Approval and working directory.** Ordinary sessions work in the project with on-behalf approval and the Windows sandbox set to `elevated`. Ordinary chat and review write restrictions are role instructions. Implementation agreement uses separate seat folders, disabled shell, read-only sessions and tools selected per stage. Project-local skill discovery can therefore differ.
- **Auxiliary calls.** Ordinary work loads user settings. Classification and agreement summaries use temporary folders with `--ignore-user-config` and `--ephemeral`, disabling shell and search. Summaries are read-only. Agreement app-server passes `web_search="disabled"`.
- **Model and context.** The turn receives the seat model, reasoning effort and Fast priority setting. Classification prefers Terra low when available. Summaries default to Terra high. Prompts include role, decisions, preceding turns and the response schema. Unsupported app-server client requests receive an unsupported response.
- **Executable and queries.** Windows prefers a user npm installation, which may differ from the desktop bundle. Standalone CLI use clears desktop-only runner variables. `--disable remote_plugin` applies only to installed plugin inventory. Model and quota queries run separately from notebook turns.

The fallback uses `-C` for the working directory and `--skip-git-repo-check` for non-Git folders. `--json`, `--output-schema` and `--output-last-message` carry activity and final answers. App-server uses JSON-RPC and `outputSchema` for the same purpose. Build verification runs a separate `command/exec` with writes scoped to its execution copy and networking disabled. [Verification runner](../build-sandbox.mjs)

### Claude settings in Desks

The settings below were checked with Claude Code 2.1.318 on Windows. [CLI invocation](../cli.mjs)

- **Hooks and skill shell commands.** The sealed paths (classification, isolated agreement review/external request analysis, implementation agreement) pass `disableAllHooks` and `disableSkillShellExecution`. Other runs retain configured user, project and plugin hooks and shell commands in skill bodies. Session-start plugins can inject rules automatically. Hooks and skill commands bypass approval review and can create files inside or outside the project. Bash in chat/design and review goes through approval. Hook-supplied rules may persist when the seat resumes.
- **Skill instructions.** Outside classification and isolated review, `--append-system-prompt` directs Claude to invoke a named skill with `Skill` or use a skill whose description matches before answering.
- **Web.** Ordinary work, comparison and design agreement permit `WebSearch` and `WebFetch`. Detailed activity records queries and addresses. With `Agent` available the CLI can delegate page reading.
- **Subagents.** Each top-level `Agent` attempt counts once. Activity records the attempt and observed result or failure, or one unconfirmed result if output ends without one. Counts come from `activityType='subagent'`, run `subagentCount` and `/api/skills`’s `subagents`. Subagent tools appear in detailed activity. Nested replies and skill use do not count as top-level invocations. Project agents cannot exceed the run’s `--tools` even when they declare `Edit` or `Write`.
- **Background tasks.** `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` prevents a partial result from ending the turn while work continues. The run waits for subagents and commands.
- **Steering.** The CLI echoes the same `uuid` after reading an instruction. It stays in delivery while a long tool is busy. If delivery crosses a result, Desks waits for the next result. A run ending before acknowledgment leaves delivery unconfirmed. This live input applies to ordinary work.
- **Other limits.** MCP connects only the Desks tools needed for the run. External connectors, browser/computer control, a PowerShell tool and an interactive approval screen are unavailable. Prompts begin with role instructions, so slash commands are not interpreted.

## HTTP API

The UI uses `http://127.0.0.1:43817`. State snapshots provide summaries for rendering. Original stages, evidence and changes load on selection. Normal POST requests use JSON up to 512 KiB. Attachment uploads use raw bytes up to 4 MiB per file.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Returns `{app:'Desks', protocol, language}`. |
| GET | `/api/state?deskId=` | Summary snapshot and `providers`. |
| GET | `/api/events` | SSE. `change` signals desk state and `extensions` signals registration or inventory changes. An open menu rereads its selected scope. |
| GET | `/api/extensions?scope=` | Required items and stored results for a scope. |
| POST | `/api/addExtension`, `/api/removeExtension` | Register or remove required items. |
| POST | `/api/checkExtensions` | UI sends `background: true` and receives 202 on acceptance. Same-scope requests share a check. The server saves results and signals SSE. |
| GET | `/api/activities?runId=&after=` | Detailed activity, 100 events per page. |
| GET | `/api/run-usage?runId=` | Per-call token and cache figures, stage, resume flag, initial input character count and attachment metadata from SQLite `cliUsage`. |
| GET | `/api/progress?runId=&after=` | Progress and comparison stages after a sequence number, up to 100. |
| GET | `/api/designStep?id=`, `/api/ledger?runId=` | Full stage or design issue ledger. |
| GET | `/api/buildDetail?runId=&deskId=` | Records, version details and acceptance evidence selected by record ID, comparison mode, file path or unit number. |
| GET | `/api/entry?id=` | Entry with full change snapshot. |
| GET | `/api/attachment?id=&deskId=` | Original attachment bytes. |
| GET | `/api/project-file?projectId=&path=` | Current project file. Markdown renders as a document with heading links and images. With `line`, highlight the source line. Images and WAV retain their media types. |
| GET | `/api/weekly-usage` | Weekly usage with a five-minute cache. |
| POST | `/api/upload?deskId=&name=` | Raw attachment upload, up to 4 MiB. |
| POST | `/api/{operation}` | Dispatch `createProject`, `createTask`, `updateDesk`, `setSeat`, `submit`, `answer`, `complete`, `decide`, `move`, `discard` or `removeUpload` to its Store method. |
| POST | `/api/defer` | Move a notebook into/out of the drawer using `deskId`, `revision` and `deferred`. Persist `deferredAt` and the movement record together. |
| POST | `/api/startDesign`, `/api/resumeDesign` | Start comparisons/agreements, answer a stage question, retry a stage or begin a new round. |
| POST | `/api/startBuild`, `/api/buildAction` | Start builds, steer, answer, grant permissions, record manual checks, merge and accept. |
| POST | `/api/supplement` | Add instructions and deliver to the running CLI when appropriate. |
| POST | `/api/cancel` | Stop an active run or cancel queued work. |
| POST | `/api/resolve` | Confirm termination of an uncertain run. |
| POST | `/api/folder` | Windows folder picker. |
| POST | `/api/language` | Set the display language with `{"language":"ko"}` or `{"language":"en"}`. |
| POST | `/api/revealAudio` | Select a registered project’s WAV file in Windows Explorer. |
| POST | `/api/reprobe` | Rediscover the CLIs. |

## Security boundaries

- The server binds to `127.0.0.1`, compares the registered Host with the request URL and checks a supplied Origin for the same origin. It rejects `Sec-Fetch-Site: cross-site`. Responses carry CSP and `nosniff`.
- WebView2 stays on the app’s own origin. External links open in the default browser.
- Reply Markdown escapes raw HTML. Project links resolve to allowed files after checking real paths and registered folder boundaries. Supported images up to 2 MiB render inline. Larger images open via the original link. [Renderer](../public/response.js) · [Server](../server.mjs)
- Attachments are checked by extension and magic bytes. Names are never used as paths or commands. Attachment IDs from other desks are rejected.
- Snapshot collection excludes the contents of `.env`, `.npmrc`, private keys and certificates. It does not follow symbolic links.
- Activity and progress records mask bearer credentials, `sk-` keys and values assigned to `password`, `api_key` or `token`, and are limited to 4,000 characters. Existing records retain their original content and classification.
- Filesystem access follows each CLI’s sandbox and allowed tools. Answering a decision question does not expand permissions.
