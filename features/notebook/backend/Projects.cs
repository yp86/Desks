namespace Desks;

internal sealed partial class Store
{
    private JObject Project(string? id)
    {
        var row = One("SELECT * FROM projects WHERE id=?", id).Require("프로젝트를 찾을 수 없어요.");
        row["referenceFolders"] = Parse(row.Str("referenceFolders"));
        return row;
    }
    public string ProjectFolder(string? id) => Project(id).Str("folder");
    public List<JObject> ProjectReferenceFolders(string? id) => [.. Project(id).Rows("referenceFolders")];

    public string DeskFolder(string projectId, string? deskId)
    {
        if (deskId == null || deskId == projectId) return ProjectFolder(projectId);
        var task = One("SELECT repositoryId FROM tasks WHERE projectId=? AND id=?", projectId, deskId)
            .Require("이 프로젝트의 공책을 선택해 주세요.");
        if (!task.Flag("repositoryId")) return ProjectFolder(projectId);
        return RepositoryIdentity.Verify(One("SELECT * FROM repositories WHERE projectId=? AND id=?",
            projectId, task["repositoryId"]), Language);
    }

    public string RunFolder(string id)
    {
        var run = Run(id);
        if (!FileNames.Comparer.Equals(DeskFolder(run.Str("projectId"), run.Str("deskId")), run.Text("folder")))
            throw new DeskError("실행에 기록된 작업 폴더가 바뀌었어요.");
        return run.Str("folder");
    }

    private static string Goal(string? value) => value is not null && value.Length <= 100000
        ? value.Trim() : throw new DeskError("목표는 10만 자 이내로 입력해 주세요.");

