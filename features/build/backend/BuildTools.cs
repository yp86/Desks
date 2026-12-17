using System.Text;
using System.Text.RegularExpressions;
using static Desks.WorkspaceFiles;

namespace Desks;

internal sealed partial class BuildRunner
{
    private readonly Dictionary<string, string> fullReads = [];

    private static int Position(JObject args, string key = "offset", int initial = 0) =>
        args.Int(key, args.ContainsKey(key) ? -1 : initial);

    private static JObject Page(string text, int offset, int limit = 6000)
    {
        if (offset < 0 || offset > text.Length || limit < 1) throw new DeskError("읽을 범위를 확인해 주세요.");
        int end = Math.Min(text.Length, offset + Math.Min(limit, 6000));
        return Obj(new { text = text[offset..end], offset, next = end < text.Length ? end : (int?)null, length = text.Length });
    }

    private static JObject Page(string text, JObject args) => Page(text, Position(args), Position(args, "limit", 6000));

    private async Task<JObject> ReadFile(string path)
    {
        FileNames.RequireValid(path);
        if (FileNames.IsPrivate(path)) throw new DeskError("비공개 파일이에요.");
        var state = source.Child(path);
        if (!state.Flag("stored")) throw new DeskError("고정 본문이 없어요.");
        var bytes = await Blob(dir, state, ct);
        var hash = state.Str("hash");
        return Decode(bytes) is { } text ? Obj(new { path, hash, text }) : Obj(new { path, hash, binary = true, size = bytes.Length });
    }

    private ToolSet Tools()
    {
        var tools = new ToolSet();
        ReferenceTools.Register(tools, store, folders, notebooks, ct);
        var str = ToolSet.Str;
        var offset = ToolSet.Int;
        var limit = ToolSet.Int;
        var path = ToolSet.Str;
        tools.Sync("index", planning ?
            "자료와 보관한 파일 목록. unavailable=true는 존재하지만 보관하지 못한 경로, deleted=true는 Git 색인에 남은 삭제 경로입니다. 각 목록은 next를 offset으로 넘겨 32개씩 조회하세요." :
            "이번 단위의 자료와 파일 목록", planning ? new { unavailable = ToolSet.Bool, deleted = ToolSet.Bool, offset } : new { }, [], ListFiles);
        if (references.Count != 0) tools.Sync("reference", "참고한 공책 결과를 나눠 읽습니다. 첫 항목은 선택한 결과이며 이후 항목은 그 결과가 검토한 자료입니다.",
            new { id = str, offset, limit }, ["id"], args =>
            {
                if (!references.Any(item => item.Text("id") == args.Text("id"))) throw new DeskError("이번 작업의 참고 자료를 선택해 주세요.");
                return Page(store.GetEntry(args.Text("id")).Require("이번 작업의 참고 자료를 선택해 주세요.").Str("text"), args);
            });
        if (s.Child("design") is { } design && design.Flag("text"))
            tools.Sync("design", "채택한 설계 원문(text), 결정(decisions), 답변(answers)을 읽습니다. next를 offset으로 넘겨 이어 읽으세요.",
                new { section = new { type = "string", @enum = new[] { "text", "decisions", "answers" } }, offset, limit }, [], args =>
                {
                    string section = args.Str("section", "text");
                    var data = Obj(design);
                    data.Remove("text"); data.Remove("decisions"); data.Remove("answers");
                    data["section"] = section;
                    return data.Assign(Page(section == "text" ? design.Str("text") : Json(design.ArrayOf(section)), args));
                });
        tools.Add("read", "UTF-8 파일의 문자 범위 읽기. next로 이어 읽어요.", new { path, offset, limit }, ["path"], async args =>
        {
            var file = await ReadFile(args.Str("path"));
            if (file.Flag("binary")) return file;
            var slice = Page(file.Str("text"), args);
            if (slice.Int("offset") == 0 && slice["next"].Missing()) fullReads[file.Str("path")] = file.Str("hash");
            return file.Pick("path", "hash").Assign(slice);
        });
        tools.Add("search", "고정 파일 안에서 문자열 위치와 주변 내용을 찾습니다.", new { path, query = str, offset }, ["path", "query"], async args =>
        {
            var file = await ReadFile(args.Str("path"));
            string text = file.Str("text"), query = args.Str("query");
            int start = Position(args);
            if (file.Flag("binary") || query.Length == 0 || start < 0) throw new DeskError("검색할 UTF-8 파일과 문자열을 확인해 주세요.");
            int index = text.IndexOf(query, Math.Min(start, text.Length), StringComparison.Ordinal);
            return index < 0 ? Obj(new { found = false }) :
                Obj(new { found = true, index, line = text[..index].Count(c => c == '\n') + 1 }).Assign(Page(text, Math.Max(0, index - 120), 600));
        });
        if (planning) return tools;
        if (stage == "implement" && s.Flag("merges"))
            tools.Add("merge", "외부 편집 이전, 작업 중 내용, 현재 원본을 문자 범위로 비교", new { path, offset }, ["path"], Merge);
        if (version != null)
            tools.Add("diff", "제출 비교. from에 parent, baseline 또는 external(외부 편집 반영 후 원본)을 지정하세요.",
                new { path, from = str, offset }, ["path"], Diff);
        if (stage == "implement")
            tools.Add("edit", "이전 해시를 확인하고 작업본 파일 편집. 새 파일의 이전 해시는 빈 문자열입니다.",
                new { path, before = str, text = str, oldText = str, remove = ToolSet.Bool }, ["path", "before"], Edit);
        else tools.Add("inspect", "고정 파일의 지정 줄 읽기. 기준 문구와 충돌하는 규칙의 근거는 rule에 그 줄의 원문을 지정하세요.",
            new { criterion = str, path, line = ToolSet.Int, rule = str }, ["criterion", "path", "line"], Inspect);
        if (a.Text("provider") != "claude" || s.Flag("claudeCommands") || stage == "implement")
        {
            tools.Add("check", "현재 기준에 등록된 명령을 새 실행 사본에서 확인", new { criterion = str }, ["criterion"], args =>
            {
                var c = unit.Rows("criteria").FirstOrDefault(c => Equal(c["id"], args["criterion"]) && c.Text("method") == "command")
                    .Require("등록된 실행 기준을 선택해 주세요.");
                return Command(c.ArrayOf("argv"), c);
            });
            tools.Add("explore", "별도 실행 사본에서 재현 조건 확인", new { argv = new { type = "array", items = str } }, ["argv"],
                args => Command(args.ArrayOf("argv"), null));
        }
        return tools;
    }

