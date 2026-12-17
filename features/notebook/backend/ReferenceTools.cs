namespace Desks;

internal static class ReferenceTools
{
    private static int Offset(JObject data)
    {
        int offset = data.Int("offset", data.ContainsKey("offset") ? -1 : 0);
        return offset >= 0 ? offset : throw new DeskError("시작 위치를 확인해 주세요.");
    }

    public static void Register(ToolSet tools, Store store, List<JObject> folders, List<JObject> refs, CancellationToken ct)
    {
        if (refs.Count > 0) Books(tools, () => new JArray(refs), store.ListReferenceEntries, store.ReadReferenceEntry);
        Folders(tools, folders, ct);
    }

    public static void Books(ToolSet tools, Func<JArray> grants,
        Func<JArray, JObject, JObject> list, Func<JArray, JObject, JObject> read)
    {
        var offset = new { type = "integer", minimum = 0 };
        tools.Sync("notebook_list", "refId를 생략하면 이 실행의 참조 목록을, 지정하면 고정된 시점까지의 기록을 조회합니다.",
            new { refId = ToolSet.Str, offset }, [], args => list(grants(), args));
        tools.Sync("notebook_read", "참조 범위의 기록 하나를 8,000자씩 읽습니다. next는 다음 offset입니다.",
            new { refId = ToolSet.Str, entryId = ToolSet.Str, offset }, ["refId", "entryId"], args => read(grants(), args));
    }

    public static void Folders(ToolSet tools, List<JObject> folders, CancellationToken ct)
    {
        var offset = new { type = "integer", minimum = 0 };
        if (folders.Count == 0) return;
        string Root(JObject args) => folders.Find(f => f.Text("name") == args.Text("folder")).Text("path")
            ?? throw new DeskError("이 프로젝트에 등록한 참고 폴더 이름을 선택해 주세요.");
        var folder = new { type = "string", description = "등록한 참고 폴더 이름" };
        var path = new { type = "string", description = "참고 폴더 기준 상대 경로. 폴더 구분은 /" };
        tools.Sync("reference_list", "참고 폴더의 한 디렉터리를 읽습니다. 다음 페이지는 next를 offset에 넣으세요.",
            new { folder, path, offset }, ["folder"], args =>
            {
                int start = Offset(args);
                var entries = References.Entries(Root(args), args.Str("path")).Skip(start).Take(101).ToArray();
                return Obj(new { entries = entries.Take(100).Select(e => new { path = e.Path, type = e.Type }),
                    next = entries.Length > 100 ? start + 100 : (int?)null });
            });
        tools.Add("reference_read", "8 MiB 이하의 코드, 텍스트, 텍스트 추출 가능한 PDF를 읽습니다. next를 offset에 넣어 이어 읽으세요.",
            new { folder, path, offset }, ["folder", "path"], async args =>
            {
                int start = Offset(args);
                byte[] bytes = await References.Read(Root(args), args.Str("path"), ct: ct);
                var text = bytes.AsSpan().StartsWith("%PDF-"u8) ? await AttachmentContent.Pdf(bytes) : References.Decode(bytes);
                if (text == null) throw new DeskError("이 파일은 텍스트 본문을 읽을 수 없어요.");
                start = Math.Min(text.Length, start);
                int end = Math.Min(text.Length, start + 8000);
                return Obj(new { path = args["path"], text = text[start..end], next = end < text.Length ? end : (int?)null });
            });
        tools.Add("reference_search", "1 MiB 이하 텍스트 파일에서 문자열을 찾아 상대 경로와 줄 번호를 반환합니다. skipped는 읽지 못한 항목 수이며, truncated이면 path에 하위 폴더를 지정해 범위를 좁히세요.",
            new { folder, path, query = new { type = "string", minLength = 1 } }, ["folder", "query"],
            args => Search(Root(args), args.Str("path"), args.Str("query"), ct));
    }

    internal static async Task<JObject> Search(string root, string start, string query, CancellationToken ct)
    {
        if (query.Length == 0) throw new DeskError("찾을 문자열을 입력해 주세요.");
        var pending = new Stack<string>();
        pending.Push(start);
        int inspected = 0, bytesRead = 0, skipped = 0;
        const int budget = 16 * 1024 * 1024;
        var matches = new JArray();
        JObject Result(bool truncated) => Obj(new { matches, skipped, truncated });
        while (pending.TryPop(out string? dir))
        {
            try
            {
                foreach (var entry in References.Entries(root, dir))
                {
                    ct.ThrowIfCancellationRequested();
                    if (++inspected > 2000 || bytesRead >= budget) return Result(true);
                    if (entry.Type == "directory") { pending.Push(entry.Path); continue; }
                    byte[] bytes;
                    try { bytes = await References.Read(root, entry.Path, Math.Min(1024 * 1024, budget - bytesRead), ct); }
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException) { skipped++; continue; }
                    bytesRead += bytes.Length;
                    string? text = References.Decode(bytes);
                    if (text == null) { skipped++; continue; }
                    int line = 0;
                    foreach (var row in text.Split('\n'))
                    {
                        line++;
                        int at = row.IndexOf(query, StringComparison.Ordinal);
                        if (at < 0) continue;
                        matches.Add(Obj(new { path = entry.Path, line, text = row[Math.Max(0, at - 100)..Math.Min(at + 300, row.Length)].TrimEnd() }));
                        if (matches.Count == 40) return Result(true);
                    }
                }
            }
            catch (Exception e) when (dir != start && e is IOException or UnauthorizedAccessException or ArgumentException) { skipped++; }
        }
        return Result(false);
    }
}
