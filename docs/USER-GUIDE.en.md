# Desks user guide

[한국어](USER-GUIDE.md) · English

A project is a folder on your PC. A task notebook holds the instructions, questions and results for one job in that project. Work with one agent or bring Codex and Claude into the same notebook.

| What do you want to do? | Start here |
|---|---|
| Start Desks and send an instruction | [Launch and quit](#launch-and-quit) · [Notebook workflow](#notebook-workflow) |
| Compare approaches, agree on a design or implement it | [Collaboration modes](#collaboration-modes) |
| Answer a question or change course during a run | [Decisions and follow-up instructions](#decisions-and-follow-up-instructions) |
| Send a file or inspect a change | [Attachments and results](#attachments-and-results) |
| Share a reply or use it in another task | [Export a notebook](#export-a-notebook) · [Reference another notebook](#reference-another-notebook) |
| Find unfinished work or change notifications | [Finding your work](#finding-your-work) · [Notifications and mini bar](#notifications-and-mini-bar) |
| Configure a seat or understand its usage | [AI connections and usage](#ai-connections-and-usage) · [Skills and plugins](#skills-and-plugins) · [Desk layout](#desk-layout) |
| Back up or recover interrupted work | [Storage and recovery](#storage-and-recovery) · [Frequently asked questions](#frequently-asked-questions) |

## Launch and quit

On first launch, Desks uses Korean if the Windows display language is Korean and English otherwise. Change the display language in global Desks settings. All windows use the saved choice. An agent follows the language of the conversation or the language you request for a reply or document.

See the [quick start](../README.en.md#quick-start) for prerequisites and CLI sign-in. Run commands in the Desks repository folder.

| Interface | Start | Quit |
|---|---|---|
| Windows app | Double-click `Desks.cmd` or run `npm start`. Desks builds the app on first launch and when the desktop sources change. | Right-click the Desks tray icon and quit. Confirming also stops an app-owned server and its running AI tasks. |
| Browser | Run `npm run serve` and open the address printed in the console, normally `http://127.0.0.1:43817`. | Press **Ctrl+C** in that console. Closing a browser tab leaves the server running. |

Closing or minimizing the Windows window sends it to the tray while work continues. Double-click the tray icon or start Desks again to return. If the browser server was already running, the app shares it and quitting the app leaves the console server running.

To apply an update, right-click inside the app or on its tray icon and choose the restart action. After confirmation, Desks interrupts active AI work, closes the server and window with the notebooks saved, and rebuilds the Windows app if necessary. If the server belongs to a separate console, the menu gives restart instructions.

## Notebook workflow

1. In the office, select **Create project** and browse to a folder or enter its full path.
2. Select **New task**, give it a name and choose **Create task**. Use **Place notebook** at either seat to select the recipient.
3. Type a request and press **Enter** or **Send**. Try “Read the README and startup scripts in this folder. How do I run this project for the first time?” Use **Shift+Enter** for a new line and **Tab** to insert four spaces in ordinary text. In a list, **Shift+Enter** adds the next item. After item 3, for instance, this starts item 4. **Tab** makes it a nested item 1 and **Shift+Tab** moves it out a level. Press **Shift+Enter** on an empty item to leave the list.
4. Check the recipient and model in the composer. An ordinary request is classified as chat/design, notebook review, project review or implementation. A request to compare two options and design the preferred one can be answered in one chat/design turn. Implementation can edit the selected project directly.
5. To hand over a result, drop the notebook on the other seat’s review or implementation action. You can also select the notebook and then the action button. Either action starts immediately using the previous result.
6. When satisfied, choose **Mark complete**. Choose **Reopen task** to continue later.

A notebook review starts from a recorded result and its saved changes, then examines current callers and documentation. A project review reads the selected folder’s code, documentation, tests and current Git changes. This also works for changes made outside Desks.

For a fresh opinion, choose **Independent review**. At the other seat, Desks identifies the proposal or change to review and passes it to a new session. To have the current seat review a project document independently, select the mode in the composer and supply the path or requirements. The result appears in the same notebook.

### Reference folders

On a project desk, open the reference folders tab beside project decisions. Add a name such as “Specifications” or “Client code” and browse to the folder or enter its full path. Save to make it available to all notebooks in the project. Edit its name or path later, or remove it from the list.

The agent receives the registered names and paths. It can look up code, text and extractable PDF text on demand. For example, ask it to check whether the client uses a field in the server response. Implementation still takes place in the notebook’s working folder. Registering reference material grants no extra write permission. Changes to the list apply to the next run.

### Repositories

Use the **Repositories** tab to keep separate lines of work in one project. The first row is the project’s default folder.

- Add a worktree by providing its name, alias, location and either an existing branch or a new branch and starting commit. Desks runs `git worktree add` and registers the result. It warns if the default folder has uncommitted changes, which stay in that folder.
- Connect an existing worktree or a separate Git checkout by selecting its type and folder.
- Aliases take one to three letters or digits and are case-insensitive within the project. A removed repository’s alias stays reserved while a notebook still refers to it.

A new worktree starts with committed files. For submodules, ignored local settings or package restoration, choose the action to give the AI more work from the creation result or the repository list. Pick an agent and write an instruction. Desks creates a notebook in that folder and the agent reports back there.

Choose the working folder when creating a task. Tasks outside the default folder show its alias, for example `[API] Update response handling`. Handoffs and restoring from the drawer retain that folder. File links, `@file` mentions and change comparisons resolve against it. Disjoint folders can run implementation concurrently. Identical or nested folders wait for their turn.

Removing a repository from the list hides it from new tasks. Its directory and existing notebooks remain. Manage commits, merges and worktree removal separately. If the folder disappears or its repository identity changes, that notebook stops and reports the problem.

## Collaboration modes

Assign the notebook to a seat, open the collaboration menu, choose a mode, check the instruction and start. Compare directions, Design agreement and Implementation agreement use both CLIs. Independent review uses the current agent.

| Goal | Mode | Project edits as part of the task |
|---|---|---|
| Choose among proposals after reading their trade-offs | Compare directions | None |
| Reach agreement on one design text | Design agreement | None |
| Implement and verify work unit by unit | Implementation agreement | Yes. Requires the Windows runner and a Git working folder. |
| Get a fresh reading of a document or project | Independent review | None |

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

The notebook owner implements and the other agent reviews. Start from an adopted design card to use that exact version. To include an extra request or attachment, or to preview the plan, start from the composer.

1. **Agree on the plan.** The agents define units and acceptance criteria. Enable plan preview before starting to pause after agreement, then start implementation when ready. If Claude needs a mandatory review command, inspect it and decide whether to allow it for this run. Project AI settings can pre-authorize Claude review commands on future builds. An explicit choice on the request takes priority. Ongoing builds retain their settings.
2. **Implement and review.** The author edits a working copy. Desks applies the changes to the original and archives the submission. The reviewer examines that version and approves it or requests revisions. Open version and verification history or a unit’s approval to see the diff and evidence. Use the composer to add instructions during work.
3. **Record manual checks.** Checks requiring a real device or a user observation go on the final follow-up list. For checks already performed, Desks uses the newest observation for the same version and validation input. A recorded failure on a mandatory criterion prevents approval.
4. **Preserve external edits.** Changes to unrelated files generally leave review running. For a submitted file, Desks automatically incorporates your external edits up to twice per unit. Further changes prompt you to continue with the external edit included. A proposed merge that would remove your edited lines is held for follow-up and your file is preserved.
5. **Handle disagreement.** After two objections to a plan or three reviews of a submission with findings still open, Desks proceeds on the notebook owner’s side and records the disagreement and reasons for follow-up. A later unit depending on a held unit is also held. Failures caused by somebody else’s change are recorded as outside the task and do not count towards the revision limit. Older builds that stopped on disagreement retain their reconsider, resume and user-acceptance actions.
6. **Resolve follow-ups.** The agents make reversible choices during the run and record assumptions. The completion card gathers assumptions, held changes, unresolved issues and manual checks. Confirm an item as it stands or select it for a new implementation agreement with your instructions. The card also counts external file changes absorbed during the run.

The agreement summary describes proposals, revisions and final checks. New completed builds get one automatic summary. Request one from the card for older, interrupted or unresolved work. Summaries persist. Open a unit’s submission, approval or verification history for the underlying record.

Summarizing uses a separate Codex call, by default `gpt-6.1-terra` with `high` reasoning effort. Change the summary model and effort in global Desks settings under AI connections. Settings apply to newly scheduled summaries. Choose the card’s regeneration action to summarize an older run with the current settings.

## Decisions and follow-up instructions

When an ordinary run asks for a decision, select an option in the notebook. Only the option is sent. Draft text and attachments stay in the composer. To answer in your own words, type a reply and send it. The same seat resumes. Unanswered questions persist when you close the app.

Save a rule that applies across tasks as a project decision from a reply or result. Edits and withdrawals reach each seat on its next turn. Historical runs keep the version they used. Before answering a question, you can choose what the agent should do next. For example, continue discussing a policy in chat/design, then choose implementation when you want it applied to the project.

| Action during an ordinary run | Effect |
|---|---|
| Append to queued instructions | Adds context to a request waiting to start. |
| Send to the current run | Steers the active Codex or Claude turn. Claude reads it after its current tool finishes. The UI shows delivery in progress until then. |
| Send on next turn | Queues work after the current run succeeds. Available alongside immediate steering when supported. |
| Stop and continue with this instruction | Stops the active run and schedules a replacement at the same seat. |
| Stop | Stops execution. Changes already made and notebook records remain. |

Progress and follow-ups appear chronologically. If a question or failure puts queued work on hold, rewrite or discard the queued text. A stopped run retains its earlier progress and detailed tool activity.

Ordinary Codex work follows your Codex web-search settings. Search queries, page opens and in-page finds appear in detailed activity. Automatic classification, agreement summaries and implementation agreement disable web search. Claude can search and read pages in ordinary notebooks, direction comparisons and design agreement. It can delegate research to subagents. Queries, URLs and subagent tools appear in activity. Delegation can increase token use. Chat/design and review subagents lack edit tools but can use the shell for investigation and tests.

## Attachments and results

Paste a screenshot, drop files on the composer or use the attachment button. Select an image thumbnail to inspect it before sending. Close it or press **Esc** to return to the draft. Originals are stored on the PC. Sending makes them available to the selected agent and a later reviewer may receive relevant attachments.

| Format | Per-file limit and handling |
|---|---|
| PNG, JPEG, WebP | 4 MiB |
| PDF | 4 MiB. Claude receives the original. Codex receives text extracted locally with `pdftotext`. Attach page images when scans or diagrams matter. |
| UTF-8 text, code, logs, CSV, JSON and similar formats | 256 KiB |

Each instruction allows up to eight files and 16 MiB total. Unsent attachments expire after seven days.

Open the changed-files view for the lines changed during ordinary implementation. The starting snapshot includes edits you made beforehand. Implementation results and project reviews store up to 1,000 changed paths each. Desks distinguishes paths beyond the cap, pre-existing changes it could not compare, and listed files whose contents were omitted because of size, format or privacy rules. A project document link opens the current file.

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

To cite one specific reply, open its reply menu and copy the reference to that entry. Paste it into another notebook in the same project and send it with your instruction.

## Finding your work

| View | What it shows |
|---|---|
| Office | Tasks needing your turn, including decisions, failures and interrupted runs awaiting confirmation. Select a row to open its notebook. |
| Project desk | Task list, project conversation, goals and decisions. A project conversation result can become a new task. |
| Task desk | Two seats, notebook, stage history and composer. Check the assigned agent and model at the seat or in the composer. |

Select a project in the sidebar to expand or collapse its tasks. Multiple projects can stay open. Collapsing one keeps the current notebook open, and refresh preserves the expanded state. Each list shows the three most recent tasks per status plus the current notebook. Open the full list to filter by status or search names, 20 per page. Use the project breadcrumb or Back to return to your position. Status badges update while you read. Refresh the list to update its order.

### Put a task away

When the current reply ends, use the drawer button immediately left of **Add task**. Unfinished designs and unanswered questions are fine. A queued or actively writing seat disables the button. The drawer preserves the conversation, attachments and owner. A draft remains local to the current window and unsent attachments still have their seven-day lifetime.

Find the task in the project drawer or the held-task filter. The drawer shows read-only history and attachments. Restore the notebook to the desk to bring back the composer and answer outstanding questions. Reading or restoring a notebook does not start an agent run.

## Notifications and mini bar

The office shows stages awaiting an answer or retry, including a single failed seat in direction comparison or design agreement. A fresh attempt can notify you again. Opening Desks does not replay past notifications.

| Interface | How it works |
|---|---|
| Windows app | Notifications and sounds are on by default. Select a tray notification to open its notebook. Change notifications under AI connections. |
| Windows mini bar | Enable it from the tray menu. It reports notebooks that changed. Hiding it restores tray notifications. |
| Browser | Enable notifications under AI connections and allow site notifications. The active page shows an in-app message. A background tab can issue a browser notification. |

Expand the mini bar using its arrow. Unfinished tasks needing attention come first across all projects, followed by running tasks, queued tasks, tasks waiting for another instruction and tasks awaiting their first instruction. A collapsed `+2` means two more tasks. Drawer tasks do not count. After restoration they report future updates. Scroll when more than three tasks are listed. Open a task to clear its red dot. A project chat’s dot clears when you view its chat tab.

Tracking and sounds continue when the mini bar is hidden. New replies, questions and failures/stops/retries have different sounds. A notebook you are reading stays quiet. Use the tray menu to disable notification sounds independently. The separate run-start sound is off by default.

Drag the notebook icon or task-name row to move the bar. Position, visibility and always-on-top persist. Unread dots reset on exit.

## AI connections and usage

Check whether each CLI is connected under **AI connections**. Sign in through the CLI and recheck the connection after installing or changing it. The CLI account determines the quota.

- Select the model, effort and response speed at the seat or in the composer. Fast mode requires a supported model and applies from the next instruction. Usage or cost can change according to account policy. Comparisons and design agreements capture each seat’s settings at the start.
- Weekly bars show the percentage **remaining** and the reset time. They refresh every five minutes while the view is open. Claude’s figure covers all models. Missing readings are shown as unavailable.
- Each seat shows its most recent context percentage for the current session and model. Both values stay visible after a handoff. With no reading, only the seat name appears. The seat indicates when the agent is compacting conversation history. Project chat shows the current agent’s reading.
- Expand token usage under detailed activity for classification, task, agreement stages, retries and summaries. Input includes cache reads. Cache writes and reasoning output appear when reported. Codex figures come from the parent thread. Claude aggregates per-model usage including subagents. Missing per-call figures stay unknown. Older notebooks show usage from the start of recording.
- Select the **$** beside a turn’s token count for its estimated API cost in USD, broken down by call. Only calls with known usage and prices count towards the total. Opening the estimate reads stored records and incurs no API charge.

### Skills and plugins

Type `$` in the composer to see skills available to the assigned agent in the current project. Continue typing to filter names. Click a suggestion or use the arrow keys and **Tab**. **Esc** dismisses suggestions. Send the completed instruction normally.

A scroll icon marks a skill mention in an instruction or in the same turn’s progress and reply. To verify an invocation or a manual read, inspect the run’s skill list.

In AI connection settings, open skills and plugins, choose the user environment or a project and check its installed items. Subsequent visits show the saved list and counts for both agents. Expand a long list or recheck after installing or removing items. If a lookup fails, Desks displays the reason and, when available, the previous names and check time. Codex plugin lookup lists locally installed items. The server waits up to a minute per CLI. You can close the window and return for progress or results.

Register required items and filter to those needing installation. Install and uninstall using the appropriate CLI, then recheck. Removing an item from the required list removes its registration and check history. Ordinary Codex notebooks may choose skills from active plugins automatically. Access to plugin apps or browser controls depends on the Desks execution settings.

Claude can invoke installed skills whether or not they are on the required list. It is instructed to select a matching skill before answering, including when no skill is named. Classification, agreement reviews in isolation and external request analysis disable skill calls. In ordinary chat/design, comparisons, design agreement, ordinary reviews and implementation, configured hooks and shell commands inside skills may run automatically. They can write files inside or outside the project without approval review. Chat/design and reviews omit edit tools and instruct the shell to avoid writes. Ordinary implementation also offers editing tools. Implementation agreement disables hooks and skill shell commands and uses stage-specific Desks tools. Inspect input and cache usage for skill instructions in the turn’s activity.

#### Skills used in a run

Open the skill list next to detailed activity and CLI output. Click again or close to dismiss. A single-agent run shows one seat. Collaborations group records by provider and update during execution.

| Entry | Interpretation |
|---|---|
| Direct invocation | A successful skill invocation was observed. Available for Claude. |
| Manual read | The agent read the skill’s `SKILL.md`. |
| No confirmed skills | No observable use in the available records. Runs from before recording began also show this state. |

Counts are repeated observations. They do not measure how much a skill influenced the answer. A load failure is reported. Restart Desks after updating if the list will not load.

#### Subagent calls

When present, the run card includes a subagent count next to the skill list. Open it for the calling agent, delegation description or agent path. Repeated display names are counted per provider.

Claude counts observed attempts, including failures. Depending on the transport, Codex counts observed attempts or successful starts only. The list explains both conventions, without labeling each run. Detailed activity shows observed start, receipt, failure or interruption for attempts. If the turn ends without a result, it records that the result is unconfirmed. Codex’s fallback can omit some calls. Messages to an existing subagent do not count as new calls. For older Claude runs, look for subagent starts in activity. Tools used by a Claude subagent appear there. Individual skills used inside the subagent do not enter the top-level count.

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
