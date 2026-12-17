using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    private const string SelectRepository = "이 프로젝트에 등록된 저장소를 선택해 주세요.";
    private static string Alias(string? value) => value != null && Regex.IsMatch(value, @"^[A-Za-z0-9]{1,3}\z") ?
        value : throw new DeskError("저장소 별명은 영문 또는 숫자 1~3글자로 입력해 주세요.");

    public JObject? RepositoryByRequest(string projectId, string requestId) =>
        One("SELECT * FROM repositories WHERE projectId=? AND requestId=?", projectId, requestId);

    public JObject? PendingRepository(string projectId, string folder) =>
        One("SELECT * FROM repositories WHERE projectId=? AND folderKey=? AND status='pending'", projectId, FolderKey(Path.GetFullPath(folder)));

    private void CheckAlias(string projectId, string alias, string key, string except = "")
    {
        var taken = One("""
            SELECT status FROM repositories b WHERE projectId=? AND alias=? AND id<>?
            AND (status<>'removed' OR (folderKey<>? AND EXISTS(SELECT 1 FROM tasks WHERE repositoryId=b.id)))
            """, projectId, alias, except, key);
        if (taken.Text("status") == "removed") throw new DeskError("목록에서 뺀 저장소의 공책이 이 별명을 쓰고 있어요. 다른 별명을 입력해 주세요.");
        if (taken != null) throw new DeskError("이 프로젝트에서 이미 사용하는 저장소 별명이에요.");
    }

    public JObject ReserveRepository(JObject data) => Tx(() =>
    {
        string project = data.Str("projectId"), name = Required(data.Text("name"), "저장소 이름", 160);
        string alias = Alias(data.Text("alias")), requestId = Required(data.Text("requestId"), "요청 ID", 256);
        string folder = Required(data.Text("folder"), "저장소 폴더", 32768), type = data.Str("type");
        if (type is not ("checkout" or "worktree") || !Path.IsPathFullyQualified(folder))
            throw new DeskError("저장소 타입과 전체 경로를 확인해 주세요.");
        string key = FolderKey(Path.GetFullPath(folder));
        if (Project(project).Text("folderKey") == key) throw new DeskError("기본 폴더는 이미 등록되어 있어요.");
        if (RepositoryByRequest(project, requestId) is { } old)
        {
            if (old.Text("folderKey") != key || old.Text("alias") != alias || old.Text("type") != type ||
                old.Text("name") != name || !Same(old["operation"], data["operation"]))
                throw new DeskError("같은 요청 ID를 다른 저장소에 사용할 수 없어요.");
            if (old.Text("status") == "removed") throw new DeskError("이미 목록에서 뺀 저장소예요.");
            return old.Assign(new { resumed = true });
        }
        if (One("SELECT 1 FROM repositories WHERE projectId=? AND folderKey=? AND status<>'removed'", project, key) != null)
            throw new DeskError("이미 등록했거나 등록 중인 저장소 경로예요.");
        CheckAlias(project, alias, key);
        Exec("INSERT INTO repositories(id,projectId,name,alias,folder,folderKey,type,requestId,operation) VALUES(?,?,?,?,?,?,?,?,?)",
            Uid(), project, name, alias, folder, key, type, requestId, data["operation"]);
        return RepositoryByRequest(project, requestId)!.Assign(new { resumed = false });
    });

    public JObject FinishRepository(string id, JObject data) => Tx(() =>
    {
        var row = One("SELECT * FROM repositories WHERE id=?", id).Require("저장소 등록 요청을 찾을 수 없어요.");
        if (row.Text("status") == "removed") throw new DeskError("이미 목록에서 뺀 저장소예요.");
        if (row.Text("status") == "pending")
            Exec("UPDATE repositories SET status='active',gitDir=?,commonDir=?,identity=?,branch=?,\"commit\"=? WHERE id=?",
                data["gitDir"], data["commonDir"], data["identity"], data["branch"], data["commit"], id);
        return One("SELECT * FROM repositories WHERE id=?", id)!;
    });

    public void ReleaseRepository(string id) => Exec("DELETE FROM repositories WHERE id=? AND status='pending'", id);

    public bool UpdateRepository(JObject data) => Tx(() =>
    {
        string id = data.Str("repositoryId"), project = data.Str("projectId");
        var row = One("SELECT * FROM repositories WHERE id=? AND projectId=? AND status='active'", id, project).Require(SelectRepository);
        string alias = Alias(data.Text("alias") ?? row.Text("alias"));
        CheckAlias(project, alias, row.Str("folderKey"), id);
        Exec("UPDATE repositories SET name=?,alias=? WHERE id=?", Required(data.Text("name") ?? row.Text("name"), "저장소 이름", 160), alias, id);
        return true;
    });

    public bool RemoveRepository(JObject data) => Tx(() =>
    {
        string id = data.Str("repositoryId");
        if (One("SELECT 1 FROM worktreeMerges WHERE repositoryId=? AND phase NOT IN ('applied','ended','stale') " +
            "UNION ALL SELECT 1 FROM mergeLocks WHERE repositoryId=? LIMIT 1", id, id) != null)
            throw new DeskError("진행 중인 합치기를 종료한 뒤 저장소를 목록에서 빼 주세요.");
        if (Exec("UPDATE repositories SET status='removed' WHERE id=? AND projectId=? AND status='active'", id, data["projectId"]) == 0)
            throw new DeskError(SelectRepository);
        return true;
    });
}
