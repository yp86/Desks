using System.Text;

namespace Desks;

internal static partial class Changes
{
    private static JObject Artifacts(JArray files, string note, int omitted)
    {
        note += " · 저장 목록의 본문 생략 " + files.Count(f => f.Text("diff") == Omitted) + "개";
        if (omitted > 0) return Obj(new { files, note = note + " · 변경 경로 생략 " + omitted + "개", omittedPathCount = omitted });
        return Obj(new { files, note });
    }

    // A direct project review can be the first run on a desk.
    public static async Task<JObject> ProjectReview(string folder, CancellationToken ct = default)
    {
        try
        {
            folder = FileIdentity.Get(folder).Actual;
            string commit = await Commit(folder, ct);
            var paths = await Paths(folder, commit, ct);
            var files = new JArray();
            int bytes = 0;
            foreach (string path in paths.Take(PathLimit))
            {
                ct.ThrowIfCancellationRequested();
                string diff = Omitted;
                if (!FileNames.IsPrivate(path) && bytes < TotalLimit && files.Count < PatchLimit)
                {
                    try
                    {
                        var patch = await Git.Bytes(folder, ["--literal-pathspecs", "diff", "--relative", "--no-ext-diff",
                            "--no-textconv", "--no-renames", commit, "--", path], timeout: 15000, ct: ct, limit: FileLimit);
                        if (patch.Length > 0) diff = Text(patch, FileLimit);
                        else
                        {
                            var added = await Current(folder, path, FileLimit, ct);
                            if (added is not (null or Omitted)) diff = "새 파일 " + path + "\n" + added;
                        }
                    }
                    catch (Exception) when (!ct.IsCancellationRequested) { }
                }
                int size = Encoding.UTF8.GetByteCount(diff);
                if (size > FileLimit || size > TotalLimit - bytes) diff = Omitted;
                else if (diff != Omitted) bytes += size;
                files.Add(Obj(new { path, diff }));
            }
            return Artifacts(files, $"프로젝트 읽기 전용 리뷰 · 기준 {commit.Clip(12)} · 변경 {paths.Length}개", paths.Length - files.Count);
        }
        catch (Exception) when (!ct.IsCancellationRequested)
        {
            return Obj(new { files = new JArray(), note = "Git 변경 목록을 확보하지 못했어요. 프로젝트 폴더의 소스 파일을 읽어 리뷰해 주세요." });
        }
    }

    public static string Material(JObject file, int limit = int.MaxValue)
    {
        string path = file.Str("path");
        if (FileNames.IsPrivate(path)) return Omitted;
        if (file.Text("diff") is string diff) return diff;
        string? before = file.Text("before"), after = file.Text("after");
        string header = "--- " + (before == null ? "/dev/null" : "a/" + path) + "\n+++ " + (after == null ? "/dev/null" : "b/" + path);
        if (before == Omitted && after == Omitted) return header + "\n# 변경 전후 내용: " + Omitted;
        if (before == Omitted || after == Omitted) return header + "\n# " + (before == Omitted ? "변경 전" : "변경 후") + " 내용: " + Omitted;
        string? hunks = LineDiff.Unified(before ?? "", after ?? "", 3, limit);
        if (hunks == null) return Omitted;
        return header + "\n" + (hunks != "" ? hunks : before == null ? "# 빈 파일을 새로 만들었어요." :
            after == null ? "# 빈 파일을 삭제했어요." : "# 줄 단위 변경이 없어요.");
    }
}
