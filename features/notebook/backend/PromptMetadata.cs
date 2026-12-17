namespace Desks;

internal sealed record PromptMetadata(JObject Hashes, List<string> Fresh);

internal static partial class NotebookPrompt
{
    private static readonly JObject Instructions = ParseObject(Messages.Resource("instructions.json"));
    public static string PatternInstruction => Instructions.Str("workPatternAnalysisInstruction");
    public static string TitleInstruction => Instructions.Str("titleInstruction");
    public static string Role(string purpose) => Instructions.Child("purposes").Str(purpose);

    public static string Shorten(string text, int limit) =>
        text.Length <= limit ? text : text.Clip(limit / 2) + "\n[중간 내용 생략]\n" + text.Tail(limit / 2);

    private static JObject Project(JObject run, JObject snapshot) =>
        snapshot.Rows("projects").FirstOrDefault(p => Equal(p["id"], run["projectId"])) ?? new JObject();

    public static PromptMetadata Metadata(JObject run, JObject snapshot)
    {
        var project = Project(run, snapshot);
        var task = snapshot.Rows("tasks").FirstOrDefault(t => Equal(t["id"], run["deskId"]));
        var previous = run.Flag("sessionId") ? run.Child("seenContextHashes") : null;
        var fields = new Dictionary<string, string>
        {
            ["project"] = "프로젝트: " + project.Str("name") + "\n프로젝트 목표: " + (project.Flag("goal") ? project.Str("goal") : "없음"),
            ["replyStyle"] = SourceMaterial.ReplyStyle, ["decisionFormat"] = SourceMaterial.Decision
        };
        var folders = project.Rows("referenceFolders").ToList();
        if (folders.Count > 0 || previous.Flag("referenceFolders")) fields["referenceFolders"] = SourceMaterial.Folders(folders);
        if (task != null)
        {
            var goals = task.Rows("goalItems").ToList();
            var parent = task.Flag("parentTaskId") ? goals.Find(g => Equal(g["id"], task["parentGoalId"])) : null;
            fields["task"] = "작업: " + task.Str("name");
            if ((parent == null || task.Flag("goal")) && !goals.Any(g => Equal(g["text"], task["goal"])))
                fields["task"] += "\n작업 목표: " + (task.Flag("goal") ? task.Str("goal") : "없음");
            if (goals.Count > 0 || run.Child("seenContextHashes").Flag("taskGoalItems"))
            {
                var heading = parent != null ? "현재 작업 목표 목록 (완료 상태 포함, parent가 true인 항목은 공유 상위 목표):" :
                    "현재 작업 목표 목록 (완료 상태 포함):";
                fields["taskGoalItems"] = heading + "\n" + Json(goals.Select(goal =>
                {
                    var row = goal.Pick("id", "text", "done");
                    if (ReferenceEquals(goal, parent)) row["parent"] = true;
                    return row;
                }));
            }
        }
        var fresh = new List<string>();
        var hashes = new JObject();
        foreach (var (key, text) in fields)
        {
            string hash = Archive.Digest(text);
            hashes[key] = hash;
            if (previous.Text(key) != hash) fresh.Add(text);
        }
        hashes["decisionIds"] = true;
        return new(hashes, fresh);
    }

    private static string FileList(JObject data, bool indexed)
    {
        var files = data.ArrayOf("files");
        var shown = files.Take(100).Select(f => f.Text("path")).ToList();
        int remaining = Math.Min(files.Count, Changes.PathLimit) - shown.Count;
        int omitted = data.Int("omittedPathCount") + Math.Max(0, files.Count - Changes.PathLimit);
        string hint = indexed ? "리뷰 목록 index.json에서 제공된 경로 확인" : "필요한 파일은 현재 작업 폴더에서 확인";
        return Json(shown) + (remaining > 0 ? $" 외 {remaining}개 ({hint})" : "") +
            (omitted > 0 ? $" · 경로 상한으로 {omitted}개 생략" : "");
    }
}