    private static JArray NormalizeReferences(JToken? value, string projectFolder, IEnumerable<JObject>? previous = null)
    {
        if (value is not JArray folders) throw new DeskError("참고 폴더 목록을 확인해 주세요.");
        var paths = new HashSet<string>(FileNames.Comparer);
        var names = new HashSet<string>();
        var normalized = new JArray();
        foreach (var item in folders)
        {
            string name = Required(item.Text("name"), "참고 폴더 이름", 160);
            string path = Required(item.Text("path"), "참고 폴더 경로", 32768);
            if (!Path.IsPathFullyQualified(path)) throw new DeskError("참고 폴더의 전체 경로를 입력해 주세요.");
            if (previous?.Any(refFolder => refFolder.Text("path") == path) != true)
            {
                try
                {
                    var actual = FileIdentity.Get(path);
                    if (!actual.Directory) throw new DirectoryNotFoundException();
                    path = actual.Actual;
                }
                catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException)
                { throw new DeskError("참고할 폴더를 찾을 수 없어요. 경로를 확인해 주세요."); }
            }
            if (FileNames.Contains(path, projectFolder) || FileNames.Contains(projectFolder, path))
                throw new DeskError("프로젝트 작업 폴더와 겹치지 않는 참고 폴더를 선택해 주세요.");
            if (!paths.Add(path) || !names.Add(name)) throw new DeskError("참고 폴더의 이름과 경로가 중복되지 않게 입력해 주세요.");
            normalized.Add(Obj(new { name, path }));
        }
        return normalized;
    }

    public JObject CreateProject(JObject data)
    {
        string input = Required(data.Text("folder"), "프로젝트 폴더", 32768);
        if (!Path.IsPathFullyQualified(input)) throw new DeskError("프로젝트 폴더의 전체 경로를 입력해 주세요.");
        var location = FileIdentity.Get(input);
        if (!location.Directory) throw new DeskError("프로젝트 폴더를 선택해 주세요.");
        string folder = location.Actual, key = FolderKey(folder);
        string name = data.Str("name").Trim();
        if (name == "") name = Path.GetFileName(folder);
        name = Required(name == "" ? folder : name, "프로젝트 이름", 160);
        string goal = Goal(data.ContainsKey("goal") ? data.Text("goal") : "");
        var referenceFolders = NormalizeReferences(data["referenceFolders"] ?? new JArray(), folder);
        return Tx(() =>
        {
            if (One("SELECT id FROM projects WHERE folderKey=?", key) != null) throw new DeskError("이미 등록한 프로젝트 폴더예요.");
            string id = Uid(), createdAt = Now();
            Exec("INSERT INTO projects(id,name,folder,folderKey,createdAt,goal,referenceFolders) VALUES(?,?,?,?,?,?,?)",
                id, name, folder, key, createdAt, goal, Json(referenceFolders));
            foreach (string provider in Providers) Exec("INSERT INTO seats(deskId,provider) VALUES(?,?)", id, provider);
            if (goal != "") Entry(id, "user", "goal", goal);
            return Obj(new { id, name, folder, goal, referenceFolders, createdAt });
        });
    }

    public bool SetProjectClaudeCommands(JObject data) => Tx(() =>
    {
        if (data["allowed"]?.Type != JTokenType.Boolean) throw new DeskError("Claude 검토 명령 허용 여부를 선택해 주세요.");
        Project(data.Text("projectId"));
        Exec("UPDATE projects SET claudeCommands=? WHERE id=?", data.Flag("allowed"), data["projectId"]);
        return data.Flag("allowed");
    });

    private JObject? TaskOnDesk(string? deskId)
    {
        var task = One("SELECT * FROM tasks WHERE id=?", deskId);
        if (task.Flag("deferredAt")) throw new DeskError("먼저 공책을 책상에 꺼내 주세요.");
        return task;
    }

    public JObject CreateConversation(JObject data) => Tx(() => InsertTask(
        Obj(new { projectId = data.Text("projectId"), repositoryId = data.Text("repositoryId"), name = Msg("새 일감") }),
        Required(data.Text("requestId"), "요청 ID", 256)));

    public JObject CreateTask(JObject data) => Tx(() => InsertTask(data));

    private JObject InsertTask(JObject data, string? conversationId = null, string firstPurpose = "auto", JObject? link = null)
    {
        string projectId = data.Str("projectId"), name = Required(data.Text("name"), "작업 이름", 160);
        string goal = Goal(data.ContainsKey("goal") ? data.Text("goal") : "");
        var repositoryId = data.Text("repositoryId");
        Project(projectId);
        if (conversationId != null && One("SELECT t.* FROM tasks t JOIN conversations c ON c.taskId=t.id WHERE c.requestId=?",
            conversationId) is { } existing)
        {
            if (existing.Text("projectId") != projectId || existing.Text("repositoryId") != repositoryId)
                throw new DeskError("같은 요청 ID의 내용이 달라요.");
            return existing;
        }
        JObject? initial = null;
        if (!data["followup"].Missing())
        {
            var followup = data.Child("followup");
            string prompt = Body(followup.Text("prompt"), "지시", 200000);
            string requestId = Required(followup.Text("requestId"), "요청 ID", 256);
            string? provider = followup.Text("provider");
            initial = Obj(new { provider, prompt, requestId, purpose = firstPurpose });
            if (One("SELECT * FROM runs WHERE requestId=?", requestId) is { } previous)
            {
                var prior = One("SELECT * FROM tasks WHERE id=?", previous["deskId"]);
                if (prior == null || prior.Text("projectId") != projectId || prior.Text("repositoryId") != repositoryId ||
                    prior.Text("name") != name || prior.Text("goal") != goal || previous.Text("provider") != provider ||
                    previous.Text("prompt") != prompt || (previous.Flag("autoPurpose") ? "auto" : previous.Text("purpose")) != firstPurpose)
                    throw new DeskError("같은 요청 ID를 다른 지시에 사용할 수 없어요.");
                return prior;
            }
        }
        if (repositoryId != null)
        {
            if (link != null) DeskFolder(projectId, link.Text("parentTaskId"));
            else RepositoryIdentity.Verify(One("SELECT * FROM repositories WHERE id=? AND projectId=? AND status='active'",
                repositoryId, projectId).Require("이 프로젝트에 등록된 저장소를 선택해 주세요."), Language);
        }
        string? ownerId = conversationId != null ? ConversationProvider : link.Text("owner");
        string id = Uid(), createdAt = Now();
        Exec("INSERT INTO tasks(id,projectId,name,goal,createdAt,repositoryId,owner,parentTaskId,parentGoalId) VALUES(?,?,?,?,?,?,?,?,?)",
            id, projectId, name, goal, createdAt, repositoryId, ownerId, link.Text("parentTaskId"), link.Text("parentGoalId"));
        Exec("INSERT INTO seats(deskId,provider,model,effort,fast) SELECT ?,provider,model,effort,fast FROM seats WHERE deskId=?", id, projectId);
        Exec("INSERT INTO modelSettings SELECT ?,provider,kind,model,effort FROM modelSettings WHERE deskId=? AND kind<>'mergeChecks'", id, projectId);
        if (conversationId != null) Exec("INSERT INTO conversations(taskId,requestId) VALUES(?,?)", id, conversationId);
        if (goal != "") Entry(id, "user", "goal", goal);
        if (initial != null)
        {
            initial["deskId"] = id;
            Queue(initial);
            return TaskOnDesk(id)!;
        }
        return Obj(new { id, projectId, repositoryId, name, goal, owner = ownerId, done = false, deferredAt = (string?)null, revision = 0, createdAt });
    }
}
