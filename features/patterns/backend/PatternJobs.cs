namespace Desks;

// Registration and cancellation share the worker queue lock. Once an analysis
// is removed, a late answer can never replace the project's current version.
internal sealed partial class WorkerPool
{
    private sealed record AnalysisItem(string Project, string Token, string Mode, string Provider, string Path, string[] Files,
        JObject Materials, string Desk, string Run);
    private readonly Dictionary<string, AnalysisItem> analyses = [];
    private string MaterialRoot => store.DbPath + ".work-patterns";

    public void ClearInterrupted() => PatternFiles.Clean(MaterialRoot);
    private List<JObject> LiveDecisions(string project) => store.DecisionsAt(project, long.MaxValue).Where(d => !d.Flag("withdrawn")).ToList();

    public JObject PatternView(string project)
    {
        lock (schedule.Gate)
        {
            var status = store.WorkPatternStatus(project);
            status.Remove("lockToken");
            var a = analyses.GetValueOrDefault(project);
            return Obj(new
            {
                status, pattern = store.WorkPattern(project), outcome = store.WorkPatternOutcome(project),
                analysis = a == null ? null : new { mode = a.Mode, runId = a.Run, deskId = a.Desk, provider = a.Provider, cutoffSeq = a.Materials["cutoffSeq"] }
            });
        }
    }

    private JObject? Analysis(JObject run)
    {
        lock (schedule.Gate)
        {
            var a = analyses.GetValueOrDefault(run.Str("projectId"));
            return a != null && a.Run == run.Text("id") ? Obj(new { dir = a.Path, files = a.Files }) : null;
        }
    }

    private void Release(string project, string token, JObject? materials)
    {
        try
        {
            store.UnlockWorkPattern(Obj(new { projectId = project, token }));
            if (materials != null) store.ReleaseWorkPatternMaterials(Obj(new { projectId = project, cutoffSeq = materials["cutoffSeq"] }));
        }
        finally { PatternFiles.Clean(MaterialRoot, token); }
    }

    private void End(AnalysisItem item, string kind, object details)
    {
        if (analyses.GetValueOrDefault(item.Project) != item) return;
        analyses.Remove(item.Project);
        try
        {
            Release(item.Project, item.Token, item.Materials);
            var body = Obj(new { mode = item.Mode, runId = item.Run, deskId = item.Desk }).Assign(details);
            store.SaveWorkPatternOutcome(Obj(new { projectId = item.Project, token = item.Token, kind, body }));
        }
        catch (Exception e) { Console.Error.WriteLine("작업 방식 분석 결과를 저장할 수 없어요. " + e.Message); }
        events.Changed();
    }

    private void Finished(JObject run)
    {
        var a = analyses.GetValueOrDefault(run.Str("projectId"));
        if (schedule.Stopped || a == null || a.Run != run.Text("id")) return;
        try
        {
            var row = store.AnalysisResult(a.Run);
            if (row.Text("status") == "queued") return;
            string text = row.Flag("resultEntryId") ? store.GetEntry(row.Text("resultEntryId")).Str("text") : "";
            if (row.Text("status") != "completed")
            {
                End(a, row.Text("status") == "cancelled" ? "stopped" : "failed", new { reason = "run", message = text.Clip(2000) });
                return;
            }
            var answer = PatternAnalysis.ParseAnswer(text);
            if (answer == null)
            {
                End(a, "failed", new { reason = "verification", message = "AI 답변을 작업 방식 결과로 읽을 수 없어요." });
                return;
            }
            var result = PatternAnalysis.Verify(answer, a.Materials, LiveDecisions(a.Project));
            var summary = result.Pick("candidates", "overlaps", "excluded");
            if (!result.Flag("candidates")) End(a, "insufficient", summary);
            else if (!result.Flag("validEvidence"))
                End(a, "failed", summary.Assign(new { reason = "verification", message = "AI가 낸 근거가 원문과 맞지 않아요." }));
            else if (result.ArrayOf("items").Count == 0) End(a, result.ArrayOf("overlaps").Count > 0 ? "overlap" : "insufficient", summary);
            else
            {
                var saved = store.AddWorkPatternVersion(Obj(new { projectId = a.Project, source = a.Mode, items = result["items"], token = a.Token }));
                End(a, "registered", summary.Assign(new { version = saved["version"], registered = saved.ArrayOf("items").Count }));
            }
        }
        catch (Exception e) { End(a, "failed", new { reason = "verification", message = e.Message.Clip(1000) }); }
    }

