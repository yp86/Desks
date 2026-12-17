using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using static Desks.Git;

namespace Desks;

internal static partial class MergeGit
{
    private const int TextLimit = 512 * 1024;
    private static readonly string[] MergeOptions = ["-c", "rerere.enabled=false", "-c", "submodule.recurse=false",
        "merge", "--no-autostash", "--no-overwrite-ignore", "--no-stat", "--no-edit"];
    private static readonly string[] StagedDiff = ["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", "HEAD"];
    private static DeskError Stale() => new("브랜치 또는 파일 상태가 바뀌었어요. 변경 목록을 다시 확인해 주세요.");

    private sealed record Folders(string Base, string Tree)
    {
        public string Side(string? side) => side switch
        {
            "base" => Base, "tree" => Tree, _ => throw new DeskError("작업 폴더를 선택해 주세요.")
        };

        public async Task<(JObject Base, JObject Tree)> Pair()
        {
            var sides = await Task.WhenAll(LiveSide(Base), LiveSide(Tree));
            return (sides[0], sides[1]);
        }
    }

    private static async Task<Folders> Locate(string root, JObject repo)
    {
        if (repo.Text("type") != "worktree") throw new DeskError("등록한 워크트리에서 합치기를 시작해 주세요.");
        string tree = RepositoryIdentity.Verify(repo, "ko");
        root = FileIdentity.Get(root).Actual;
        var location = await Repositories.Locate(root);
        if (!FileNames.Comparer.Equals(root, location.Folder) || !FileNames.Comparer.Equals(repo.Text("commonDir"), location.CommonDir) ||
            FileNames.Comparer.Equals(root, tree)) throw new DeskError("기본 폴더와 워크트리의 Git 저장소가 달라졌어요.");
        return new(root, tree);
    }

