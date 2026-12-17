namespace Desks;

internal static partial class ProviderRunner
{
    public static async Task<JObject> Execute(Turn input, string[]? command = null, NotebookAccess? access = null, string? parent = null)
    {
        var run = Obj(input.Run);
        var turn = input with { Run = run };
        if (run.Flag("consensusReview")) return await ReviewSeat(turn, command, parent);
        if (run.Child("workPatternMaterials") is { } analysis) return await Patterns(turn, analysis, command);
        if (run.Text("requestId") == "request-intake/" + run.Text("deskId")) return await Intake(turn, command);
        if (run.Flag("build"))
        {
            await using var build = new CliWorkspace("build-cli");
            return await build.Invoke(turn with { OnControl = turn.OnControl ?? (_ => { }) }, run.Str("buildPrompt"), command);
        }
        return await Notebook(turn, command, access ?? NotebookAccess.From(turn.Store, run));
    }

    private static async Task<JObject> Notebook(Turn turn, string[]? command, NotebookAccess access)
    {
        var run = turn.Run;
        string purpose = run.Str("purpose");
        var ct = turn.Cancellation;
        var snapshot = turn.Snapshot;
        var project = snapshot.Rows("projects").FirstOrDefault(p => Equal(p["id"], run["projectId"]));
        if (project == null || string.IsNullOrEmpty(NotebookPrompt.Role(purpose)))
            throw new DeskError("프로젝트 또는 실행 목적이 올바르지 않습니다.");
        string folder = run.Text("folder") ?? project.Str("folder");
        string language = snapshot.Child("globalSettings").Str("language", "ko");
        run.Assign(new { folder, language });
        if (run.Flag("independentReview")) run.Assign(new { sessionId = (string?)null, cursor = 0 });
        command ??= await Installed.Find(run.Str("provider"), language, ct: ct);
        await using var workspace = new CliWorkspace("cli");
        var grants = new NotebookGrants(turn, access, project.Rows("referenceFolders").ToList());
        await workspace.Tools(run, grants.Tools(turn), ct);
        await ReviewFiles.Sources(run, workspace.Folder, ct);
        var start = purpose == "implement" ? await Changes.Begin(folder, ct) : null;
        using var review = purpose == "projectReview" ? new ReviewWatch(folder) : null;
        async Task<JObject?> Artifacts() => start != null ? await Changes.End(start) : run.Child("reviewChanges");
        JObject response;
        try
        {
            if (purpose == "projectReview" && !run.Flag("independentReview"))
            {
                var changes = await Changes.ProjectReview(folder, ct);
                run["reviewChanges"] = changes;
                turn.OnActivity?.Invoke(Obj(new { text = changes["note"] }));
            }
            if (purpose is "review" or "projectReview") await ReviewFiles.Prepare(turn, workspace.Folder, access);
            var metadata = NotebookPrompt.Metadata(run, snapshot);
            turn = turn with { OnControl = grants.Wrap(turn.OnControl) };
            try { response = await workspace.Invoke(turn, NotebookPrompt.Compose(run, snapshot, metadata), command); }
            catch (DeskError e) when (e.Code == "needsFreshSession" && run.Flag("sessionId") && !ct.IsCancellationRequested)
            {
                turn.OnActivity?.Invoke(Obj(new { text = Messages.Format(language, "기존 세션을 재개할 수 없어 공책에서 문맥을 복원합니다.") }));
                var fresh = run.With(new { sessionId = (string?)null, cursor = 0 });
                var retry = turn with { Run = fresh, Files = turn.RestoreFiles?.Invoke() ?? turn.Files };
                response = await workspace.Invoke(retry, NotebookPrompt.Compose(fresh, snapshot), command);
            }
            grants.AssignHashes(metadata.Hashes);
            response["contextHashes"] = metadata.Hashes;
            if (review != null)
            {
                string? warning = await review.Changed(ct) switch
                {
                    true => "리뷰 도중 프로젝트 파일이 변경되었습니다. 일부 검토 결과가 현재 코드와 다를 수 있습니다.",
                    null => "리뷰 도중 프로젝트 파일이 변경됐는지 확인하지 못했어요. 검토 결과가 현재 코드와 다를 수 있습니다.",
                    false => null
                };
                if (warning != null) response["text"] = response.Str("text") + "\n\n> ⚠️ " + Messages.Format(language, warning);
            }
        }
        catch (Exception e)
        {
            // An interrupted implementation may already have edited files.
            if (await Artifacts() is not { } changes) throw;
            var error = e as DeskError;
            var details = error?.Details ?? new JObject();
            details["artifacts"] = changes;
            throw new DeskError(e.Message, error?.Code, error?.Status ?? 400, details);
        }
        if (await Artifacts() is { } saved) response["artifacts"] = saved;
        return response;
    }

    private static async Task<JObject> Intake(Turn turn, string[]? command)
    {
        var run = turn.Run;
        if (!run.Flag("requestIntake")) throw new DeskError("분석할 외부 요청을 찾을 수 없어요.");
        await using var workspace = new CliWorkspace("intake-cli");
        var prompt = string.Join("\n\n", run.Str("prompt"), "제공된 댓글 첨부도 함께 검토하세요. 열거나 해석할 수 없는 첨부가 있으면 파일명과 확인 범위를 적으세요.",
            "분석 결과를 text에 작성하고 status는 completed, 질문과 목표 목록은 빈 값으로 반환하세요.", Json(run["requestIntake"]));
        run.Assign(new { folder = workspace.Folder, sessionId = (string?)null, requestIntake = true });
        var isolated = new Turn(run, turn.Cancellation)
        {
            Files = turn.Files, OnSpawn = turn.OnSpawn, OnUsage = turn.OnUsage, OnOutput = turn.OnOutput
        };
        var response = await workspace.Invoke(isolated, prompt, command);
        return Obj(new { status = "completed", text = response["text"] });
    }
}
