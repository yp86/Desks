using System.Text;
using System.Text.RegularExpressions;
using static Desks.Git;

namespace Desks;

internal static partial class MergeGit
{
    private static async Task<JObject> VerifyConflict(string folder, JObject preview)
    {
        var side = await LiveSide(folder);
        if (!side.Flag("operation"))
            throw new DeskError("이 합치기의 충돌 상태를 찾을 수 없어요. 현재 작업 상태를 확인해 주세요.", "merge_not_active");
        if (side.Text("operation") != "MERGE_HEAD") Idle(side);
        if ((await Run(folder, ["rev-parse", "MERGE_HEAD"])).Trim() != preview.Child("base").Text("head"))
            throw new DeskError("다른 병합이 진행 중이에요. 그 병합을 마치거나 취소한 뒤 다시 확인해 주세요.");
        Head(side, preview.Child("tree"));
        return side;
    }

    private static async Task<Dictionary<string, JObject>> Unmerged(string folder)
    {
        var entries = new Dictionary<string, JObject>();
        foreach (var row in NullSeparated(await Run(folder, ["ls-files", "--unmerged", "-z"])))
        {
            int tab = row.IndexOf('\t');
            string name = FileNames.RequireValid(row[(tab + 1)..]);
            var parts = row[..tab].Split(' ');
            if (!entries.TryGetValue(name, out var entry)) entries[name] = entry = new();
            entry[parts[2]] = Obj(new { mode = parts[0], id = parts[1] });
        }
        return entries;
    }

    private static async Task<string?> SideText(string folder, JObject? entry)
    {
        if (entry.Text("mode") is not ("100644" or "100755")) return null;
        string id = entry.Str("id");
        if (long.Parse(await Run(folder, ["cat-file", "-s", id])) > TextLimit) return null;
        string text = await Run(folder, ["cat-file", "blob", id]);
        return text.Contains('\0') || text.Contains('\uFFFD') ? null : text;
    }

    public static async Task<JObject> Conflict(string root, JObject repo, JObject preview)
    {
        string tree = (await Locate(root, repo)).Tree;
        var state = await VerifyConflict(tree, preview);
        var conflicts = new JArray();
        foreach (var (path, stages) in await Unmerged(tree))
        {
            string? ours = await SideText(tree, stages.Child("2")), theirs = await SideText(tree, stages.Child("3"));
            string file = Path.Join(tree, path);
            string? result = null;
            if (ours != null && theirs != null && File.Exists(file))
            {
                var info = FileIdentity.Get(file);
                if (info.Regular && info.Links == 1 && info.Length <= TextLimit && info.At(file))
                    result = Encoding.UTF8.GetString(await File.ReadAllBytesAsync(file));
            }
            conflicts.Add(Obj(new { path, ours, theirs, result, editable = result != null,
                oursDeleted = !stages.Flag("2"), theirsDeleted = !stages.Flag("3") }));
        }
        var response = Obj(new { head = state["head"], conflicts, guard = state["token"] });
        if (conflicts.Count == 0)
        {
            response.Assign(state.Pick("stagedFiles", "indexDigest"));
            response["incomingFiles"] = new JArray(await ChangedFiles(tree, preview.Child("tree").Str("head") + "..." + preview.Child("base").Str("head")));
        }
        return response;
    }