    private void StopAnalysis(string id)
    {
        var activeAnalysis = analyses.Values.FirstOrDefault(a => a.Run == id);
        if (activeAnalysis != null) End(activeAnalysis, "stopped", new { reason = "user" });
    }

    public void Forget(string project)
    {
        lock (schedule.Gate)
            if (analyses.Remove(project, out var item)) PatternFiles.Clean(MaterialRoot, item.Token);
    }

    public JObject PatternAction(string action, JObject data)
    {
        lock (schedule.Gate)
        {
            string project = data.Str("projectId");
            if (project.Length == 0) throw new DeskError("프로젝트를 확인해 주세요.");
            if (action == "stopWorkPattern")
            {
                var analysis = analyses.GetValueOrDefault(project) ?? throw new DeskError("중지할 작업 방식 분석이 없어요.");
                if (analysis.Run != data.Text("runId")) throw Store.PatternConflict;
                StopAnalysis(analysis.Run);
                if (Find(analysis.Run) is { } job) job.Cancel();
                else try { store.Cancel(Obj(new { runId = analysis.Run })); } catch (DeskError) { }
            }
            else if (action == "editWorkPattern")
            {
                var items = PatternAnalysis.Edit(data, store.WorkPattern(project));
                store.AddWorkPatternVersion(data.Pick("projectId", "expectedVersion").Assign(new { items, source = "user" }));
            }
            else Begin(project, action == "requestWorkPattern" ? "initial" : "remeasure", data);
            return PatternView(project);
        }
    }

    private void Begin(string projectId, string mode, JObject data)
    {
        string provider = data.Str("provider", store.ConversationProvider);
        if (!providers().Child(provider).Flag("available")) throw new DeskError("선택한 AI의 CLI를 연결한 후 다시 시도해 주세요.");
        var status = store.WorkPatternStatus(projectId);
        if (!status.Flag("eligible")) throw new DeskError("완료한 작업이 충분히 쌓이면 작업 방식 검토를 요청할 수 있어요.");
        if (mode == "initial" && !status["latestVersion"].Missing()) throw new DeskError("이미 등록된 작업 방식이 있어요. 다시 측정해 주세요.");
        if (mode == "remeasure" && status["latestVersion"].Missing()) throw new DeskError("다시 측정할 작업 방식이 아직 없어요.");
        if (mode == "remeasure" && !Equal(status["latestVersion"], data["expectedVersion"])) throw Store.PatternConflict;
        string token = Uid(), dir = Path.Join(MaterialRoot, token);
        store.LockWorkPattern(Obj(new { projectId, token }));
        JObject? materials = null;
        try
        {
            materials = store.WorkPatternMaterials(Obj(new { projectId }));
            string[] files = PatternFiles.Write(dir, materials, LiveDecisions(projectId));
            string prompt = PatternAnalysis.Prompt(dir, files.Length - 2);
            var task = store.CreateWorkPatternAnalysis(Obj(new { projectId, provider, prompt, token }));
            var id = store.FirstRun(task.Str("id")).Require("작업 방식 분석을 확인해 주세요.").Str("id");
            analyses[projectId] = new(projectId, token, mode, provider, dir, files, materials, task.Str("id"), id);
        }
        catch
        {
            Release(projectId, token, materials);
            throw;
        }
    }
}
