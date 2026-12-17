# Developing Desks

[한국어](DEVELOPMENT.md) · English · [User guide](USER-GUIDE.en.md) · [Architecture](ARCHITECTURE.en.md)

## Development environment

Run PowerShell at the repository root. On Windows, install the .NET 10 SDK, .NET 10 Desktop Runtime, Edge WebView2 Runtime and Git with `git cat-file --batch-command -Z` support for batch queries. The first .NET build restores NuGet packages.

The app reads the committed `generated/` output. For TypeScript builds, tools and tests, install Node.js 22.17 or later and npm, then run `npm ci` for the [pinned dependencies](../package.json). The optional local MCP bridge and npm-installed AI CLIs also use Node.js.

## Run locally

| Task | Command |
|---|---|
| Windows app | `.\Desks.cmd` or `npm start` |
| Console server | `npm run serve` or `dotnet run --project features/api/backend/Desks.Server.csproj -c Release --no-launch-profile` |
| Build the Windows app and server | `dotnet build desktop/Desks.csproj -c Release` |
| Build the [probe](../test/backend/Desks.Probe.csproj) and [server](../features/api/backend/Desks.Server.csproj) | `npm run build:backend` |

Defaults are `http://127.0.0.1:43817` and `%LOCALAPPDATA%\Desks\desks.sqlite`. The [launcher](../desktop/Restart-Desks.ps1) restores an existing window or builds and opens the app. The app can share a server with a matching protocol. Quit from the tray for an app-owned server or use **Ctrl+C** for a console server.

Sign in to Codex CLI or Claude Code for real tasks, or both for two-seat collaboration. Codex uses `pdftotext` to extract PDF text.

### Try a temporary notebook

Use a separate database, an automatic port and disabled CLI discovery. Open the printed URL and register a temporary project.

```powershell
$sample = Join-Path ([IO.Path]::GetTempPath()) ("Desks-" + [Guid]::NewGuid().ToString("N"))
dotnet run --project features/api/backend/Desks.Server.csproj -c Release --no-launch-profile -- --db (Join-Path $sample 'test.sqlite') --port 0 --no-providers
```

In tests, pass a temporary database to `startDesks({dbPath, port:0})` in the [server fixture](../test/fixtures/server.mjs). Use the returned `url` and await `close()` at teardown.

## Feature development

1. Check `git status -sb` and `npm run inspect`. For example, `npm run focus -- files.path` shows the file name rule, example and caller. `npm run inspect -- files` lists dependencies and tests.
2. Use `npm run impact -- features/files/backend/FileNames.cs` for an explicit path or `npm run impact` for changes against HEAD and untracked files. It follows declarations and static references. Search both ends of HTTP, database and process contracts too.
3. Rebuild and restart the server after changing C# or embedded resources in `features/<id>/backend/`. Edit [strict TypeScript](../tsconfig.json) in `features/`, run `npm run build:ts` and include the updated `generated/` files. Register new browser modules in the [asset list](../features/api/backend/assets.json).
4. Add new features to the [catalog](../features/catalog.json). Put a README, code, tests and [feature.json](../features/files/feature.json) in the feature folder. Register external files under `adapters`, direct dependencies under `dependsOn` and side-effect-free rules under `policies`. Each task needs a unique text match in the target file for `at`, `example` and `caller`.

When compatibility changes, update the protocol versions in the [server](../features/protocol/backend/Server.cs) and [client](../features/protocol/version.ts) together and check connections from existing windows. Test schema changes on new databases and [older notebooks](AI-MIGRATION.md). [Source map and editing rules](AI-ARCHITECTURE.md) (Korean)

### C# feature boundaries

