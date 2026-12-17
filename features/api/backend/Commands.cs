namespace Desks;

internal sealed partial class Server
{
    private readonly Dictionary<Guid, string> repositoryChanges = new();

    private async Task<object> RepositoryAction(string action, JObject data)
    {
        var key = Guid.NewGuid();
        lock (repositoryChanges) repositoryChanges.Add(key, data.Str("projectId"));
        try
        {
            return action switch
            {
                "mergeAction" => await pool.Merges.Action(data),
                "createWorktree" => await Repositories.Create(store, data, stopping.Token),
                _ => await Repositories.Connect(store, data, stopping.Token)
            };
        }
        finally { lock (repositoryChanges) repositoryChanges.Remove(key); }
    }

    private JObject DeleteProject(JObject data)
    {
        string project = data.Str("projectId");
        if (pool.Active().Any(job => job.Project == project))
            throw new DeskError("실행을 중단하거나 종료를 확인한 뒤 프로젝트를 제거해 주세요.");
        lock (repositoryChanges)
        {
            if (repositoryChanges.ContainsValue(project)) throw new DeskError("저장소 작업이 끝난 뒤 프로젝트를 제거해 주세요.");
            var removed = requests.Remove(project, () => store.DeleteProject(data));
            pool.Forget(project);
            lock (extensions) checkErrors.Remove(project);
            return removed;
        }
    }

    private JObject StartDesign(JObject data, bool blind)
    {
        var run = store.StartDesign(blind ? data.With(new { mode = "blind" }) : data, providers);
        return run.Text("purpose") == "blindChoice" ? store.BlindChoices(run.Str("deskId"), run.Str("id"))[0] : run;
    }

