namespace Desks;

internal sealed partial class WorkerPool
{
    private string Local(string text, object? args = null) => Messages.Format(store.Language, text, args);
    private string Failure(Exception e, string? answer = null)
    {
        string text = (e as DeskError)?.Details.Text("responseText") ?? answer ?? "";
        return (Local(e.Message) + (text == "" ? "" : "\n\n" + Local("받은 응답:") + "\n" + text)).Clip(4_000_000);
    }

    private async Task Review(Turn turn, Job job, JObject step, ExecuteTurn send)
    {
        JObject? response = null;
        try
        {
            if (!providers().Child(job.Provider).Flag("available")) throw new DeskError("AI의 CLI 연결을 확인해 주세요.");
            turn.Cancellation.ThrowIfCancellationRequested();
            response = await send(turn with { OnUsage = Usage(job.Id, "review." + step.Str("stage"), job.Key, turn.Run.Text("modelKind"), job) });
            if (schedule.Stopped && job.Stopping) return;
            if (response.Text("status") == "failed")
                throw new DeskError(response.Text("error") ?? response.Text("text") ?? "합의 리뷰 응답을 받지 못했어요.");
            if (response.Flag("status") && response.Text("status") != "completed" && !(response.Text("status") == "decision" && response.Flag("question")))
                throw new DeskError("합의 리뷰 응답 상태를 확인해 주세요.");
            store.FinishDesign(step, response);
        }
        catch (Exception e)
        {
            if (schedule.Stopped && job.Stopping) return;
            store.FinishDesign(step, Obj(new { status = "failed", text = Failure(e, response.Text("text")) }));
        }
    }

    private async Task Build(Turn turn, Job job, JObject build, ExecuteTurn send)
    {
        JObject result;
        try
        {
            await Merges.CheckHelper(job.Desk);
            turn.Cancellation.ThrowIfCancellationRequested();
            var ids = store.BuildAttachmentIds(job.Id);
            JArray Files() => new(ids.Select(id => store.Attachment((string)id!, job.Desk)));
            result = await runBuild(store, turn with
            {
                RestoreFiles = Files,
                OnUsage = Usage(job.Id, "build." + build.Str("stage"), build.Text("id"), turn.Run.Text("modelKind"), job)
            }, send);
        }
        catch (Exception e)
        {
            result = Obj(new { error = Local(e.Message), holdsLease = e is DeskError { Code: "holdsLease" or "uncertain" } });
        }
        await SettleBuild(turn.Run, result, job);
    }