    private JObject ListFiles(JObject args)
    {
        if (planning && (args.Flag("unavailable") || args.Flag("deleted")))
        {
            if (args.Flag("unavailable") && args.Flag("deleted")) throw new DeskError("보관할 수 없는 파일과 삭제된 파일 중 한 목록을 선택해 주세요.");
            var list = args.Flag("deleted") ? deleted : unavailable;
            int start = Position(args);
            if (start < 0 || start > list.Count) throw new DeskError("목록의 시작 위치를 확인해 주세요.");
            var paths = list.Skip(start).Take(32).ToArray();
            int end = start + paths.Length;
            return Obj(new { paths, count = list.Count, next = end < list.Count ? end : (int?)null });
        }
        return Obj(new { paths = Paths(source).Where(n => !planning || source[n].Flag("stored")), design = ctx.Flag("reference") ? "design" : null,
            references, changed = ctx.Child("reviewScope")?["changedPaths"] ?? new JArray(protectedPaths), issues = s["issues"] })
            .Assign(ctx.Pick("reviewScope"));
    }

    private async Task<JObject> Merge(JObject args)
    {
        string path = FileNames.RequireValid(args.Text("path"));
        var layer = Get(s.Child("merges").Str(path));
        var prior = Get(layer.Str("expected"));
        async Task<JObject?> Content(JToken? f) => f.Flag("stored") && Decode(await Blob(dir, f, ct)) is { } text ?
            Page(text, Math.Min(Position(args), text.Length)) : null;
        return Obj(new { @base = await Content(prior.Child("files")?[path]),
            working = await Content(layer.Child("working").Child("files")?[path]), current = await Content(ExpectedFiles[path]),
            hash = ExpectedFiles[path].Text("hash") });
    }

    private async Task<JObject> Diff(JObject args)
    {
        string path = FileNames.RequireValid(args.Text("path"));
        var prior = args.Text("from") == "external" ? Get(version.Str("previous")) :
            args.Text("from") == "baseline" || !version.Flag("parent") ? baseline : Get(version.Str("parent"));
        var before = prior.Child("files")?[path] ?? BaselineFiles[path];
        var after = version.Child("files")?[path];
        async Task<string> Content(JToken? file) => file.Flag("stored") ? Encoding.UTF8.GetString(await Blob(dir, file, ct)) : "";
        var slice = Page(LineDiff.Unified(await Content(before), await Content(after)) ?? "", Position(args));
        return Obj(new { path, before, after, diff = slice["text"], next = slice["next"] });
    }

