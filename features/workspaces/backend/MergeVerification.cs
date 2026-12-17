namespace Desks;

internal sealed partial class WorktreeMerges
{
    private Dictionary<string, JObject> Failures(string repositoryId, string sha)
    {
        var unresolved = new Dictionary<string, JObject>();
        foreach (var record in store.MergeHistory(repositoryId, sha))
        foreach (var attempt in record.Rows("attempts").Where(a => a.Text("sha") == sha))
        foreach (var result in attempt.Rows("results"))
        {
            if (Legacy(result)) continue;
            if (result.Text("status") == "failed") unresolved[Identity(result)] = result;
            else if (result.Text("status") == "passed") unresolved.Remove(Identity(result));
        }
        return unresolved;
    }

    private async Task<object> Select(JObject data, string root, JObject repo, JObject session)
    {
        string project = repo.Str("projectId"), sha = session.Str("head"), folder = repo.Str("folder");
        var templates = store.MergeCommands(project);
        if (data.Text("action") == "recommend")
        {
            string provider = data.Str("provider");
            var seat = providers().Child(provider);
            if (!seat.Flag("available")) throw new DeskError("연결된 AI를 선택해 주세요.");
            var setting = store.ModelSetting(project, provider, "mergeChecks");
            string? model = setting.Text("model") ?? seat.Text("defaultModel");
            string effort = setting.Str("effort", "low");
            var calls = new Dictionary<string, JObject>();
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            timeout.CancelAfter(180000);
            var preview = Preview(session);
            var request = Obj(new { folder, sha, baseSha = preview.Child("base").Text("head"), otherSha = preview.Child("tree").Text("head"),
                provider, model, effort, templates, conflicts = session["conflictPaths"], language = store.Language,
                decisions = store.DecisionsAt(project, long.MaxValue).Where(d => !d.Flag("withdrawn")).Select(d => d["text"]) });
            if (model == null) request.Remove("model");
            var result = await recommend(request, timeout.Token, u =>
            {
                var (estimatedCostUsd, costReferenceModel) = Costs.Estimate(u);
                lock (calls) calls[u.Str("id")] = u.With(new { modelKind = "mergeChecks", estimatedCostUsd, costReferenceModel });
            });
            var usage = calls.Values.ToList();
            if (!session.Flag("recommendations")) session["recommendations"] = new JArray();
            session.ArrayOf("recommendations").Add(Obj(new { at = Now(), sha, provider, model, effort }).Assign(result).Assign(new { usage }));
            Save(session);
            return result.With(new { usage });
        }
        bool Current(List<JObject> list) => data.ArrayOf("selections").All(row => row.Flag("templateVersion") &&
            list.Any(t => t.Text("id") == row.Text("templateId") && t.Text("version") == row.Text("templateVersion")));
        if (data.ArrayOf("selections").Count == 0 || !Current(templates)) throw new DeskError("검증 명령 목록이 바뀌었거나 선택한 항목이 없어요. 다시 확인해 주세요.");
        var selected = await MergeChecks.Approve(folder, sha, templates, data["selections"], stop.Token);
        if (!Current(store.MergeCommands(project))) throw new DeskError("선택한 검증 명령이 바뀌었어요. 다시 확인해 주세요.");
        var required = Failures(repo.Str("id"), sha);
        foreach (var item in selected) required.Remove(Identity(item));
        if (required.Count != 0)
        {
            var names = required.Values.Select(r => string.Join(" · ", new[] { r.Text("name"), r.Text("file"), r.Text("testName") }
                .Where(t => !string.IsNullOrEmpty(t))));
            throw new DeskError("이 커밋에서 실패한 항목도 포함해 다시 검증해 주세요 · " + string.Join(", ", names));
        }
        if (data.ContainsKey("manualNote") && data.Text("manualNote") is not { Length: <= 4000 }) throw new DeskError("직접 확인한 내용을 확인해 주세요.");
        Launch(session, root, repo, selected, data.Str("manualNote"));
        return true;
    }

    private void Track(string id, Func<CancellationToken, Task> operation)
    {
        lock (gate)
        {
            stop.Token.ThrowIfCancellationRequested();
            var controller = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            var task = Task.Run(async () =>
            {
                try { await operation(controller.Token); }
                catch (OperationCanceledException) when (controller.IsCancellationRequested) { }
                catch (Exception e) { Console.Error.WriteLine("합치기 상태 저장 실패 · " + e.Message); }
                finally
                {
                    lock (gate) checks.Remove(id);
                    controller.Dispose();
                    notify();
                }
            });
            checks.Add(id, new(controller, task));
        }
    }

    private void Launch(JObject session, string root, JObject repo, List<JObject> selected, string manualNote)
    {
        string id = session.Str("id");
        var attempt = Obj(new { id = Uid(), sha = session["head"], checks = selected, manualNote, startedAt = Now(),
            results = selected.Select(c => c.With(new { status = "notRun" })) });
        session.ArrayOf("attempts").Add(attempt);
        session.Assign(new { results = attempt["results"], phase = "running", message = "검증 중이에요." });
        Save(session);
        Task Update(JArray rows)
        {
            attempt["results"] = (JArray)rows.DeepClone();
            session["results"] = attempt["results"];
            Save(session);
            return Task.CompletedTask;
        }
        Track(id, async ct =>
        {
            try
            {
                var result = await run(Obj(new { folder = repo["folder"], sha = session["head"], checks = selected,
                    processGroup = store.WorkerGroup(id) }), ct, Update);
                await Update(result.ArrayOf("results"));
                attempt["finishedAt"] = Now();
                if (Invalidate(session, await MergeGit.Overview(root, repo))) return;
                bool passed = !ct.IsCancellationRequested && result.Flag("passed") && result.ArrayOf("results").Count == selected.Count &&
                    result.Rows("results").Count(r => r.Text("status") == "passed") == selected.Count;
                Finish(session, passed ? "ready" : "failed", passed ? "검증한 커밋을 기본 폴더에 반영할 수 있어요." : "검증 결과를 확인해 주세요.");
            }
            catch (DeskError e) when (e.Code == "holdsLease") { await RecoverStopped(session, ct); }
            catch (Exception e)
            {
                attempt.Assign(new { finishedAt = Now(), error = Error(e) });
                foreach (var row in attempt.Rows("results").Where(r => r.Text("status") == "running"))
                    row["status"] = ct.IsCancellationRequested ? "stopped" : "error";
                session["results"] = attempt["results"];
                Finish(session, "failed", Error(e));
            }
        });
    }
}
