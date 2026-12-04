# Developing Desks

[한국어](DEVELOPMENT.md) · English

Run the PowerShell commands below in the repository folder containing `package.json`. For the notebook workflow see the [user guide](USER-GUIDE.en.md). For startup order, execution and storage see the [architecture guide](ARCHITECTURE.en.md).

## Development environment

| Requirement | Used for |
|---|---|
| Node.js 22.17 or later, npm and Git | Local server, tests with temporary SQLite databases and Git repositories, project change comparisons |
| Windows, .NET 10 SDK or later, .NET 10 Desktop Runtime and Edge WebView2 Runtime | Building and running the WinForms app. The first build restores the WebView2 package from NuGet. |
| Codex CLI and/or Claude Code | Real agent work. Sign in to the CLI you use, or both CLIs for two-seat collaboration. |
| `pdftotext` | Extracting PDF text for Codex |
| PowerShell 7.3 or later | Windows window and tray smoke test |

The server and browser interface run directly from source. Neither normal startup nor the default unit tests require an npm install or frontend build. [Package scripts](../package.json) · [Windows project](../desktop/Desks.csproj)

## Run locally

| Task | Command |
|---|---|
| Open the Windows app | `npm start` or `.\Desks.cmd` |
| Develop in the browser | `npm run serve`, then open `http://127.0.0.1:43817` |
| Build only the Windows app | `dotnet build desktop/Desks.csproj -c Release` |
| Run the default tests | `npm test` |

`npm start` rebuilds if the Release executable is missing or native source, project settings, icons, embedded avatars or sounds have changed. Reload the page after editing browser files. Restart the server after editing server modules.

Both launch modes default to `%LOCALAPPDATA%\Desks\desks.sqlite` on Windows. The desktop app can share a compatible server on the same port. Quit an app-owned server from the tray. Stop a console-owned server with **Ctrl+C** in its console. In tests, pass a temporary `dbPath` and `port: 0` to `startDesks`, use the returned `url` and call `close()` at teardown. [Server entry point](../server.mjs) · [HTTP test examples](../test/server.test.mjs)

## Where to make changes

| Area | Start here |
|---|---|
| Notebook state, persistence, recovery and HTTP | [store.mjs](../store.mjs), [server.mjs](../server.mjs) |
| CLI discovery, prompts, sessions, snapshots and attachments | [cli.mjs](../cli.mjs), [codex-turn.mjs](../codex-turn.mjs), [cli-snapshots.mjs](../cli-snapshots.mjs), [attachments.mjs](../attachments.mjs) |
| Providers, installed extensions and quota | [provider-catalog.mjs](../provider-catalog.mjs), [extension-inventory.mjs](../extension-inventory.mjs), [weekly-usage.mjs](../weekly-usage.mjs) |
| Design verdicts, issue ledger, versions and seats | [consensus.mjs](../consensus.mjs), [consensus-view.js](../public/consensus-view.js) |
| Implementation stages, responses, submissions and review tools | [build-state.mjs](../build-state.mjs), [build-output.mjs](../build-output.mjs), [build-runner.mjs](../build-runner.mjs), [build-tools.mjs](../build-tools.mjs) |
| Working copies, isolated commands, write checks, application and child process cleanup | [build-files.mjs](../build-files.mjs), [build-sandbox.mjs](../build-sandbox.mjs), [build-boundary.cs](../build-boundary.cs), [build-apply.ps1](../build-apply.ps1), [process-guard.mjs](../process-guard.mjs), [process-guard.ps1](../process-guard.ps1) |
| Browser UI, replies, Markdown preview and seats | [public/](../public), [app.js](../public/app.js), [response.js](../public/response.js), [document-preview.mjs](../document-preview.mjs), [seat-motion.js](../public/seat-motion.js) |
| Windows window, tray, mini bar and sounds | [Program.cs](../desktop/Program.cs), [DeskTray.cs](../desktop/DeskTray.cs), [MiniBar.cs](../desktop/MiniBar.cs), [DeskSounds.cs](../desktop/DeskSounds.cs) |

To check seat sprites, open the [seat motion preview](seated-preview.html?lang=en) and select an action for each character.

## Tests

`npm test` discovers `test/*.test.mjs`. The default run does not call live models when the opt-in switches are unset. For a single file, pass its path to the Node test runner.

```powershell
node --test test/consensus.test.mjs
```

