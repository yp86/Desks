using System.Text;
using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class Server
{
    private async Task<JObject> BuildDetail(JObject query, CancellationToken ct)
    {
        string run = query.Str("runId"), desk = query.Str("deskId");
        if (query.Text("evidenceUnit") is { } unit)
            return store.BuildEvidence(run, desk, int.TryParse(unit, out var n) ? n : -1);
        var detail = store.BuildDetail(run, desk, query.Text("id"));
        var body = detail.Child("body") ?? new JObject();
        Task<byte[]> Content(JToken? file) => Blob(store.BuildDir, file, ct);
        if (query.ContainsKey("mergePreview"))
        {
            if (detail.Text("kind") != "mergeChoice") throw new DeskError("현재 병합 제안을 선택해 주세요.");
            var before = body["before"];
            var after = body["after"];
            var a = before.Flag("stored") ? await Content(before) : Array.Empty<byte>();
            var b = after.Flag("stored") ? await Content(after) : Array.Empty<byte>();
            string? diff = a.Contains((byte)0) || b.Contains((byte)0) ? "바이너리 변경" : LineDiff.Unified(Encoding.UTF8.GetString(a), Encoding.UTF8.GetString(b));
            return Obj(new { name = body["path"], reason = body["reason"], before = before.Text("hash"), after = after.Text("hash"), diff });
        }
        if (query.Text("compare") is { } mode)
        {
            if (detail.Text("kind") != "version") throw new DeskError("비교할 제출 판본을 선택해 주세요.");
            return await Compare(body, mode, query.Text("path"), run, desk, ct);
        }
        if (query.Text("path") is { } path)
        {
            string name = FileNames.RequireValid(path);
            if (body.Child("files") is not { } files || !files.ContainsKey(name)) throw new DeskError("이 판본의 파일을 선택해 주세요.");
            return Obj(new { name, encoding = "base64", content = Convert.ToBase64String(await Content(files[name])) });
        }
        return detail;
    }

    private async Task<JObject> Compare(JObject version, string mode, string? name, string run, string desk, CancellationToken ct)
    {
        const string invalid = "제출 판본의 경로를 선택해 주세요.";
        JObject Archived(string key) => store.BuildDetail(run, desk, version.Text(key)).Child("body").Child("files")!;
        var before = version.Child("files")!;
        var current = before;
        var paths = version.Strings("paths").ToList();
        if (name != null && !paths.Contains(FileNames.RequireValid(name))) throw new DeskError(invalid);
        switch (mode)
        {
            case "proposal":
                if (name == null || !version.Strings("uncertainPaths").Contains(name) ||
                    version.Child("writerProposals").Child(name) is not { } proposal) throw new DeskError(invalid);
                before = new JObject { [name] = proposal["before"] };
                current = new JObject { [name] = proposal["after"] };
                break;
            case "writer":
                before = version.Child("writerBefore").Require(invalid);
                if (name != null && !before.ContainsKey(name)) throw new DeskError(invalid);
                paths = Paths(before).ToList();
                break;
            case "current": current = await Current(store.RunFolder(run), name == null ? paths : [name], name != null, ct); break;
            case "parent" when version.Flag("parent"): before = Archived("baseline").With(Archived("parent")); break;
            case "external": before = Archived("previous"); break;
            case "parent" or "baseline": before = Archived("baseline"); break;
            default: throw new DeskError("비교할 기준을 선택해 주세요.");
        }
        if (name == null) return Obj(new { paths = paths.Select(path => new
        {
            path, changed = before[path].Text("hash") != current[path].Text("hash") || Truth(before[path]) != Truth(current[path])
        }), comparedAt = Now() });
        var a = before.Child(name);
        var b = current.Child(name);
        var result = new JObject();
        if (a?.Text("hash") is { } first) result["before"] = first;
        if (b?.Text("hash") is { } last) result["after"] = last;
        JObject Description(string message) => result.Assign(new { diff = Messages.Format(Language, message) });
        if (mode == "current" && b != null && b["bytes"].Missing()) return Description("현재 열 수 없음");
        async Task<byte[]?> Content(JObject? file) => file.Flag("stored") ? await Blob(store.BuildDir, file, ct) : null;
        byte[]? left = await Content(a), right = mode == "current" ? (byte[]?)b?["bytes"] : await Content(b);
        if (mode is "writer" or "proposal")
        {
            if (a != null && left == null || b != null && right == null) return Description("현재 열 수 없음");
            if (left != null && Decode(left) == null || right != null && Decode(right) == null) return Description("바이너리 파일");
            if (left == null && right?.Length == 0) return Description("빈 파일을 추가했어요.");
            if (right == null && left?.Length == 0) return Description("빈 파일을 삭제했어요.");
        }
        result["diff"] = left?.Contains((byte)0) == true || right?.Contains((byte)0) == true ? "바이너리 파일" :
            LineDiff.Unified(Encoding.UTF8.GetString(left ?? []), Encoding.UTF8.GetString(right ?? []));
        return result;
    }
}
