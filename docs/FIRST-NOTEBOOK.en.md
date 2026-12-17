# Your first notebook

[한국어](FIRST-NOTEBOOK.md) · English

![Completed notebook with the final instructions on the left and the draft, review and final reply in the history on the right.](first-notebook/00-completed-notebook.png)

Choose a folder with a README or startup script. Codex will draft the startup guide and Claude will review it. With one CLI you can try the draft and follow the rest in the screenshots. [Installation and quick start](../README.en.md#quick-start)

The screenshots use the Korean interface. Node.js and npm are requirements of the sample project, **Reading Notes**.

## 1. Open a notebook on your project desk

In the office, choose **Create project**, browse to your project folder, then choose **Create**. If you already registered the project, open its desk. [Office on first launch](first-notebook/01-welcome.png) · [Selecting a project folder](first-notebook/02-create-project.png)

Choose **New task**. Name it `Project startup guide`, check its working folder and choose **Create task**. [Location of the New task button](first-notebook/03-new-task.png)

![The task dialog with the name and working folder filled in.](first-notebook/04-create-notebook.png)

## 2. Ask Codex for the draft

Choose **Place notebook** at the Codex seat. This selects who will receive the next instruction.

![The unassigned notebook between the Codex and Claude seats.](first-notebook/05-choose-codex.png)

Paste the following into the composer and choose **Send**. [First request in the composer](first-notebook/06-first-request.png)

> Read the README and startup scripts. Write down what I need, how to start the project, and what I should see when it is running.

Check the prerequisites and launch command in the draft.

![Codex lists Node.js and npm as prerequisites and suggests running npm start.](first-notebook/07-codex-draft.png)

## 3. Hand the notebook to Claude

Select the notebook at the Codex seat. Choose **Assign Review** at Claude’s seat. Claude starts immediately with your original request and the draft.

![The review action at Claude’s seat after selecting the notebook.](first-notebook/08-handoff.png)

Claude points out that the draft never told the reader **which folder to run the command in**. In your project, choose one suggestion to include in the final answer. If the review finds nothing to change, ask for the verified instructions.

![Claude suggests opening a terminal in the Reading Notes folder that contains package.json.](first-notebook/09-claude-review.png)

## 4. Get the final instructions

Claude now holds the notebook. Send the following request, adding any specific suggestion you want incorporated. [Requesting the final guide](first-notebook/10-final-request.png)

> Use the review to write the final startup guide in this notebook. Make it easy for someone who has never opened the project to follow.

![The final guide now names the working directory and identifies the title and Add book button to look for.](first-notebook/11-final-answer.png)

Read the final reply on its own. Can you tell what to install, where to open the terminal, what to run and how to recognize success? The guide in the notebook is the result of this exercise.

## 5. Complete the task

Choose **Mark complete**, the check mark to the right of the task name.

![The completion button at the top right of the task desk.](first-notebook/12-complete-button.png)

The task now shows as complete. You can return to the notebook to read the draft, review and final answer. Choose **Reopen task** if you want to continue.

## What to try next

[Compare directions](USER-GUIDE.en.md#compare-directions) · [Design agreement](USER-GUIDE.en.md#design-agreement) · [Implementation agreement](USER-GUIDE.en.md#implementation-agreement)
