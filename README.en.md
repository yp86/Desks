<div align="center">

<img src="public/brand/emblem.png" alt="Desks notebook with two bookmarks" width="96">

<h1>Desks</h1>

**A Windows app for working with Codex CLI and Claude Code in the same notebook.**

[한국어](README.md) · English

[Quick start](#quick-start) · [Your first notebook](docs/FIRST-NOTEBOOK.en.md) · [Collaboration modes](#collaboration-modes) · [Data and permissions](#data-and-permissions) · [Documentation](#documentation)

</div>

Ask Codex to implement a feature, then hand the notebook to Claude for review. Claude can read your original request and the changes Codex made. You can follow the review without copying instructions or diffs between terminals.

A **project desk** represents a folder on your PC. Give each task its own **notebook** to keep its instructions, decisions, replies and file changes together.

![Claude proposes a reading-status filter for a sample book collection, and Codex agrees to the design.](docs/work-notebook.png)

*Design agreement in the Reading Notes example project. The screenshots use the Korean interface.*

## Quick start

### Requirements

- Windows (tested on Windows 11), [Node.js 22.17 or later](https://nodejs.org/) and Git.
- The Windows app uses the [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0) and [Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
- Sign in to [Codex CLI](https://developers.openai.com/codex/cli/) with `codex login`, or to [Claude Code](https://code.claude.com/docs/en/overview) with `claude auth login`. One CLI is enough to start a notebook. To compare proposals or ask the two agents to reach agreement, sign in to both.

### Run Desks

Clone the repository or extract its ZIP. In the folder containing `package.json`, run the following command. There are no npm dependencies to install.

```powershell
npm start
```

You can also double-click [Desks.cmd](Desks.cmd). The first launch builds the Windows app and retrieves WebView2 from NuGet. For the browser interface, run `npm run serve` and open `http://127.0.0.1:43817`.

### Start your first notebook

1. Choose **Create project**, select a project folder and choose **New task**.
2. Choose **Place notebook** at the Codex or Claude seat.
3. Enter “Read the README and startup scripts. How do I run this project for the first time?” and choose **Send**. The reply appears in the notebook.

The illustrated tutorial takes that first reply through review, revision and completion. [Your first notebook](docs/FIRST-NOTEBOOK.en.md)

> [!IMPORTANT]
> An implementation task can edit files in the selected folder. Commit work you want to preserve before assigning it.

## Collaboration modes

| Mode | What you get | Edits project files as part of the task? |
|---|---|---|
| Compare directions | Two proposals, a review of each by the other agent, and a recommendation | No |
| Design agreement | A design both agents have agreed to, or a record of outstanding disagreements | No |
| Implementation agreement | Code changes against an agreed plan, reviewed by the other agent. Requires a Git project. | Yes |

### Working in a notebook

- **Hand off a result.** Give the other seat the notebook to review the last answer or implement it.
- **Share or reference work.** Copy a reply or notebook as Markdown, or save it with its images. Type `#` and select another notebook to reference its contents as they stood when you sent the instruction. [Export a notebook](docs/USER-GUIDE.en.md#export-a-notebook) · [Reference another notebook](docs/USER-GUIDE.en.md#reference-another-notebook)
- **Review a saved change.** Desks records Git changes from ordinary implementation so a reviewer can inspect the version the author actually produced.
- **Make decisions.** Answer an agent’s question to resume work. Save decisions at project level when they should apply to subsequent tasks.
- **Adjust a running task.** Send more instructions, queue the next turn, or stop and restart with a different instruction.
- **Provide context.** Attach images, PDFs, text or code, register reference folders, or type `$` to select a skill. Codex needs `pdftotext` to read PDF text.

### While the agents work

Close the window to keep running in the tray. The optional mini bar shows new replies and decisions that need your attention. Desks records notebook history and interrupted runs. You can also inspect weekly quota remaining, tokens per CLI call and estimated API costs where the CLI supplies sufficient data. The interface supports English and Korean.

## Data and permissions

- The server listens on `127.0.0.1`. On Windows, notebooks and attachments are stored under `%LOCALAPPDATA%\Desks`. [Storage and recovery](docs/USER-GUIDE.en.md#storage-and-recovery)
- Each CLI uses the account you signed in with. Requests, relevant notebook history, attachments and project files read by the agent may reach that provider and count towards your account usage.
- Ordinary implementation works directly in the project folder. Implementation agreement edits a working copy and applies submitted changes to the original. Chat, design and review may run shell commands for inspection and tests. Their role instructions restrict edits, but do not enforce read-only filesystem access. [Architecture and security boundaries](docs/ARCHITECTURE.en.md#security-boundaries)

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
