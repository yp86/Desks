using System.Collections.Concurrent;
using System.Text.RegularExpressions;

namespace Desks;

internal static class Repositories
{
    private static readonly ConcurrentDictionary<string, Lazy<Task<JObject>>> Pending = new();
    private const string Occupied = "이미 사용 중인 폴더 경로예요.";

    private static string Validate(string? path)
    {
        if (string.IsNullOrEmpty(path) || !Path.IsPathFullyQualified(path) || path.Contains('\0'))
            throw new DeskError("저장소의 전체 경로를 입력해 주세요.");
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
    }

    private static string Canonical(string folder)
    {
        try { return FileIdentity.Get(folder).Actual; }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
        {
            if (new DirectoryInfo(folder).LinkTarget != null || new FileInfo(folder).LinkTarget != null) throw new DeskError(Occupied);
            string? parent = Path.GetDirectoryName(folder);
            if (parent == null) throw;
            return Path.Join(Canonical(parent), Path.GetFileName(folder));
        }
    }

    internal sealed record Location(string Folder, string GitDir, string CommonDir);

    public static async Task<Location> Locate(string folder, CancellationToken ct = default)
    {
        var output = await Git.Run(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], ct: ct);
        string[] paths = output.TrimEnd().Split('\n').Select(p => FileIdentity.Get(p.TrimEnd('\r')).Actual).ToArray();
        if (paths.Length != 3) throw new DeskError("Git 작업 트리의 루트를 확인해 주세요.");
        return new(paths[0], paths[1], paths[2]);
    }

    private static string? Branch(string? name)
    {
        var branch = name?.Trim();
        if (string.IsNullOrEmpty(branch)) return null;
        return branch.StartsWith("refs/heads/", StringComparison.Ordinal) ? branch[11..] : branch;
    }

    private static async Task<JObject> Metadata(string root, string folder, string type, CancellationToken ct)
    {
        var target = await Locate(folder, ct);
        var same = FileNames.Comparer;
        const string select = "기본 폴더와 다른 Git 작업 트리의 루트를 선택해 주세요.";
        if (!same.Equals(folder, target.Folder) || same.Equals(root, folder)) throw new DeskError(select);
        Location? project;
        try { project = await Locate(root, ct); }
        catch (GitError) { project = null; }
        if (project != null && same.Equals(project.Folder, target.Folder)) throw new DeskError(select);
        bool shared = project != null && same.Equals(project.CommonDir, target.CommonDir);
        if (type == "worktree" != shared) throw new DeskError("선택한 저장소 타입과 Git 작업 트리가 일치하지 않아요.");
        var branch = Branch(await Git.Try(folder, ["symbolic-ref", "--quiet", "HEAD"], ct));
        var commit = (await Git.Try(folder, ["rev-parse", "--verify", "HEAD"], ct))?.Trim();
        return Obj(new { folder, gitDir = target.GitDir, commonDir = target.CommonDir,
            identity = RepositoryIdentity.Identity(folder, target.GitDir, target.CommonDir), branch, commit });
    }

    public static async Task<JObject> Options(string root, CancellationToken ct = default)
    {
        string head = (await Git.Try(root, ["rev-parse", "--verify", "HEAD"], ct))?.Trim() ??
            throw new DeskError("커밋이 있는 Git 프로젝트에서 worktree를 만들 수 있어요.");
        string? branch = Branch(await Git.Try(root, ["symbolic-ref", "--quiet", "HEAD"], ct));
        bool dirty = (await Git.Run(root, ["status", "--porcelain", "-z"], ct: ct)).Length > 0;
        var refs = await Git.Run(root, ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(symref)", "refs/heads", "refs/remotes"], ct: ct);
        var branches = new JArray();
        foreach (var line in refs.Split('\n', StringSplitOptions.RemoveEmptyEntries))
        {
            var parts = line.TrimEnd('\r').Split('\t');
            if (parts.Length != 3 || parts[2].Length != 0) continue;
            branches.Add(Obj(new { name = Regex.Replace(parts[0], "^refs/(?:heads|remotes)/", ""), commit = parts[1],
                remote = parts[0].StartsWith("refs/remotes/", StringComparison.Ordinal) }));
        }
        return Obj(new { head, branch, dirty, branches });
    }

    private static JObject Reserve(Store store, JObject input) => store.Read(() =>
    {
        var pending = store.PendingRepository(input.Str("projectId"), input.Str("folder"));
        if (pending != null && store.RepositoryByRequest(input.Str("projectId"), input.Str("requestId")) == null)
            input["requestId"] = pending["requestId"];
        return store.ReserveRepository(input);
    });

    public static async Task<JObject> Connect(Store store, JObject data, CancellationToken ct = default)
    {
        if (data.Text("type") is not ("checkout" or "worktree")) throw new DeskError("저장소 타입을 선택해 주세요.");
        string folder = FileIdentity.Get(Validate(data.Text("folder"))).Actual;
        var meta = await Metadata(store.ProjectFolder(data.Text("projectId")), folder, data.Str("type"), ct);
        var row = Reserve(store, data.With(new { folder, operation = "connect", requestId = data.Flag("requestId") ? data.Str("requestId") : Uid() }));
        if (row.Text("status") == "active") return row;
        if (row.Text("status") != "pending") throw new DeskError("이미 해제된 저장소의 연결 요청이에요.");
        return store.FinishRepository(row.Str("id"), meta);
    }

    public static async Task<JObject> Create(Store store, JObject data, CancellationToken ct = default)
    {
        string projectId = data.Str("projectId"), requestId = data.Str("requestId");
        if (requestId.Length is 0 or > 160) throw new DeskError("worktree 생성 요청 ID를 확인해 주세요.");
        string root = store.ProjectFolder(projectId);
        string folder = Canonical(Validate(data.Text("folder")));
        var project = await Locate(root, ct);
        if (FileNames.Contains(folder, project.Folder) || FileNames.Contains(project.GitDir, folder) || FileNames.Contains(project.CommonDir, folder) ||
            folder.Split(Path.DirectorySeparatorChar).Contains(".git", StringComparer.OrdinalIgnoreCase))
            throw new DeskError("작업 트리를 만들 수 있는 별도 폴더를 지정해 주세요.");
        string branch = data.Str("branch");
        if (branch.Length is 0 or > 1024 || branch.StartsWith('-') || branch is "HEAD" or "@" || branch.Contains('\0') ||
            await Git.Try(root, ["check-ref-format", "refs/heads/" + branch], ct) == null)
            throw new DeskError("Git 브랜치 이름을 확인해 주세요.");
        bool existingBranch = data.Flag("existingBranch");
        string start = data.ContainsKey("startPoint") ? data.Str("startPoint") : "HEAD";
        if (data.ContainsKey("existingBranch") && data["existingBranch"]?.Type != JTokenType.Boolean ||
            start.Length is 0 or > 1024 || start.StartsWith('-') || start.Contains('\0')) throw new DeskError("worktree의 시작 기준을 확인해 주세요.");
        var operation = Json(new { branch, existingBranch, startPoint = existingBranch ? null : start });
        var row = Reserve(store, data.With(new { type = "worktree", folder, operation }));
        if (row.Text("status") == "active") return row;
        if (row.Text("status") != "pending") throw new DeskError("이미 해제된 저장소의 생성 요청이에요.");
        string key = row.Str("id");
        var job = Pending.GetOrAdd(key, _ => new(() => Materialize(store, row, root, branch, existingBranch, start, ct)));
        try { return await job.Value; }
        finally { Pending.TryRemove(new KeyValuePair<string, Lazy<Task<JObject>>>(key, job)); }
    }

    private static async Task<JObject> Materialize(Store store, JObject row, string root, string branch, bool existing, string start, CancellationToken ct)
    {
        string folder = row.Str("folder"), id = row.Str("id");
        bool attempted = false, created = false;
        async Task<JObject?> Prior()
        {
            try { return await Metadata(root, folder, "worktree", CancellationToken.None); }
            catch (Exception e) when (e is DeskError or IOException or UnauthorizedAccessException) { return null; }
        }
        try
        {
            if (File.Exists(folder) || Directory.Exists(folder) && (!FileIdentity.Get(folder).At(folder) || Directory.EnumerateFileSystemEntries(folder).Any()))
            {
                var prior = row.Flag("resumed") ? await Prior() : null;
                if (prior == null || prior.Text("branch") != branch) throw new DeskError(Occupied);
                if (await Git.Try(folder, ["diff", "--quiet", "HEAD", "--"], ct) == null)
                    throw new DeskError("생성 도중 작업 파일이 바뀌었어요. 폴더를 확인한 뒤 기존 폴더로 연결해 주세요.");
                created = true;
                return store.FinishRepository(id, prior);
            }
            string reference = "refs/heads/" + branch;
            if (existing)
            {
                var trees = await Git.Run(root, ["worktree", "list", "--porcelain", "-z"], ct: ct);
                if (Git.NullSeparated(trees).Contains("branch " + reference)) throw new DeskError("이미 다른 작업 폴더에서 사용 중인 브랜치예요.");
            }
            else
            {
                try
                {
                    await Git.Run(root, ["show-ref", "--verify", "--quiet", reference], ct: ct);
                    throw new DeskError("이미 있는 브랜치예요. 기존 브랜치를 선택하거나 새 이름을 입력해 주세요.");
                }
                catch (GitError e) when (e.ExitCode == 1) { }
            }
            string commit = (await Git.Try(root, ["rev-parse", "--verify", "--end-of-options", (existing ? reference : start) + "^{commit}"], ct))?.Trim()
                ?? throw new DeskError("선택한 시작 커밋이나 브랜치를 찾을 수 없어요.");
            string[] create = existing ? [] : ["-b", branch];
            attempted = true;
            await Git.Run(root, ["worktree", "add", "--quiet", .. create, "--", folder, existing ? branch : commit], timeout: Timeout.Infinite, ct: ct);
            created = true;
            var meta = await Metadata(root, folder, "worktree", ct);
            if (meta.Text("branch") != branch) throw new DeskError("생성한 worktree의 브랜치를 확인해 주세요.");
            return store.FinishRepository(id, meta);
        }
        catch
        {
            if (!created && (!attempted || (await Prior()).Text("branch") != branch)) store.ReleaseRepository(id);
            throw;
        }
    }
}