| Coverage | Tests |
|---|---|
| Notebooks, SQLite, recovery, HTTP, attachments and migrations | [store](../test/store.test.mjs), [server](../test/server.test.mjs), [task desk](../test/taskdesk.test.mjs) |
| CLI input and output, skills, extensions and weekly usage | [CLI](../test/cli.test.mjs), [skills](../test/skills.test.mjs), [extensions](../test/extensions.test.mjs), [weekly usage](../test/weekly-usage.test.mjs) |
| Per-call input, output, cached tokens, resume and activity display | [invocation usage](../test/invocation-usage.test.mjs), [usage UI](../test/browser-usage.test.mjs) |
| Direction comparison, design and implementation agreement, review evidence | [joint design](../test/joint-design.test.mjs), [consensus](../test/consensus.test.mjs), [build](../test/build.test.mjs) |
| Markdown, seat motion, notebooks, notifications, images and mini bar | [response](../test/response.test.mjs), [seat motion](../test/seat-motion.test.mjs), [browser](../test/browser.test.mjs) |
| Real CLI exchanges and implementation agreement | [live](../test/live.test.mjs), [live build](../test/build-live.test.mjs) |

### Browser automation

On Windows, `dotnet run --file test/minibar-smoke.cs` exercises the real mini bar with deferred tasks, returned tasks and new replies. It checks the list, unread markers and sound selection.

Browser cases use Playwright and Chromium. Start a fresh PowerShell session with live-test switches unset. These commands install the test tools in a temporary folder and run the cases with simulated agents.

```powershell
$browserTools = Join-Path ([IO.Path]::GetTempPath()) 'desks-browser-tools'
npm install --prefix $browserTools --no-save --package-lock=false playwright
& (Join-Path $browserTools 'node_modules/.bin/playwright.cmd') install chromium
$env:DESKS_PLAYWRIGHT = (Resolve-Path (Join-Path $browserTools 'node_modules/playwright')).Path
node --test test/browser.test.mjs test/browser-usage.test.mjs test/extensions.test.mjs test/joint-design.test.mjs test/consensus.test.mjs test/build.test.mjs
```

Set `DESKS_BROWSER` to an installed Chromium-based browser executable to use it instead. `DESKS_SCREENSHOT`, `DESKS_OFFICE_SCREENSHOT` and `DESKS_CONSENSUS_SCREENSHOT` specify output paths for notebook, office and design agreement screenshots.

### Live CLI and opt-in checks

Each switch is independent. The first five use the signed-in accounts and consume model usage.

| Switch | Test file | Scope |
|---|---|---|
| `DESKS_LIVE_TEST=1` | `test/live.test.mjs` | Two accounts, from design through a user decision, implementation and review |
| `DESKS_LIVE_CODEX=1` | `test/live.test.mjs` | Codex reads images and PDFs, accepts a live instruction and stops |
| `DESKS_LIVE_CLAUDE=1` | `test/live.test.mjs` | Claude reads images and PDFs, queues a follow-up and stops |
| `DESKS_LIVE_JOINT=1` | `test/joint-design.test.mjs` | Both accounts propose, cross-review and summarize |
| `DESKS_BUILD_LIVE=1` | `test/build-live.test.mjs` | On Windows, both accounts take turns submitting, revising and approving |
| `DESKS_BUILD_COMMAND=1` | `test/build.test.mjs` | Windows Codex sandbox execution, write boundaries and cancellation without a model call |
| `DESKS_MIGRATION_SOURCE` | `test/taskdesk.test.mjs` | Open a supplied SQLite database read-only, migrate a temporary backup and check rows and foreign keys |

This example enables live direction comparison for one child process.

```powershell
cmd.exe /d /c "set DESKS_LIVE_JOINT=1&& node --test test/joint-design.test.mjs"
```

Use `DESKS_TEST_CODEX_MODEL` to override the Codex model for ordinary live runs, comparisons and implementation agreement. See each test for its default. In an ordinary live exchange Codex designs first. Set `DESKS_LIVE_FIRST=claude` to reverse the roles, or `DESKS_TEST_TMP` to choose the parent directory of temporary Git repositories.

### Windows window and tray

Close the desktop app and any development server using port 43817. Run the following commands in a Windows desktop session.

```powershell
dotnet build desktop/Desks.csproj -c Release
pwsh -NoProfile -File ./test/windows-smoke.ps1
```

The test uses temporary app data and a WebView2 profile. It checks tray minimize/restore, opening the right notebook from a notification, server cleanup on exit and reopening the same notebook. [Smoke test](../test/windows-smoke.ps1)

## When changing code

- Update notebook state in `Store` transactions and render the state confirmed by the server. A simple persistence operation can use `operations` in `server.mjs`. Execution control also needs request handling and the run pump.
- Give requests that create runs a `requestId` so retries are idempotent. Recovery after an interrupted file operation must account for writes already applied.
- Cover both new and existing databases. `CREATE TABLE IF NOT EXISTS` does not change columns on an existing table. Preserve rows and foreign keys when adding columns or rebuilding stage tables.
- When HTTP compatibility changes, update the server’s `protocol`, the browser’s `version.protocol` check and the `health.protocol` expectation in the HTTP tests.
- Use the conversational polite style for Korean UI copy. Include the licenses of distributed code, fonts and assets. [MIT License](../LICENSE)