    private static async Task ReplaceResolution(string tree, JObject row, string? text)
    {
        if (!row.Flag("editable") || text == null || Encoding.UTF8.GetByteCount(text) > TextLimit)
            throw new DeskError("편집 가능한 텍스트를 입력해 주세요.");
        if (Regex.IsMatch(text, @"^<{7,}(?: .*)?\r?$", RegexOptions.Multiline) && Regex.IsMatch(text, @"^>{7,}(?: .*)?\r?$", RegexOptions.Multiline))
            throw new DeskError("아직 충돌 표시가 남아 있어요. 합칠 내용을 확인해 주세요.");
        var file = Path.Combine(tree, FileNames.RequireValid(row.Text("path")));
        var dir = Path.GetDirectoryName(file)!;
        var info = FileIdentity.Get(file);
        if (!FileIdentity.Get(dir).At(dir) || !info.At(file) || !info.Regular || info.Links != 1) throw Stale();
        string temp = Path.Join(dir, ".desks-resolution-" + Uid());
        var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = File.GetUnixFileMode(file);
        try
        {
            await using (var stream = new FileStream(temp, options)) await stream.WriteAsync(Encoding.UTF8.GetBytes(text));
            var now = FileIdentity.Get(file);
            if (!now.At(file) || !now.Regular || now.Links != 1 || now.Stamp != info.Stamp || !FileIdentity.Get(dir).At(dir) ||
                Encoding.UTF8.GetString(await File.ReadAllBytesAsync(file)) != row.Text("result")) throw Stale();
            File.Move(temp, file, true);
        }
        finally { File.Delete(temp); }
    }

    public static async Task<JObject> Resolve(string root, JObject repo, JObject preview, JObject data)
    {
        var tree = (await Locate(root, repo)).Tree;
        var current = await Conflict(root, repo, preview);
        if (!data.Flag("guard") || data.Text("guard") != current.Text("guard")) throw Stale();
        string name = data.Str("path"), choice = data.Str("choice");
        var row = current.Rows("conflicts").FirstOrDefault(f => f.Text("path") == name) ?? throw Stale();
        if (choice == "delete" || choice == "ours" && row.Flag("oursDeleted") || choice == "theirs" && row.Flag("theirsDeleted"))
            await Run(tree, ["--literal-pathspecs", "rm", "--", name]);
        else
        {
            if (choice == "text") await ReplaceResolution(tree, row, data.Text("text"));
            else if (choice is "ours" or "theirs") await Run(tree, ["--literal-pathspecs", "checkout", "--" + choice, "--", name]);
            else throw new DeskError("사용할 충돌 해결 방법을 선택해 주세요.");
            await Run(tree, ["--literal-pathspecs", "add", "--", name]);
        }
        return await Conflict(root, repo, preview);
    }

    public static async Task<JObject> Finish(string root, JObject repo, JObject preview, string? guard, string? digest)
    {
        var tree = (await Locate(root, repo)).Tree;
        var state = await VerifyConflict(tree, preview);
        if (string.IsNullOrEmpty(guard) || guard != state.Text("token") || digest != state.Text("indexDigest")) throw Stale();
        if ((await Unmerged(tree)).Count != 0 || state.Rows("dirty").Any(entry => entry.Str("status").ElementAtOrDefault(1) != ' '))
            throw new DeskError("남은 충돌과 커밋되지 않은 파일을 확인해 주세요.");
        // Commit a private copy of the approved index. Staging new work in
        // another editor must not include it or discard it from the real index.
        string index = (await Run(tree, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).TrimEnd();
        string snapshot = Path.Join(Path.GetDirectoryName(index), "desks-merge-index-" + Uid());
        File.Copy(index, snapshot);
        try
        {
            if (Archive.Digest(await Run(tree, StagedDiff, index: snapshot)) != digest) throw Stale();
            await Run(tree, ["commit", "--no-edit"], index: snapshot);
        }
        finally { File.Delete(snapshot); }
        return await Finished(tree);
    }

    public static async Task Abort(string root, JObject repo, JObject preview, string? guard)
    {
        var tree = (await Locate(root, repo)).Tree;
        var state = await VerifyConflict(tree, preview);
        if (string.IsNullOrEmpty(guard) || guard != state.Text("token"))
            throw new DeskError("충돌 처리 중 외부에서 편집한 파일이 있어요. 편집 내용을 확인한 뒤 취소해 주세요.");
        await Run(tree, ["merge", "--abort"]);
    }
}