    private async Task Work(JObject run, Job job)
    {
        var joint = run.Child("joint");
        var build = run.Child("build");
        var ct = job.Controller.Token;
        bool blind = joint.Text("mode") == "blind", warned = false;
        void Activity(string value, string type)
        {
            if (!blind && store.Activity(job.Id, value, type, joint) == true) events.Changed();
        }
        void Output(string provider, JObject item)
        {
            if (blind || !schedule.Current(job) || schedule.Stopped) return;
            try { if (store.RecordCliOutput(job.Id, provider, item.Str("stream"), item.Text("text"))) events.Changed(); }
            catch (Exception e)
            {
                if (!warned) Console.Error.WriteLine("CLI 출력을 저장할 수 없어요. " + e.Message);
                warned = true;
            }
        }
        async Task<JObject> Send(Turn input)
        {
            string provider = input.Run.Str("provider");
            ModelRules.RequireFast(providers().Child(provider), input.Run, store.Language, build != null || joint != null ? "running" : null);
            var response = await execute(input with
            {
                OnRetry = notice =>
                {
                    if (!schedule.Current(job) || job.Stopping || job.Retry == notice) return;
                    job.Retry = notice;
                    events.Changed();
                },
                OnOutput = item => Output(provider, item)
            });
            if (run.Flag("needsConversationTitle") && !job.Stopping) store.SetConversationTitle(job.Id, response.Text("title"));
            return response;
        }

        var turn = new Turn(run, ct) { Store = store, OnActivity = item => Activity(item.Str("text"), item.Str("type", "activity")) };
        if (run.Flag("reviewTurn")) { await Review(turn, job, joint!, Send); return; }
        run["needsConversationTitle"] = !blind && (joint == null || joint.Text("stage") == "draft" &&
            job.Provider == joint.Child("baseline").Child("task").Text("owner")) &&
            store.NeedsConversationTitle(job.Id);
        turn = turn with
        {
            OnContext = Context(job, joint == null && build == null),
            OnProgress = value => Activity(value, "progress"),
            OnSkill = info => { if (!blind && store.Skill(run, info) == true) events.Changed(); }
        };
        if (build != null || run.Text("purpose") == "implement") run["processGroup"] = store.WorkerGroup(job.Id);
        if (build != null) { await Build(turn, job, build, Send); return; }

        JObject result;
        try
        {
            var snapshot = SnapshotFor(run, job, joint);
            await Merges.CheckHelper(job.Desk);
            ct.ThrowIfCancellationRequested();
            run["folder"] = store.RunFolder(job.Id);
            if (await Requeue(run, snapshot, job)) return;
            string stage = blind ? "design.blind" : joint != null ? "design." + joint.Str("stage") : run.Str("purpose");
            result = await Send(turn with
            {
                Snapshot = snapshot, Files = store.NotebookFiles(run, snapshot),
                RestoreFiles = () => store.NotebookFiles(run.With(new { sessionId = (string?)null }), snapshot),
                OnPromptAccepted = run.Child("workPattern").Flag("applied") ? () =>
                {
                    store.RecordWorkPatternSent(job.Id, run.Child("workPattern").ArrayOf("items"));
                    events.Changed();
                } : null,
                OnUsage = Usage(job.Id, stage, joint.Text("id"), run.Text("modelKind"), job),
                OnControl = handler => { if (joint == null) job.Steer = handler; events.Changed(); },
                OnSession = id => { if (joint == null) store.Session(job.Id, id); },
                OnSpawn = pid => { if (joint == null) store.Spawned(job.Id, pid); }
            });
            if (!blind && OmitLinkedImages != null) await OmitLinkedImages(result, run);
            if (run.Flag("workPatternMaterials") && job.Stopping)
                result = Obj(new { status = "cancelled", text = Local("작업 방식 분석을 중지했어요.") });
        }
        catch (Exception e)
        {
            var failure = e as DeskError;
            result = Obj(new
            {
                text = joint != null ? Failure(e) : Local(e.Message.Length == 0 ? "CLI 실행에 실패했어요." : e.Message),
                status = ExecutionRules.FailureStatus(failure?.Code is "uncertain" or "holdsLease", job.Stopping),
                artifacts = failure?.Details?["artifacts"]
            });
        }
        if (joint != null)
        {
            if (result.Flag("status") && result.Text("status") != "completed") result["status"] = "failed";
            try { store.FinishDesign(joint, result); }
            catch (Exception e) { store.FinishDesign(joint, Obj(new { status = "failed", text = Failure(e, result.Text("text")) })); }
            return;
        }
        try { store.Finish(job.Id, result); }
        catch (Exception e)
        {
            string message = Local("CLI 결과를 기록하지 못했어요. {error}", new { error = Local(e.Message) });
            // Losing the original result must not release a folder before exit is confirmed.
            string status = result.Text("status") == "uncertain" ? "uncertain" : "failed";
            store.Finish(job.Id, Obj(new { status, text = message + "\n" + result.Str("text").Clip(4000) }));
        }
    }

    private Action<JObject> Context(Job job, bool persist)
    {
        bool warned = false;
        return update =>
        {
            if (job.Stopping || !schedule.Current(job)) return;
            var context = job.Context;
            var percent = update["percent"] is { Type: JTokenType.Null } || update.Long("percent", -1) is >= 0 and <= 9007199254740991
                ? update["percent"] : context["percent"];
            var compacting = update["compacting"] is { Type: JTokenType.Boolean } ? update.Flag("compacting") : context.Flag("compacting");
            bool changed = !Same(percent, context["percent"]);
            if (!changed && compacting == context.Flag("compacting")) return;
            if (changed && persist)
                try { store.ContextPercent(job.Id, (double?)percent); }
                catch (Exception e)
                {
                    if (!warned) Console.Error.WriteLine("컨텍스트 사용률을 저장할 수 없어요. " + e.Message);
                    warned = true;
                }
            job.Context = context.With(new { percent, compacting });
            events.Changed();
        };
    }
}