    private static async Task<string?> Operation(string folder)
    {
        string git = (await Run(folder, ["rev-parse", "--absolute-git-dir"])).TrimEnd();
        string[] names = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "BISECT_START"];
        foreach (var name in names)
        {
            try { File.GetAttributes(Path.Join(git, name)); return name; }
            catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { }
        }
        return null;
    }

    private static async Task<JToken?> WorkHash(string folder, string name)
    {
        string file = Path.Combine(folder, FileNames.RequireValid(name));
        try
        {
            var attrs = File.GetAttributes(file);
            if (attrs.HasFlag(FileAttributes.ReparsePoint)) return new JArray("link", Token(new FileInfo(file).LinkTarget));
            var info = FileIdentity.Get(file);
            if (!info.Regular || !info.At(file)) return new JArray("special", info.ModifiedNs / 1000000d);
            await using var stream = File.OpenRead(file);
            return Convert.ToHexStringLower(await SHA256.HashDataAsync(stream));
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return null; }
    }

    private static async Task<JObject> LiveSide(string folder)
    {
        async Task<string> Branch()
        {
            try { return (await Run(folder, ["symbolic-ref", "--quiet", "HEAD"])).TrimEnd(); }
            catch (GitError e) when (e.ExitCode == 1) { return ""; }
        }
        var reference = Branch();
        var id = Run(folder, ["rev-parse", "--verify", "HEAD"]);
        var changes = Run(folder, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
        var staged = Run(folder, StagedDiff);
        var inProgress = Operation(folder);
        var checkouts = Run(folder, ["reflog", "show", "--grep-reflog=^checkout: moving from", "--format=%H %gs", "HEAD"]);
        await Task.WhenAll((Task)reference, id, changes, staged, inProgress, checkouts);
        var branch = Regex.Replace(await reference, "^refs/heads/", "");
        string head = (await id).Trim(), status = await changes, index = await staged, checkoutToken = Archive.Digest(await checkouts);
        string? operation = await inProgress;
        var dirty = new JArray();
        var hashes = new JArray();
        foreach (string line in NullSeparated(status))
        {
            string path = line[3..].TrimEnd('/');
            dirty.Add(Obj(new { status = line[..2], path }));
            hashes.Add(Token(await WorkHash(folder, path)));
        }
        string conflicts = operation == "MERGE_HEAD" ? await Run(folder, ["ls-files", "--unmerged", "-z"]) : "";
        string token = Archive.Digest(Json(new object?[] { branch, checkoutToken, head, status, index, conflicts, hashes, operation }));
        var side = Obj(new { branch, head, dirty, operation, checkoutToken, token });
        if (operation == "MERGE_HEAD")
            side.Assign(new { indexDigest = Archive.Digest(index), stagedFiles = NullSeparated(index).Where((_, i) => i % 2 == 1) });
        return side;
    }

    private static async Task<JArray> Commits(string folder, string from, string to)
    {
        var data = await Run(folder, ["log", "-z", "--format=%H%x00%s", from + ".." + to, "--"]);
        var fields = data.Split('\0');
        var rows = new JArray();
        for (int i = 0; i + 1 < fields.Length; i += 2) rows.Add(Obj(new { sha = fields[i], subject = fields[i + 1] }));
        return rows;
    }

    private static async Task<string[]> ChangedFiles(string folder, params string[] revisions) =>
        NullSeparated(await Run(folder, ["diff", "--no-renames", "--name-only", "-z", .. revisions, "--"]));

    public static async Task<JObject> Overview(string root, JObject repo)
    {
        var folders = await Locate(root, repo);
        var (main, tree) = await folders.Pair();
        string a = main.Str("head"), b = tree.Str("head");
        var left = Commits(folders.Base, b, a);
        var right = Commits(folders.Base, a, b);
        var changed = ChangedFiles(folders.Base, a + "..." + b);
        await Task.WhenAll(left, right, changed);
        return Obj(new { @base = main, tree, baseCommits = await left, treeCommits = await right, files = await changed });
    }

    private static void CheckBranch(JObject side, JObject? expected)
    {
        if (!side.Flag("branch")) throw new DeskError("브랜치 없이 열린 폴더예요. 브랜치를 선택해 주세요.");
        if (expected == null || side.Text("branch") != expected.Text("branch") ||
            expected.Flag("checkoutToken") && side.Text("checkoutToken") != expected.Text("checkoutToken"))
            throw new DeskError("브랜치가 바뀌었어요. 이번 반영을 종료하고 새로 시작해 주세요.");
    }

    private static void Idle(JObject side)
    {
        if (side.Flag("operation")) throw new DeskError("폴더에서 다른 Git 작업이 진행 중이에요 · " + side["operation"]);
    }

    private static void Head(JObject side, JObject? expected)
    {
        CheckBranch(side, expected);
        if (side.Text("head") != expected.Text("head")) throw Stale();
    }

    public static async Task<string> FileDiff(string root, JObject repo, JObject data)
    {
        string folder = (await Locate(root, repo)).Side(data.Text("side"));
        string name = FileNames.RequireValid(data.Text("path"));
        var change = (await LiveSide(folder)).Rows("dirty").FirstOrDefault(f => f.Text("path") == name) ?? throw Stale();
        if (change.Text("status") != "??")
            return (await Run(folder, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", name])).Clip(TextLimit);
        string file = Path.Combine(folder, name);
        var info = FileIdentity.Get(file);
        if (!info.Regular || info.Length > TextLimit || !info.At(file)) return "텍스트 미리보기를 지원하지 않는 파일이에요.";
        var bytes = await File.ReadAllBytesAsync(file);
        return bytes.Contains((byte)0) ? "바이너리 파일이에요." : Encoding.UTF8.GetString(bytes);
    }

    public static async Task<JObject> Commit(string root, JObject repo, JObject data)
    {
        var folder = (await Locate(root, repo)).Side(data.Text("side"));
        var state = await LiveSide(folder);
        Idle(state);
        if (!state.Flag("branch") || !data.Flag("token") || state.Text("token") != data.Text("token")) throw Stale();
        string message = data.Str("message");
        if (data.ArrayOf("paths").Count == 0 || string.IsNullOrWhiteSpace(message) || message.Length > 4000)
            throw new DeskError("커밋할 파일과 메시지를 확인해 주세요.");
        var selected = data.ArrayOf("paths").Select(n => FileNames.RequireValid(n.StringValue())).Distinct().ToArray();
        var dirty = state.Rows("dirty").ToDictionary(row => row.Str("path"), row => row.Str("status"));
        if (!selected.All(dirty.ContainsKey)) throw Stale();
        var fresh = selected.Where(n => dirty[n] == "??").ToArray();
        if (fresh.Length != 0) await Run(folder, ["--literal-pathspecs", "add", "--intent-to-add", "--", .. fresh]);
        try { await Run(folder, ["--literal-pathspecs", "commit", "--only", "-m", message.Trim(), "--", .. selected]); }
        catch
        {
            // Only undo entries still marked as intent-to-add.
            var now = await LiveSide(folder);
            var intent = fresh.Where(n => now.Rows("dirty").Any(row => row.Text("path") == n && row.Text("status") == " A")).ToArray();
            if (now.Text("head") == state.Text("head") && intent.Length != 0)
                await Run(folder, ["--literal-pathspecs", "restore", "--staged", "--", .. intent]);
            throw;
        }
        return await Overview(root, repo);
    }

    private static async Task<bool> Ancestor(string folder, string ancestor, string child)
    {
        try { await Run(folder, ["merge-base", "--is-ancestor", ancestor, child]); return true; }
        catch (GitError e) when (e.ExitCode == 1) { return false; }
    }

    public static async Task<JObject> Start(string root, JObject repo, JObject preview)
    {
        var folders = await Locate(root, repo);
        var (main, tree) = await folders.Pair();
        Head(main, preview.Child("base"));
        Head(tree, preview.Child("tree"));
        if (preview.Child("base").Flag("token") && main.Text("token") != preview.Child("base").Text("token") ||
            preview.Child("tree").Flag("token") && tree.Text("token") != preview.Child("tree").Text("token")) throw Stale();
        Idle(main);
        Idle(tree);
        if (main.Text("branch") == tree.Text("branch")) throw new DeskError("두 폴더가 같은 브랜치를 사용하고 있어요.");
        if (tree.ArrayOf("dirty").Count > 0)
            throw new DeskError("워크트리 변경을 먼저 커밋해 주세요 · " + string.Join(", ", tree.Rows("dirty").Select(f => f.Str("path"))));
        if (await Ancestor(folders.Tree, tree.Str("head"), main.Str("head"))) throw new DeskError("기본 폴더에 합칠 변경이 없어요.");
        try { await Run(folders.Tree, [.. MergeOptions, "--ff", main.Str("head")]); }
        catch (GitError)
        {
            if (await Operation(folders.Tree) != "MERGE_HEAD" || (await Unmerged(folders.Tree)).Count == 0) throw;
            return await Conflict(root, repo, preview);
        }
        return await Finished(folders.Tree);
    }

    private static async Task<JObject> Finished(string tree) => Obj(new
    {
        head = (await Run(tree, ["rev-parse", "HEAD"])).Trim(), conflicts = new JArray(), guard = (string?)null
    });

    public static async Task<string?> RecoveredHead(string root, JObject repo, JObject preview)
    {
        var folders = await Locate(root, repo);
        var (main, tree) = await folders.Pair();
        CheckBranch(main, preview.Child("base"));
        CheckBranch(tree, preview.Child("tree"));
        if (tree.ArrayOf("dirty").Count > 0 || tree.Flag("operation")) return null;
        string head = tree.Str("head"), from = preview.Child("tree").Str("head"), to = preview.Child("base").Str("head");
        string parents = (await Run(folders.Tree, ["show", "-s", "--format=%P", head])).Trim();
        return parents == from + " " + to || head == from && await Ancestor(folders.Tree, to, head) ? head : null;
    }

    public static async Task<JObject> Apply(string root, JObject repo, JObject preview, string verifiedHead)
    {
        var folders = await Locate(root, repo);
        var (main, tree) = await folders.Pair();
        Head(main, preview.Child("base"));
        CheckBranch(tree, preview.Child("tree"));
        Idle(main);
        Idle(tree);
        if (tree.Text("head") != verifiedHead || tree.ArrayOf("dirty").Count > 0)
            throw new DeskError("검증 후 워크트리가 바뀌었어요. 변경을 확인하고 다시 검증해 주세요.");
        if (!await Ancestor(folders.Base, main.Str("head"), verifiedHead)) throw Stale();
        var paths = (await ChangedFiles(folders.Base, main.Str("head"), verifiedHead)).ToHashSet(FileNames.Comparer);
        var blockers = main.Rows("dirty").Select(f => f.Str("path")).Where(paths.Contains).ToList();
        if (blockers.Count != 0) throw new DeskError("반영할 파일에 미커밋 변경이 있어요 · " + string.Join(", ", blockers));
        await Run(folders.Base, [.. MergeOptions, "--ff-only", verifiedHead]);
        return await Overview(root, repo);
    }
}
