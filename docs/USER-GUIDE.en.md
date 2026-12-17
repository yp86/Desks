# Desks user guide

[한국어](USER-GUIDE.md) · English

Register a folder as a project and give each task its own notebook. [Your first notebook](FIRST-NOTEBOOK.en.md)

| What do you want to do? | Start here |
|---|---|
| Start Desks and send an instruction | [Launch and quit](#launch-and-quit) · [Notebook workflow](#notebook-workflow) |
| Work in separate folders, merge changes or automate a sequence | [Repositories](#repositories) · [Collaboration modes](#collaboration-modes) |
| Answer a question or change course during a run | [Decisions and follow-up instructions](#decisions-and-follow-up-instructions) |
| Send a file or inspect a change | [Attachments and results](#attachments-and-results) |
| Share a reply or use it in another task | [Export a notebook](#export-a-notebook) · [Reference another notebook](#reference-another-notebook) |
| Find unfinished work or change notifications | [Finding your work](#finding-your-work) · [Notifications and mini bar](#notifications-and-mini-bar) |
| Configure a seat or understand its usage | [AI connections and usage](#ai-connections-and-usage) · [Skills and plugins](#skills-and-plugins) · [Desk layout](#desk-layout) |
| Back up or recover interrupted work | [Storage and recovery](#storage-and-recovery) · [Frequently asked questions](#frequently-asked-questions) |

## Launch and quit

Desks starts in Korean or English based on your Windows display language. Change it for all windows in **Global settings**. Ask for the language you want inside a notebook. [Prerequisites and CLI sign-in](../README.en.md#quick-start)

| Interface | Start | Quit |
|---|---|---|
| Windows app | Double-click `Desks.cmd`. First launch builds the app and C# server. | Right-click the Desks tray icon and quit. Confirming also stops an app-owned server and its running AI tasks. |
| Browser | Run the `dotnet run` command in [Quick start](../README.en.md#quick-start) and open the address printed in the console, normally `http://127.0.0.1:43817`. | Press **Ctrl+C** in that console. Closing a browser tab leaves the server running. |

Closing or minimizing the Windows app leaves work running in the tray. Double-click the tray icon to return. Confirming an app restart interrupts active work and rebuilds the app as needed. If you started a console server first, the app shares it. Stop that server in its own console.

## Notebook workflow

1. Choose **Create project** to register a folder. Choose **New task**, enter a name, check the working folder and select **Create task**. Select **Place notebook** at a seat. For a notebook with the default agent already assigned, use **New conversation**.
2. Check the recipient and model. Press **Enter** or **Send**. Desks classifies ordinary instructions as chat/design, notebook review, project review or implementation. Implementation can edit the working folder directly. For ordinary implementation requests, Desks asks the agent to update affected documentation according to your instructions and project rules.
3. Select the notebook and assign review or implementation at the other seat, or drop it on that action. This starts immediately using the previous result.
4. Choose **Mark complete** after checking the result. Use **Reopen task** to continue later.

**Shift+Enter** starts a new line. **Tab** inserts four spaces. In a list, **Shift+Enter** creates the next item and **Tab** or **Shift+Tab** changes the level. Use **Shift+Enter** on an empty item to end the list.

**Notebook review** starts from saved results and changes. **Project review** examines current code, documentation, tests and Git changes. Both rely on code and recorded checks. Codex runs read-only and Claude’s shell commands are restricted to inspection. Ask for builds and tests that create files during implementation.

### Goals and work style

- Choose **Create goal notebook** under **Task goal** to work on one goal separately in the same folder. Check the draft referencing its parent and send it. Goal notebooks cannot have further goal notebooks.
- Open **My work style** on a project to check recurring preferences and evidence. **Apply my work style** lets the agent select relevant items for an instruction. Independent reviews and two-agent comparisons and agreements exclude this option.

### External requests

Open **Requests** on a connected project. Polling creates tasks for eligible requests. Desks schedules initial analysis when the configured chat agent is available. If the source status is blank, Desks sets it to “시작 전” (not started) and posts a receipt. Sending instructions can advance this to “진행 중” (in progress).

- Use **Share to source** to select a status, a reply or both. Review the content before publishing. If delivery is uncertain, choose **Verify publication**. If the status succeeded and the reply failed, choose **Retry reply only**.
- Completing a task can publish a completed status and comment. Select the local-only option to finish in Desks alone. Rejecting a request sets its status to blocked and publicly posts your reason.

### Reference folders

Add a name and path under **Reference folders** on the project. From the next run, agents across its notebooks can look up code, text and extractable PDF content as needed. Registration grants no additional write permission. Edit the name or path, or remove a folder from the list.

### Repositories

Under **Repositories**, add a worktree to open another branch in a separate folder, or connect an existing worktree or separate checkout. Choose a case-insensitive alias of one to three letters or digits.

- New worktrees start from a commit. Uncommitted changes stay in the default folder. Use the additional AI task action for setup such as package restoration.
- File links, `@file` references and change comparisons use the folder selected at task creation. An alias such as `[API]` appears before the task name. Removing a registration preserves the directory and existing notebooks with their aliases. The notebook stops if its folder disappears or its repository identity changes.

To bring changes back from a registered worktree, open **Merge into default folder**.

1. Check both branches and commit outstanding worktree changes. Choose **Merge in worktree** to bring in changes from the default folder first.
2. Resolve conflicts or delegate them to an agent. Check the staged files before creating the merge commit.
3. Select and run checks. When they pass, review the commit and files, then choose **Apply to default folder**. Ending the operation early preserves the merged commit in the worktree.

## Collaboration modes

Choose **Work mode** in the composer. Independent review uses one agent. The other modes in the table use both.

| Goal | Mode | Project edits as part of the task |
|---|---|---|
| Choose among proposals after reading their trade-offs | Compare directions | None |
| Reach agreement on one design text | Design agreement | None |
| Implement and verify work unit by unit | Implementation agreement | Yes. Requires the Windows runner and a Git working folder. |
| Get a fresh reading in a new session | Independent review | None |
| Choose between short answers before seeing their authors | Pick blind | None |
| Review fixed materials and compare conclusions issue by issue | Consensus review | None |

For **Consensus review**, select the target type and provide file paths (one per line, relative to the working folder), a notebook reply or attachments. Confirm the target, enter your question and start.

Use **Add flow** to assign one to five steps of chat/design, implementation or notebook review. For notebook review, choose a different agent from the preceding step. Starting with review requires an existing result. Answer decisions when prompted. Use **Resume flow** after an interruption or **Finish this step only** to skip later steps.

### Compare directions

Each agent writes a proposal independently and reviews the other proposal. The notebook owner summarizes trade-offs, the recommendation and remaining differences. Two proposals, two cross-reviews and one synthesis take five calls in total.

Open the stage buttons on the notebook card to read the underlying work. Answer a question for that stage, or change a shared assumption and restart both proposals in a new round. You can retry a failed stage alone. Put your chosen direction in the next instruction.

### Design agreement

Both agents write drafts and the notebook owner prepares version 1. The other seat can agree or submit a complete revision. Agreement is reached when the agent opposite the latest author accepts that version.

- The response limit defaults to four turns and can be set to two, four or six. Agreement on the first response takes four calls in total. Reaching the default limit takes seven. Retries and resumption after a user answer add calls.
- When asked to decide an issue, read both positions. Resolve the whole group to continue the round. At least two response opportunities remain after a decision. Changing a common premise carries previously submitted answers from that question group into the new round.
- The issue ledger records positions, evidence and your decisions. An ordinary question answered during a response also feeds into the revised text for the other seat to check.
- If the run ends without agreement, review the latest version and remaining issues before choosing the next instruction. An accepted design card can start implementation agreement directly.

### Implementation agreement

Start from **Work mode → Implementation agreement** to include extra instructions and attachments. The action on an adopted design starts immediately from that version.

Desks asks the owner to include affected documentation in the plan and update it alongside the code. The reviewer checks that the documentation matches the code in the submitted version.

1. Enable plan preview to inspect units and criteria before implementation. Authorize Claude review commands per request or in project AI settings for future builds. An explicit request setting takes priority.
2. The owner edits a working copy. Desks applies submitted changes to the original and archives the version for the opposite seat to review. Inspect the version history for changes and evidence. Send additional instructions in the composer.
3. Desks automatically incorporates edits you make to submitted files up to twice per unit. After that, confirm continuation with your edits. Changes that would remove your edits are held.
4. After two plan objections or three submission reviews with unresolved issues, the agents record disagreement and hold dependent units. Failures outside the task do not count toward the revision limit.
5. Check the completion card for assumptions, held changes, disagreements and manual checks. A recorded mandatory failure for the same version and inputs blocks approval. Confirm individual items or start a follow-up implementation agreement.

A separate Codex call summarizes a completed agreement. Task-specific summary settings override the global default. Use the card to request or regenerate a summary for earlier work.

## Decisions and follow-up instructions

Select an option or type your own answer to a decision request. Selecting an option preserves your draft and attachments. Before sending, choose chat/design to continue discussion or implementation to apply changes. Project decisions, edits and withdrawals reach each seat on its next turn.

If the connection drops or you refresh while sending, choose **Check delivery status**. Desks reuses the original request ID and body, even for attachments alone, to avoid duplicate runs. If you edited the instruction or attachments, check the notebook for the earlier request first.

| Action during an ordinary run | Effect |
|---|---|
| Append to queued instructions | Adds context to a request waiting to start. |
| Send to the current run | Steers the active Codex or Claude turn. Claude reads it after its current tool finishes. The UI shows delivery in progress until then. |
| Send on next turn | Queues work after the current run succeeds. Available alongside immediate steering when supported. |
| Stop and continue with this instruction | Stops the active run and schedules a replacement at the same seat. |
| Stop | Stops execution. Changes already made and notebook records remain. |

Progress and follow-ups appear chronologically. If a question or failure puts queued work on hold, rewrite or discard the queued text. A stopped run retains its earlier progress and detailed tool activity.

Ordinary Codex work follows your web-search settings. Implementation agreement, consensus review, classification and agreement summaries disable search. Claude can browse and delegate research in ordinary notebooks, direction comparisons and design agreements. Check detailed activity for search and delegation records.

## Attachments and results

Paste a screenshot, drop files on the composer or use the attachment button. Select an image thumbnail to inspect it before sending. Close it or press **Esc** to return to the draft. Originals are stored on the PC. Sending makes them available to the selected agent and a later reviewer may receive relevant attachments.

| Format | Per-file limit and handling |
|---|---|
| PNG, JPEG, WebP | 4 MiB |
| PDF | 4 MiB. Claude receives the original. Codex receives text extracted locally with `pdftotext`. Attach page images when scans or diagrams matter. |
| UTF-8 text, code, logs, CSV, JSON and similar formats | 256 KiB |

Each instruction allows up to eight files and 16 MiB total. Unsent attachments expire after seven days.

Open the changed-files view to compare ordinary implementation against the starting files, including your prior edits. Implementation and project reviews each save up to 1,000 paths and 100 patches. Size, format and privacy rules can omit content. Document links open current files.

Global settings let you choose where to open project Markdown files. The choice saves automatically and applies to every notebook.

- The built-in viewer opens in the notebook. Close it to return to your reading position.
- VS Code opens the original project file and jumps to the line when one is specified.
- Chrome opens a formatted Desks preview in a new tab.

The viewer and Chrome render headings, tables and code blocks, support heading links, and display project images relative to the document up to 2 MiB. Select an image to open the original or follow its own link. Centered logos and explicit image sizes are preserved. A link to a specific line highlights that line in the source view.

Desks can display images generated by Codex directly in a reply. It inserts them where indicated and appends remaining images at the end. A matching project image or notebook attachment appears once. Project images and notebook attachments up to 2 MiB appear inline. Larger images and comparison pages open as links. WAV files play in the notebook. On Windows, a playback failure can reveal the file in Explorer.

## Export a notebook

Use the reply menu to share one answer. Use the export icon at the top of the notebook for the complete sequence of instructions, questions, answers and results.

| Goal | Action |
|---|---|
| Paste into chat or another document | Copy as Markdown. Tables and code blocks retain their markup. Images appear by file name. |
| Share a document with images | Save to a folder. If there are images, send or move the Markdown file and its matching `.assets` folder together. |

The changed-file list is included by default. Select progress or detailed activity to include them. Exporting one reply includes its user instruction unless you turn that option off. Project images are copied as they exist at export time. Linked project documents stay in place. Readers on another PC need the same relative folder structure. Saving to a different Windows drive may leave a document link unavailable.

## Reference another notebook

1. To use a server API agreement in a client task, type `#Server` in the client notebook. Select the server notebook in the same project, or use the arrow keys and **Tab**.
2. Add an instruction such as “Review our login response handling against this agreement.” The agent reads the adopted design as of send time, falling back to the latest completed result, then the task goal.
3. Select the notebook name in the sent instruction to open the source and use the return action to come back. Later updates in the source notebook do not change the material for this instruction or its handoff review.

For one reply, choose **Copy reference to this reply** from its menu. Paste it into another notebook in the same project and send it with your instruction.

## Finding your work

| View | What it shows |
|---|---|
| Office | Tasks needing your turn, including decisions, failures and interrupted runs awaiting confirmation. Select a row to open its notebook. |
| Project desk | Tasks, goals, decisions, work style, reference folders, repositories and requests. |
| Task desk | Two seats, notebook, stage history and composer. Check the assigned agent and model at the seat or in the composer. |

Expand projects in the sidebar to find tasks by status. Search both task names and notebook contents in the task list. Select a matching entry to jump to it. Refresh the list to update its order.

### Put a task away

Once queued or running work finishes, move the notebook to the drawer. It retains unanswered questions, the owner and attachments. Drafts remain local to the window. Find the notebook in the drawer or held-task filter. Restore it to bring back the composer, then send an instruction to start work.

## Notifications and mini bar

The office shows stages awaiting an answer or retry, including a single failed seat in direction comparison or design agreement. A fresh attempt can notify you again. Opening Desks does not replay past notifications.

| Interface | How it works |
|---|---|
| Windows app | Notifications and sounds are on by default. Select a tray notification to open its notebook. Change notifications under AI connections. |
| Windows mini bar | Enable it from the tray menu. It reports notebooks that changed. Hiding it restores tray notifications. |
| Browser | Enable notifications under AI connections and allow site notifications. The active page shows an in-app message. A background tab can issue a browser notification. |

Expand the mini bar to see unfinished tasks across projects, with tasks needing attention first, followed by running, queued and waiting tasks. Drawer tasks are excluded. Open a task to clear its red dot.

Tracking and sounds continue when the mini bar is hidden. New replies, questions and failures/stops/retries have different sounds. A notebook you are reading stays quiet. Use the tray menu to disable notification sounds independently. The separate run-start sound is off by default.

Drag the notebook icon or task-name row to move the bar. Position, visibility and always-on-top persist. Unread dots reset on exit.

## AI connections and usage

Check whether each CLI is connected under **AI connections**. Sign in through the CLI and recheck the connection after installing or changing it. The CLI account determines the quota.

- **AI settings** lets you configure seat defaults and separate models and reasoning levels for chat, design, review, implementation and classification. Codex handles agreement summaries. Merge recommendations use project settings. New notebooks copy the project’s seat and call settings at creation. Edit existing notebooks in their own **AI settings**.
- **Fast** is available in seat defaults for supported models and can increase usage or cost.
- Weekly bars show the percentage remaining and reset time, refreshed every five minutes while visible. Claude’s reading covers all models. Each seat shows the latest context reading for its session and model and indicates compaction.
- Expand token usage under detailed activity for classification, task, agreement stages, retries and summaries. Input includes cache reads. Cache writes and reasoning output appear when reported. Codex figures come from the parent thread. Claude aggregates per-model usage including subagents. Missing per-call figures stay unknown. Older notebooks show usage from the start of recording.
- Select the **$** beside a turn’s token count for its estimated API cost in USD, broken down by call. Only calls with known usage and prices count towards the total. Opening the estimate reads stored records and incurs no API charge.

### Skills and plugins

Type `$`, filter by name and choose a skill with the arrow keys and **Tab**. **Esc** closes the list. A scroll icon marks a mention. Check the run’s skill list for observed use.

Open skills and plugins under AI connection settings. Check the user environment or a project. Register required items and filter by installation status. Install or remove items through the CLI, then recheck. Removing a registration clears its check history.

- Codex can select skills from active plugins. Desks disables hooks, apps and browser and computer control.
- Claude can select installed skills. In ordinary chat/design, reviews, implementation, direction comparisons and design agreement, configured hooks and skill commands may run automatically and write files inside or outside the project. Implementation agreement disables hooks and skill commands and uses dedicated tools. Classification, consensus review and external request analysis also disable skill invocation.

#### Skills used in a run

Open the run’s skill list for records by agent.

| Entry | Interpretation |
|---|---|
| Direct invocation | A successful skill invocation was observed. Available for Claude. |
| Manual read | The agent read the skill’s `SKILL.md`. |
| No confirmed skills | No observable use in the available records. Runs from before recording began also show this state. |

Counts reflect observations. Older runs without recording also show no confirmed skills.

#### Subagent calls

The skill list includes the calling agent and delegation description or path. Claude counts attempts, including failures. Depending on the transport, Codex counts either attempts or successful starts. Messages to an existing agent do not count. Detailed activity marks a result as unconfirmed if none arrives before the turn ends.

### Desk layout

Hide characters at the task seats to collapse the characters and scenery. Seat names, model and task status, and notebook actions remain available. Show characters to restore the layout. The choice persists across projects and restarts.

Open **Desk layout** to drag seats or move them with the arrow keys. Adjust each character to 90–110% size and save for all desks on this device. Restore and save the default layout to reset. The motion comparison in the same dialog plays both animation versions.

## Storage and recovery

| Data | Default location |
|---|---|
| Notebooks, runs, project decisions, attachments and ordinary implementation snapshots | `%LOCALAPPDATA%\Desks\desks.sqlite` on Windows |
| Submitted file contents, verification inputs and working copies for implementation agreement | `desks.sqlite.builds` beside the database |
| Windows app preferences | `minibar.json` and the `WebView2` profile beside the database |
| Original project files and CLI sign-in/session data | Your chosen working folder and the respective CLI’s user data directory |

1. Wait for work to finish, then quit from the tray if the app owns the server, or press **Ctrl+C** in the owning console.
2. Once the server stops, copy `desks.sqlite` and the **entire** `desks.sqlite.builds` directory if present into the same backup. Back up edited project files separately.
3. To restore, stop the server and put the matching database and archive back in their original locations. Reopen an earlier implementation submission and check that its file contents and diff open.

If ordinary implementation is interrupted by an abnormal exit, Desks asks you to confirm termination. Check the CLI process and project files before confirming. Direction comparisons and design agreements can retry the interrupted stage. Implementation agreement recovery compares saved work with the originals.

## Frequently asked questions

**Why did moving a notebook leave the agent idle?** Placing the notebook selects the next recipient. Send an instruction to start work, or use a review or implementation handoff when there is a previous result.

**Why are two tasks waiting for each other?** Implementation in identical or nested folders is serialized. Disjoint worktrees can implement concurrently. Ordinary implementation and project review coordinate when folders overlap. Compatible project reviews can share the folder. Chat/design and notebook review can continue at other desks during implementation.

**What does the next seat know?** A returning agent on the same desk receives new requests, replies and file paths since its last turn. If its session cannot resume, Desks reconstructs context from notebook history. A reviewer can open each saved change and compare it with the current file.
