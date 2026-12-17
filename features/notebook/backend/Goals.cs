using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    private static List<JObject> Goals(JObject task)
    {
        if (!task.Flag("goalItems"))
            return task.Flag("goal") ? [Obj(new { id = "original", text = task.Str("goal"), done = false, original = true })] : [];
        var goals = Parse(task.Str("goalItems")).OfType<JObject>().ToList();
        var original = goals.Find(item => item.Flag("original"));
        if (original == null) return goals;
        var duplicate = goals.Find(item => !item.Flag("original") && item.Text("text") == original.Text("text"));
        if (duplicate == null) return goals;
        if (!duplicate.Flag("done") && original.Flag("done"))
        {
            duplicate["done"] = true;
            if (original.Flag("checkedBy")) duplicate["checkedBy"] = original["checkedBy"];
        }
        goals.Remove(original);
        return goals;
    }

    private static JObject? LinkedGoal(JObject task, List<JObject>? parent) =>
        parent?.Find(item => item.Text("id") == task.Text("parentGoalId"));

    private static List<JObject> NotebookGoals(JObject task, List<JObject> goals, List<JObject>? parent) =>
        LinkedGoal(task, parent) is { } shared ? [shared, .. goals] : goals;

    private List<JObject> ParentGoals(JObject task) => task.Flag("parentTaskId") &&
        One("SELECT goal,goalItems FROM tasks WHERE id=?", task["parentTaskId"]) is { } parent ? Goals(parent) : [];

    public JObject? ParentGoalForTask(string deskId) =>
        One("SELECT parentTaskId,parentGoalId FROM tasks WHERE id=? AND parentTaskId IS NOT NULL", deskId) is { } task
            ? LinkedGoal(task, ParentGoals(task))?.Pick("id", "text", "done") : null;

    private void SaveGoals(string deskId, List<JObject> goals) =>
        Exec("UPDATE tasks SET goalItems=? WHERE id=?", Json(goals), deskId);

    private JObject SetGoal(JObject task, string? goalId, bool done)
    {
        bool shared = task.Flag("parentTaskId") && goalId == task.Text("parentGoalId");
        var goals = shared ? ParentGoals(task) : Goals(task);
        var goal = goals.Find(g => g.Text("id") == goalId).Require("작업 목표 항목을 확인해 주세요.");
        if (goal.Flag("done") != done)
        {
            goal["done"] = done;
            goal.Remove("checkedBy");
            SaveGoals(task.Str(shared ? "parentTaskId" : "id"), goals);
        }
        return goal;
    }

    public JObject SetTaskGoalDone(JObject data) => Tx(() =>
    {
        var task = TaskOnDesk(data.Text("deskId")).Require("작업을 찾을 수 없어요.");
        if (data["done"]?.Type != JTokenType.Boolean) throw new DeskError("작업 목표 항목을 확인해 주세요.");
        return SetGoal(task, data.Text("goalId"), data.Flag("done"));
    });

    public JObject CreateGoalNotebook(JObject data) => Tx(() =>
    {
        if (data.Text("deskId") is not { } deskId || data.Text("goalId") is not { } goalId)
            throw new DeskError("요청 형식을 확인해 주세요.");
        var parent = One("SELECT * FROM tasks WHERE id=?", deskId).Require("작업을 찾을 수 없어요.");
        if (parent.Flag("parentTaskId")) throw new DeskError("목표 공책에서는 목표 공책을 만들 수 없어요.");
        var goal = Goals(parent).Find(g => g.Text("id") == goalId).Require("이 공책의 작업 목표를 선택해 주세요.");
        var task = One("SELECT * FROM tasks WHERE parentTaskId=? AND parentGoalId=?", deskId, goalId);
        if (task == null)
        {
            if (parent.Flag("deferredAt")) throw new DeskError("먼저 공책을 책상에 꺼내 주세요.");
            string first = goal.Str("text").Split('\r', '\n')[0].Trim();
            string title = first.Split(" — ")[0].Trim();
            string name = Regex.Replace((title == "" ? first : title).Clip(160), @"[\uD800-\uDBFF]$", "");
            var created = InsertTask(parent.Pick("projectId", "repositoryId").Assign(new { name }),
                link: Obj(new { parentTaskId = deskId, parentGoalId = goalId, owner = parent.Text("owner") }));
            task = TaskOnDesk(created.Str("id"))!;
        }
        return task.Assign(new { goalItems = Goals(task), done = task.Flag("done") });
    });

    private List<JObject> GoalNotebooks(string id) =>
        All("SELECT id,name,goal,goalItems,parentGoalId FROM tasks WHERE parentTaskId=? ORDER BY id", id);

    private sealed record Detached(JObject Notebook, JObject Goal)
    {
        public object Describe() => new
        {
            id = Notebook.Text("id"), name = Notebook.Text("name"), goalId = Goal.Text("id"), goalText = Goal.Text("text")
        };
    }

    private JObject Impact(JObject data, object[] operation, List<Detached> detached)
    {
        if (data.ContainsKey("preview") && data["preview"]?.Type != JTokenType.Boolean) throw new DeskError("요청 형식을 확인해 주세요.");
        var notebooks = detached.Select(d => d.Describe()).ToList();
        string? confirmation = notebooks.Count == 0 ? null : Archive.Digest(Json(new object[] { operation, notebooks }));
        var impact = Obj(new { notebooks, confirmation });
        if (!data.Flag("preview") && !Same(data["goalNotebookConfirmation"], Token(confirmation)))
        {
            string message = Msg(data["goalNotebookConfirmation"].Missing() ? "독립 공책으로 바뀌는 목표 공책을 확인해 주세요." :
                "독립 공책으로 바뀌는 목록이 변경됐어요. 다시 확인해 주세요.");
            throw new DeskError(message, "goal_notebook_confirmation", 409, Obj(new { goalNotebookImpact = impact }));
        }
        return impact;
    }

    private bool FillProviders(List<JObject> goals, Func<string, string?> lookup)
    {
        bool changed = false;
        foreach (var goal in goals)
        {
            if (goal.Child("checkedBy") is not { } check || !check.Flag("runId") || check.Flag("provider")) continue;
            if (lookup(check.Str("runId")) is { } provider) { check["provider"] = provider; changed = true; }
        }
        return changed;
    }

    private void Detach(IEnumerable<Detached> detached)
    {
        foreach (var (notebook, goal) in detached)
        {
            var retained = Obj(goal);
            retained.Remove("original");
            FillProviders([retained], id => One("SELECT provider FROM runs WHERE id=?", id).Text("provider"));
            Exec("UPDATE tasks SET parentTaskId=NULL,parentGoalId=NULL,goalItems=? WHERE id=?",
                Json(new[] { retained }.Concat(Goals(notebook))), notebook["id"]);
        }
    }

    public JObject UpdateDesk(JObject data) => Tx(() =>
    {
        string id = data.Str("deskId");
        var task = TaskOnDesk(id);
        var desk = task ?? Project(id);
        string name = data.ContainsKey("name") ? Required(data.Text("name"), "책상 이름", 160) : desk.Str("name");
        string goal = data.ContainsKey("goal") ? Goal(data.Text("goal")) : desk.Str("goal");
        object[] key = ["updateDesk", id, name, goal];
        JObject result;
        if (task != null)
        {
            if (data.ContainsKey("referenceFolders")) throw new DeskError("참고 폴더는 프로젝트 정보에서 설정해 주세요.");
            var goals = Goals(task);
            var detached = new List<Detached>();
            (string Id, string Goal)? move = null;
            if (goal != task.Text("goal"))
            {
                var previous = goals.Find(g => g.Flag("original"));
                goals.RemoveAll(g => g.Flag("original"));
                if (goal != "" && goals.All(g => g.Text("text") != goal))
                    goals.Insert(0, Obj(new { id = Uid(), text = goal, done = false, original = true }));
                if (previous != null && goals.All(g => g.Text("id") != previous.Text("id")))
                {
                    var notebooks = GoalNotebooks(id);
                    var notebook = notebooks.Find(n => n.Text("parentGoalId") == previous.Text("id"));
                    if (notebook != null)
                    {
                        var replacement = goals.Find(g => g.Text("text") == goal);
                        if (replacement == null) detached.Add(new(notebook, previous));
                        else
                        {
                            if (notebooks.Find(n => n.Text("parentGoalId") == replacement.Text("id")) is { } occupied)
                            {
                                var conflict = new[] { new Detached(notebook, previous).Describe(), new Detached(occupied, replacement).Describe() };
                                throw new DeskError(Msg("목표 공책 “{source}”과 “{target}”이 같은 목표에 연결돼요.",
                                    new { source = notebook.Text("name"), target = occupied.Text("name") }), "goal_notebook_conflict", 409,
                                    Obj(new { goalNotebookImpact = new { notebooks = conflict } }));
                            }
                            move = (notebook.Str("id"), replacement.Str("id"));
                        }
                    }
                }
            }
            var impact = Impact(data, key, detached);
            if (data.Flag("preview")) return impact;
            if (move is { } link) Exec("UPDATE tasks SET parentGoalId=? WHERE id=?", link.Goal, link.Id);
            Detach(detached);
            if (name != desk.Text("name")) Exec("UPDATE conversations SET titlePending=0 WHERE taskId=?", id);
            Exec("UPDATE tasks SET name=?,goal=?,goalItems=? WHERE id=?", name, goal, Json(goals), id);
            result = task.With(new { name, goal, goalItems = goals, done = task.Flag("done") });
        }
        else
        {
            if (data.ContainsKey("expectedReferenceFolders") && !Equal(data["expectedReferenceFolders"], desk["referenceFolders"]))
                throw new DeskError("참고 폴더 목록이 변경됐어요. 최신 목록을 확인하고 다시 시도해 주세요.");
            var referenceFolders = data.ContainsKey("referenceFolders")
                ? NormalizeReferences(data["referenceFolders"], desk.Str("folder"), desk.Rows("referenceFolders")) : desk.ArrayOf("referenceFolders");
            var impact = Impact(data, key, []);
            if (data.Flag("preview")) return impact;
            Exec("UPDATE projects SET name=?,goal=?,referenceFolders=? WHERE id=?", name, goal, Json(referenceFolders), id);
            result = desk.Pick("id", "folder", "createdAt").Assign(new { name, goal, referenceFolders });
        }
        if (goal != desk.Text("goal")) Entry(id, "user", "goal", goal == "" ? Msg("기존 목표를 해제했어요.") : goal);
        return result;
    });
}