    private async Task<JObject> Edit(JObject args)
    {
        string path = FileNames.RequireValid(args.Text("path"));
        var state = source[path];
        if (state.Str("hash") != args.Text("before") || Truth(ExpectedFiles[path]) && !ExpectedFiles[path].Flag("stored"))
            throw new DeskError("작업본 파일을 다시 읽어 주세요.");
        bool remove = args.Flag("remove");
        if (!remove && args.Text("text") == null) throw new DeskError("새 파일 내용이 필요해요.");
        string text = args.Str("text");
        if (Truth(state) && !remove)
        {
            var original = (await ReadFile(path)).Text("text") ?? throw new DeskError("UTF-8 텍스트만 편집할 수 있어요.");
            bool uniform = original.Contains("\r\n") && !Regex.IsMatch(original, "(?<!\\r)\\n");
            if (uniform) text = Regex.Replace(text, "\\r?\\n", "\r\n");
            if (args.ContainsKey("oldText"))
            {
                string old = args.Str("oldText");
                if (uniform) old = Regex.Replace(old, "\\r?\\n", "\r\n");
                int start = original.IndexOf(old, StringComparison.Ordinal);
                if (old.Length == 0 || start < 0 || original.LastIndexOf(old, StringComparison.Ordinal) != start)
                    throw new DeskError("한 곳만 일치하는 원문을 지정해 주세요.");
                text = original[..start] + text + original[(start + old.Length)..];
            }
            else if (fullReads.GetValueOrDefault(path) != args.Text("before") || original.Contains("\r\n") && !uniform)
                throw new DeskError("전체 교체 전에 작은 파일을 전부 읽거나 oldText로 부분 수정해 주세요.");
            if (original.StartsWith('\uFEFF') && !text.StartsWith('\uFEFF')) text = "\uFEFF" + text;
        }
        if (!remove && Encoding.UTF8.GetByteCount(text) > Archive.FileLimit) throw new DeskError("파일 본문은 1 MiB까지예요.");
        await WriteWork(work, path, remove ? null : Encoding.UTF8.GetBytes(text), ct);
        source = (await Capture(work, dir, ct)).Child("files")!;
        if (!remove && !source[path].Flag("stored")) throw new DeskError("Git이 관리하는 작업 경로만 제출할 수 있어요.");
        return Obj(new { path }).Assign(source.Child(path)?.Pick("hash") ?? new());
    }

    private async Task<JObject> Inspect(JObject args)
    {
        string path = args.Str("path"), criterion = args.Str("criterion");
        var c = unit.Rows("criteria").FirstOrDefault(c => c.Text("id") == criterion);
        bool rule = args.ContainsKey("rule");
        if (c == null || !rule && (c.Text("method") != "inspect" || c.Flag("inputs") && !c.Strings("inputs").Contains("*") && !c.Strings("inputs").Contains(path)))
            throw new DeskError("읽기 기준의 지정 파일을 확인해 주세요.");
        var f = await ReadFile(path);
        int line = args.Int("line");
        if (f.Text("text") is not { } text) throw new DeskError("읽을 줄 위치를 확인해 주세요.");
        var lines = Regex.Split(text, "\\r?\\n");
        if (line < 1 || line > lines.Length) throw new DeskError("읽을 줄 위치를 확인해 주세요.");
        var excerpt = lines.Skip(line - 1).Take(30).ToArray();
        string actual = args.Str("rule").Trim();
        if (rule && (actual.Length == 0 || actual != lines[line - 1].Trim())) throw new DeskError(Message("규칙을 확인한 줄의 원문을 적어 주세요."));
        var e = Obj(new { criterion, method = "inspect", provider = a["provider"], attempt = a["id"], version = s["version"], input = s["input"],
            path, line, hash = f["hash"], pass = !rule && (!c.Flag("contains") || string.Join('\n', excerpt).Contains(c.Str("contains"))),
            proof = Uid(), role = "reviewer" });
        if (rule) e["rule"] = Verification.Mask(actual);
        e["recordId"] = Save("verification", e);
        evidence.Add(e);
        return e.Pick("proof", "path", "line", "rule").Assign(new { lines = excerpt });
    }
}