The [C# checker](../tools/backend-graph.mjs) allows calls between partial classes in one feature. For a cross-feature call, check the caller's `dependsOn`. Declare a direct dependency when it belongs there. If it would create a cycle, extract the shared contract or decision logic.

Each [existing exception](../tools/analysis/backend-dependencies.txt) pairs a calling file with a target file. Remove the pair when the call disappears or the dependency becomes explicit. Duplicate, unused and new pairs fail verification, including a swap that keeps the same count.

The [344 migration pairs](../tools/analysis/backend-dependencies.initial.txt) form a fixed reference protected by a digest. Keep this file intact and remove retired pairs from `backend-dependencies.txt` only. The checker rejects pairs outside the reference even before the first commit or in an archive without Git metadata.

The checker looks for a local merge target in order of preference, `origin/main`, then `main`. For a different target, set a local ref such as `$env:DESKS_BASE_REF = 'origin/release'` in PowerShell before checking. An unresolved override fails verification. The checker compares against the target's list if present. Even without a target branch it checks the two most recent versions of the list on the first-parent history to catch a restoration in the latest change.

## Tests

Select files and test names that directly exercise the requested change. Build the probe before running tests backed by C#. For example, to check file name rules, run the following.

```powershell
npm run build:backend
node --test --test-name-pattern '^파일명 허용과 비공개 여부' features/files/files.test.mjs
```

Check that the named test actually passed. Expand to callers if a test fails or the code search identifies affected callers. Use temporary projects and databases to check edit protection, retained locks after unconfirmed shutdown and duplicate start prevention.

To check local links and heading anchors in the distributed guides, run `node --test --test-name-pattern '^배포하는 개발 안내와 기능 문서' test/features.test.mjs`.

| Command | Scope |
|---|---|
| `npm run contracts -- check files.path` | Selected decision cases. Replace `check` with `interop` for a .NET serialization round trip. |
| `npm run check:architecture` | Ownership, references, generated output, public paths, C# and TS commands, queries, DOM elements and all decision cases |
| `npm run verify -- files` | Architecture checks plus the feature's tests and registered regressions. Specifying `files.path` still selects all of `files`. |
| `npm run verify -- changed` | Changes against HEAD and affected features. `npm run verify:browser -- changed` also runs registered browser checks. |

**Run full checks only when the user requests them.** An empty change set, missing Git metadata or an unregistered path expands `changed` to all features. `npm run verify` covers all registered features. `npm test` builds the probe and runs `test/*.test.mjs` and `features/*/*.test.mjs`.

### Register shared tests

For each case in `test/*.test.mjs`, register its file and a distinct behavior prefix in the owning feature's `features/<feature>/feature.json`. Put variable labels after the behavior in parameterized tests, as in the [providers example](../features/providers/feature.json). Verification selects `features.test.mjs` and `contracts.test.mjs` as whole files when all features are selected.

| Group | When it runs |
|---|---|
| `regression` | Both `verify` and `verify:browser` for the feature |
| `browser` | Only `verify:browser` for the feature |
| `optional` | Set up the [opt-in conditions](#live-cli-and-opt-in-checks) and run the file and named cases separately |

Even for a single feature, the [registration check](../tools/test-map.mjs) scans declarations in all shared files for missing files or cases, unmatched names and conflicting groups. The [runner](../tools/verify-tests.mjs) requires an actual pass for each selected prefix in its file.

### Browser automation

Point `DESKS_PLAYWRIGHT` to the absolute path of the Playwright module. To use an installed Chromium browser, set `DESKS_BROWSER` to its executable path. For a fresh setup, install the tools in a temporary folder.

```powershell
$browserTools = Join-Path ([IO.Path]::GetTempPath()) 'desks-browser-tools'
npm install --prefix $browserTools --no-save --package-lock=false playwright
& (Join-Path $browserTools 'node_modules/.bin/playwright.cmd') install chromium
$env:DESKS_PLAYWRIGHT = (Resolve-Path (Join-Path $browserTools 'node_modules/playwright')).Path
```

After building the probe, test reload during submission with `node --test --test-name-pattern '^서버가 지시를 받은 뒤 응답 전에 새로고침해도' test/browser.test.mjs`.

### Live CLI and opt-in checks

The [test probe](../test/backend/Program.cs) disables CLI discovery by default. Set the variables below only in the shell for the selected check. `DESKS_NO_PROVIDERS=1` disables CLI discovery in the C# server and probe. The separate Node.js MCP test uses `DESKS_CODEX_TEST_CLI`.

| Setting | Check |
|---|---|
| `DESKS_LIVE_TEST=1`, `DESKS_LIVE_CODEX=1`, `DESKS_LIVE_CLAUDE=1` | [Live accounts](../test/live.test.mjs) for two-agent handoff or each CLI's attachments, follow-ups and stop |
| `DESKS_LIVE_JOINT=1`, `DESKS_BUILD_LIVE=1` | Live [direction comparison](../test/joint-design.test.mjs) or [implementation consensus](../test/build-live.test.mjs) |
| `DESKS_BUILD_COMMAND=1` | Windows Codex sandbox for [build checks](../test/build.test.mjs) and [merge verification](../test/worktree-merge-checks.test.mjs). Windows may prompt for sandbox setup. |
| `DESKS_MIGRATION_SOURCE` | Database path for the [migration test](../test/taskdesk.test.mjs). It opens the source read-only and checks a backup. The default is a [synthetic notebook](../features/storage/fixtures/legacy-v6.sql). |

Live accounts incur model usage. Set `DESKS_TEST_CODEX_MODEL` for handoff, direction comparison or implementation consensus. In the handoff test, `DESKS_LIVE_FIRST=claude` selects the designer and `DESKS_TEST_TMP` sets the temporary Git parent folder.

### Windows window and tray

Close Desks and free port 43817 before running these commands in PowerShell 7.3 or later. The [smoke test](../test/windows-smoke.ps1) disables CLI discovery in a separate profile and checks tray restore, notifications, shutdown and restart.

```powershell
dotnet build desktop/Desks.csproj -c Release
npm run build:backend
pwsh -NoProfile -File ./test/windows-smoke.ps1
```

For the mini bar alone, run `dotnet run --file test/minibar-smoke.cs`.

## Use Desks from a separate Codex session

Open Desks on the default port and register the bridge from the repository root. Keep the name `desks-local` so Desks can disable these tools in its own Codex sessions.

```powershell
codex mcp add desks-local -- node (Resolve-Path ./desks-local.mjs).Path
$desksSkillRoot = Join-Path $env:USERPROFILE '.agents/skills'
New-Item -ItemType Directory -Force -Path $desksSkillRoot | Out-Null
Copy-Item -Recurse -LiteralPath ./skills/desks-work -Destination $desksSkillRoot
```

In a new Codex session, select `$desks-work` or ask “Which Desks tasks need my attention?” Confirm within 30 seconds if an instruction or handoff would end a resumable workflow or a handoff would cancel a question or held instruction. Open the notebook to continue the workflow or if the client cannot display the prompt.

To check tool visibility, set `DESKS_CODEX_TEST_CLI` to the absolute path of the Codex executable or the npm package's `bin/codex.js` and run `node --test --test-name-pattern '^실제 Codex는 직접 실행에서만' test/desks-local.test.mjs`. Expect four tools in a separate session and zero in an internal one.