    private async Task Command(HttpContext context, string action)
    {
        var req = context.Request;
        if (action == "upload")
        {
            var bytes = await BodyBytes(req, 4 * 1024 * 1024, "파일은 4 MiB까지 첨부할 수 있어요.");
            string name = req.Query["name"].ToString();
            var file = store.Upload(req.Query["deskId"].ToString(), name, FileTypes.Mime(name, bytes), bytes);
            await Reply(context, new { result = file });
            return;
        }
        var data = await BodyDocument(req, action is "mergeAction" or "editWorkPattern");
        if (await requests.Command(action, data) is { } requestResult)
        {
            await Reply(context, new { result = requestResult });
            return;
        }
        if (action == "deleteTask" && pool.Active().Any(job => job.Desk == data.Text("deskId")))
            throw new DeskError(WorkerPool.StillStopping);
        if (action == "createTask" && data.Flag("followup") && !providers.Child(data.Child("followup").Str("provider")).Flag("available"))
            throw new DeskError("선택한 AI의 CLI를 연결한 후 다시 시도해 주세요.");

        object? result;
        switch (action)
        {
            case "submit":
                var (run, created) = store.Submit(data, providers.Child(data.Str("provider")).Flag("available"));
                if (!created)
                {
                    await Reply(context, new { result = run });
                    return;
                }
                result = run;
                break;
            case "checkExtensions": await CheckExtensions(context, data); return;
            case "removeExtension": store.RemoveExtension(data); result = null; events.Extensions(); break;
            case "addExtension": result = store.AddExtension(data); events.Extensions(); break;
            case "exportNotebook":
                var folder = await services.Picker(Language, store.ExportFolder, true);
                if (string.IsNullOrEmpty(folder)) { await Reply(context, new { result = new { cancelled = true } }); return; }
                var written = await NotebookMarkdown.Export(store, data, origin!, folder, stopping.Token);
                store.RememberExportFolder(Path.GetDirectoryName(written.Str("path"))!);
                await Reply(context, new { result = written });
                return;
            case "openFileFolder" or "runProjectFile" or "openMarkdown" or "revealAudio":
                await Reply(context, new { result = await FileAction(context, action, data) });
                return;
            case "buildRecheck":
                StartRecheck(data);
                await Reply(context, new { result = new { accepted = true } }, 202);
                return;
            case "removeUpload": store.RemoveUpload(data); result = null; break;
            case "discard": store.Discard(data); result = null; break;
            case "cancel": await pool.Cancel(data); result = true; break;
            case "finishTaskFlowStep":
                var flow = store.StopTaskFlow(data.Str("runId"), true);
                if (!Truth(flow)) throw new DeskError("흐름 단계가 바뀌었어요. 현재 실행을 확인해 주세요.");
                result = flow;
                break;
            default: result = action switch
            {
                "notebook-search" => store.SearchNotebook(data),
                "createProject" => store.CreateProject(data),
                "deleteProject" => DeleteProject(data),
                "createTask" => store.CreateTask(data),
                "deleteTask" => store.DeleteTask(data),
                "createGoalNotebook" => store.CreateGoalNotebook(data),
                "createConversation" => store.CreateConversation(data),
                "updateDesk" => store.UpdateDesk(data),
                "setTaskGoalDone" => store.SetTaskGoalDone(data),
                "answer" => store.Answer(data),
                "supplement" => await pool.Supplement(data),
                "complete" => store.Complete(data),
                "defer" => store.Defer(data),
                "decide" => store.Decide(data),
                "move" => store.Move(data),
                "resolve" => pool.Resolve(data),
                "language" => store.SetLanguage(data),
                "setNewConversationProvider" => store.SetNewConversationProvider(data),
                "setSeatCharactersHidden" => store.SetSeatCharactersHidden(data),
                "setFileOpenerRule" => store.SetFileOpenerRule(data),
                "setMarkdownOpener" => store.SetMarkdownOpener(data),
                "setProjectClaudeCommands" => store.SetProjectClaudeCommands(data),
                "createTaskFlow" => store.CreateTaskFlow(data),
                "deleteTaskFlow" => store.DeleteTaskFlow(data),
                "startTaskFlow" => store.StartTaskFlow(data, providers),
                "resumeTaskFlow" => store.ResumeTaskFlow(data),
                "setSeat" => store.SetSeat(data, providers),
                "setModelSetting" => store.SetModelSetting(data, providers),
                "setAiSettings" => store.SetAiSettings(data, providers),
                "requestWorkPattern" or "remeasureWorkPattern" or "stopWorkPattern" or "editWorkPattern" => pool.PatternAction(action, data),
                "mergeCommand" => pool.Merges.Command(data),
                "mergeAction" or "createWorktree" or "connectRepository" => await RepositoryAction(action, data),
                "removeRepository" => store.RemoveRepository(data),
                "updateRepository" => store.UpdateRepository(data),
                "startBuild" => store.StartBuild(data, providers),
                "buildAction" => store.BuildAction(data, false, providers),
                "setSummaryModel" => store.ConfigureSummary(data, providers.Child("codex")),
                "generateBuildSummary" => store.GenerateBuildSummary(data),
                "startDesign" or "startBlindChoice" => StartDesign(data, action == "startBlindChoice"),
                "chooseBlindChoice" => store.ChooseBlindChoice(data),
                "retryBlindChoice" => store.RetryBlindChoice(data),
                "startConsensusReview" => await store.StartConsensusReview(data, providers),
                "resumeDesign" => pool.ResumeDesign(data),
                "folder" => await services.Picker(Language, null, false),
                "reprobe" => await RefreshProviders(),
                _ => throw new DeskError("없는 작업이에요.", status: 404)
            }; break;
        }
        if (action != "notebook-search" && !(action is "updateDesk" or "deleteTask" && Equal(data["preview"], true)))
        {
            if (action is "submit" or "startBuild" or "startDesign" or "startConsensusReview" or "startBlindChoice" or "startTaskFlow"
                && data.Text("deskId") is string task) requests.Began(task);
            pool.Pump();
            events.Changed();
        }
        await Reply(context, new { result });
    }
}
