<div align="center">

<img src="public/brand/emblem.png" alt="Desks notebook with two bookmarks" width="96">

<h1>Desks</h1>

**A Windows app for working with Codex CLI and Claude Code in the same notebook.**

[한국어](README.md) · English

[Quick start](#quick-start) · [Your first notebook](docs/FIRST-NOTEBOOK.en.md) · [Collaboration modes](#collaboration-modes) · [Data and permissions](#data-and-permissions) · [Documentation](#documentation)

</div>

Open a **desk** for each project folder and a **notebook** for each task. Hand a result from Codex to Claude for review. Claude can read both your original request and the saved changes.

![Claude proposes a reading-status filter for a sample book collection, and Codex agrees to the design.](docs/work-notebook.png)

*Design agreement in the Reading Notes example project. The screenshots use the Korean interface.*

## Changes since the first release

- The server now runs on C# and .NET 10. The TypeScript interface comes prebuilt, so Desks can start without Node.js.
- Multiple notebooks can review the same project folder at once. Implementation waits for reviews in overlapping folders to finish.
- If the connection drops after you send a request, Desks checks whether the server received it using the original request ID and attachments. If a process may still be running, the next implementation in that folder waits for confirmation that it stopped.

**Before updating**, quit Desks from the system tray, stop any console server and [back up your notebooks and archived files together](docs/USER-GUIDE.en.md#storage-and-recovery). The new version opens your existing notebooks in place.

## Quick start

### Requirements

- Windows (tested on Windows 11), Git, the [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0) and [Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
- Sign in to [Codex CLI](https://developers.openai.com/codex/cli/) with `codex login`, or to [Claude Code](https://code.claude.com/docs/en/overview) with `claude auth login`. One CLI is enough to start a notebook. To compare proposals or ask the two agents to reach agreement, sign in to both.

### Run Desks

Clone the repository or extract the ZIP and double-click [Desks.cmd](Desks.cmd). The first launch restores NuGet packages and builds the Windows app and C# server. The repository includes the compiled TypeScript interface.

For a browser session, run this command at the repository root. Open the address printed by the server, normally `http://127.0.0.1:43817`. Press **Ctrl+C** in that console to stop it.

```powershell
dotnet run --project features/api/backend/Desks.Server.csproj -c Release --no-launch-profile
```

Desks runs without Node.js or an npm install. Development, tests and the optional `desks-local` bridge use Node.js 22.17 or later. Your project or an npm-installed AI CLI may have its own requirements. See the [development guide](docs/DEVELOPMENT.en.md).

### Start your first notebook

1. Choose **Create project**, select a project folder and choose **New task**.
2. Choose **Place notebook** at the Codex or Claude seat.
3. Enter “Read the README and startup scripts. How do I run this project for the first time?” and choose **Send**. The reply appears in the notebook.

[Illustrated guide to the first notebook and review](docs/FIRST-NOTEBOOK.en.md)

> [!IMPORTANT]
> An implementation task can edit files in the selected folder. Commit work you want to preserve before assigning it.

## Collaboration modes

Choose **Work mode** in the composer. [Mode guide](docs/USER-GUIDE.en.md#collaboration-modes)

| Goal | Choice |
|---|---|
| Read two proposals and their cross-reviews | Compare directions |
| Compare two short answers before seeing their authors | Pick blind |
| Get a design both agents accept | Design agreement |
| Plan, implement and review changes in a Git working folder | Implementation agreement |
| Get a fresh opinion or compare two reviews issue by issue | Independent review · Consensus review |
| Save a sequence of up to five steps and assign each to an agent | Add flow |

### Working in a notebook

- Type `#` to [reference another notebook](docs/USER-GUIDE.en.md#reference-another-notebook) or `$` to choose a skill. Attach images, PDFs, text or code. Codex needs `pdftotext` to read PDF text.
- Implement changes concurrently in separate [worktrees](docs/USER-GUIDE.en.md#repositories) and apply a verified commit to the default folder.
- Add instructions during a run or queue the next turn. Close the window to continue in the tray. Notifications and the mini bar show when you need to respond.
- Check tokens and cost estimates per call, see weekly quota remaining and [export a notebook as Markdown](docs/USER-GUIDE.en.md#export-a-notebook).

## Data and permissions

- The server listens on `127.0.0.1`. On Windows, notebooks and attachments are stored under `%LOCALAPPDATA%\Desks`. [Storage and recovery](docs/USER-GUIDE.en.md#storage-and-recovery)
- Each CLI uses the account you signed in with. Requests, relevant notebook history, attachments and project files read by the agent may reach that provider and count towards your account usage.
- Ordinary implementation edits the notebook’s working folder directly. Implementation agreement applies submitted changes from a working copy. Chat and design instruct the agent to avoid edits. For ordinary notebook and project reviews, Codex runs read-only and Claude’s shell commands are restricted to inspection. Claude hooks and skill commands can still write files. [Execution permissions](docs/ARCHITECTURE.en.md)

## Documentation

| Task | English | 한국어 |
|---|---|---|
| Take a notebook from first request to final review | [Your first notebook](docs/FIRST-NOTEBOOK.en.md) | [첫 공책](docs/FIRST-NOTEBOOK.md) |
| Use collaboration modes, notifications, settings and backups | [User guide](docs/USER-GUIDE.en.md) | [사용 가이드](docs/USER-GUIDE.md) |
| Understand the server, desktop app and storage | [Architecture](docs/ARCHITECTURE.en.md) | [아키텍처](docs/ARCHITECTURE.md) |
| Build, modify and test the app | [Development guide](docs/DEVELOPMENT.en.md) | [개발 가이드](docs/DEVELOPMENT.md) |

## License

Desks is available under the MIT License. You may use, modify, distribute and sell copies, including modified versions. Include the copyright and permission notices in all copies or substantial portions of the software. [MIT License](LICENSE)

[marked](public/vendor/marked-LICENSE.md), [Pretendard](public/fonts/Pretendard-LICENSE.txt) and the [WebView2 package](https://www.nuget.org/packages/Microsoft.Web.WebView2) have their own licenses. Desks is independent of OpenAI and Anthropic.
