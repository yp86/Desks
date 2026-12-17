using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    private const string VisibleRecords = """
        FROM entries e JOIN runs r ON r.id=e.runId AND r.deskId=e.deskId
        JOIN entries finish ON finish.id=r.resultEntryId AND finish.deskId=e.deskId
        LEFT JOIN supplements s ON s.entryId=e.id
        WHERE e.deskId=? AND finish.seq<=? AND e.seq<=finish.seq AND r.status IN ('completed','question')
          AND (e.kind IN ('request','answer','question','result') OR
            (e.kind='supplement' AND (s.status IN ('attached','delivered') OR (s.id IS NULL AND r.purpose='agreedBuild'))))
        """;
    private const string NotWithdrawn = "NOT EXISTS (SELECT 1 FROM supplements s WHERE s.entryId=n.requestEntryId AND s.status='withdrawn')";
    private const string OutsideReference = "이 참조의 고정 범위에서 읽을 수 없는 기록이에요.";

    internal static List<JObject> LocalReferences(JObject run, List<JObject> inputs, Func<string, JObject?> find)
    {
        var refs = new Dictionary<string, JObject>();
        void Add(string? id, long cutoff)
        {
            if (string.IsNullOrEmpty(id) || refs.ContainsKey(id)) return;
            var entry = find(id);
            if (entry == null || entry.Text("deskId") != run.Text("deskId") || entry.Long("seq") > cutoff || !entry.Flag("text")) return;
            refs[id] = Obj(new { refId = id, entryId = id, label = entry.Str("author") + " / " + entry.Str("kind"), localEntry = entry });
        }
        var request = inputs.Find(e => e.Text("runId") == run.Text("id") && e.Text("kind") is "request" or "answer");
        Add(run.Text("refId"), Math.Min(run.Long("throughSeq", long.MaxValue), request.Long("seq", long.MaxValue) - 1));
        foreach (var e in inputs)
            foreach (string id in ReferencedIds(e.Str("text"))) Add(id, e.Long("seq") - 1);
        return refs.Values.ToList();
    }

    internal static IEnumerable<string> ReferencedIds(string text) => Regex.Matches(text,
        @"(?i)(?:참고할 공책 기록|Referenced notebook entry)\s*[:：]\s*(?:\[[^\]\n]+?/\s*(?:result|question)\s*/\s*|<)?([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})(?![\da-f-])")
        .Select(m => m.Groups[1].Value);

    private (string Text, JArray Files) RenderReference(JObject reference, string id)
    {
        var record = One($"SELECT e.id,e.runId,e.kind,e.author,e.createdAt,e.text,e.artifacts {VisibleRecords} AND e.id=?",
            reference["deskId"], reference["throughSeq"], id).Require(OutsideReference);
        record["artifacts"] = TryParse(record.Text("artifacts"));
        var ctx = ParseObject(reference.Str("context"));
        if (id == reference.Text("entryId") && ctx.Flag("acceptedStepId") &&
            One("SELECT text FROM designSteps WHERE id=? AND runId=?", ctx["acceptedStepId"], record["runId"]) is { } accepted)
            record["text"] = accepted["text"];
        ctx["task"] = ctx.Pick("folder", "goal", "alias").Assign(new { name = ctx.Text("label") });
        return (NotebookMarkdown.RenderEntry(record, ctx), new JArray(record.Child("artifacts").Rows("files").Select(f => f["path"])));
    }

    public List<JObject> NotebookReferencesFor(JObject run, JArray entryIds) => Read(() =>
    {
        string ids = Json(entryIds.Values<string>().Where(s => !string.IsNullOrEmpty(s)).Distinct());
        var rows = All($"""
            SELECT {ReferenceFields},n.context {ReferenceJoin} JOIN json_each(?) input ON input.value=n.requestEntryId
            WHERE n.ownerDeskId=? AND {NotWithdrawn} ORDER BY input.key,n.rowid
            """, ids, run["deskId"]);
        foreach (var row in rows)
        {
            if (row.Flag("unavailable")) row.Assign(new { unavailable = true, body = "", files = new JArray() });
            else
            {
                var context = ParseObject(row.Str("context"));
                var (text, files) = row.Text("entryId") is { } entry ? RenderReference(row, entry) : ("", new JArray());
                row.Assign(context.Pick("label", "goal", "folder", "alias", "createdAt")).Assign(new { body = text.Clip(16000), files, unavailable = false });
            }
            row.Remove("context");
        }
        if (run.Text("purpose") == "agreedBuild")
        {
            var inputs = All("""
                SELECT e.id,e.seq,e.kind,e.text,e.runId FROM entries e JOIN json_each(?) ids ON e.id=ids.value
                WHERE e.deskId=? AND e.author='user' AND NOT EXISTS
                  (SELECT 1 FROM supplements s WHERE s.entryId=e.id AND s.status='withdrawn') ORDER BY e.seq
                """, ids, run["deskId"]);
            rows.AddRange(LocalReferences(run, inputs, id => One("""
                SELECT e.id,e.deskId,e.seq,e.kind,e.author,e.createdAt,e.text FROM entries e
                LEFT JOIN supplements s ON s.entryId=e.id WHERE e.deskId=? AND e.id=? AND
                (e.kind IN ('question','result','request','answer','error') OR
                  (e.kind='supplement' AND (s.id IS NULL OR s.status IN ('attached','delivered'))))
                """, run["deskId"], id)));
        }
        return rows;
    });

    private JObject Permitted(JArray refs, string? id)
    {
        if (id == null || !refs.Any(r => r.Text("refId") == id && !r.Flag("unavailable")))
            throw new DeskError("이 실행에서 지정한 공책 참조를 선택해 주세요.");
        return One($"SELECT {ReferenceFields},n.context {ReferenceJoin} WHERE n.refId=? AND target.id IS NOT NULL AND {NotWithdrawn}", id)
            .Require("참조 공책을 현재 열 수 없어요.");
    }

    private static long Offset(JObject data)
    {
        long value = data.ContainsKey("offset") ? data.Long("offset", -1) : 0;
        return value is >= 0 and <= 9007199254740991 ? value : throw new DeskError("올바른 시작 위치를 입력해 주세요.");
    }

    public JObject ListReferenceEntries(JArray refs, JObject data) => Read(() =>
    {
        long offset = Offset(data);
        if (!data.ContainsKey("refId"))
        {
            var local = refs.OfType<JObject>().Where(r => r.Flag("localEntry")).DistinctBy(r => r.Text("refId")).ToList();
            var ids = refs.Where(r => !r.Flag("localEntry")).Select(r => r.Text("refId")).Distinct().ToList();
            var rows = local.Skip((int)Math.Min(offset, local.Count)).Take(51)
                .Select(r => r.Pick("refId", "entryId", "label").Assign(new { unavailable = false })).ToList();
            if (ids.Count > 0 && rows.Count < 51)
                rows.AddRange(All($"""
                    SELECT n.refId,n.entryId,json_extract(n.context,'$.label') label,target.id IS NULL AS unavailable {ReferenceJoin}
                    JOIN json_each(?) allowed ON allowed.value=n.refId WHERE {NotWithdrawn}
                    ORDER BY allowed.key LIMIT ? OFFSET ?
                    """, Json(ids), 51 - rows.Count, Math.Max(0, offset - local.Count)));
            foreach (var row in rows) row["unavailable"] = row.Flag("unavailable");
            return Obj(new { references = rows.Take(50), next = rows.Count > 50 ? (long?)offset + 50 : null });
        }
        string? id = data.Text("refId");
        if (refs.FirstOrDefault(r => r.Text("refId") == id).Child("localEntry") is { } entry)
        {
            var rows = new JArray();
            if (offset == 0) rows.Add(entry.Pick("id", "kind", "author", "createdAt").Assign(new { summary = entry.Str("text").Clip(160) }));
            return Obj(new { entries = rows, next = (long?)null });
        }
        var reference = Permitted(refs, id);
        var entries = All($"SELECT e.id,e.kind,e.author,e.createdAt,substr(e.text,1,160) summary {VisibleRecords} ORDER BY e.seq LIMIT 51 OFFSET ?",
            reference["deskId"], reference["throughSeq"], offset);
        return Obj(new { entries = entries.Take(50), next = entries.Count > 50 ? (long?)offset + 50 : null });
    });

    public JObject ReadReferenceEntry(JArray refs, JObject data) => Read(() =>
    {
        long offset = Offset(data);
        string? id = data.Text("refId");
        string entryId = data.Text("entryId") ?? throw new DeskError("읽을 기록을 선택해 주세요.");
        var local = refs.FirstOrDefault(r => r.Text("refId") == id).Child("localEntry");
        if (local != null && local.Text("id") != entryId) throw new DeskError(OutsideReference);
        string body = local?.Str("text") ?? RenderReference(Permitted(refs, id), entryId).Text;
        string text = offset >= body.Length ? "" : body[(int)offset..(int)Math.Min(body.Length, offset + 8000)];
        return Obj(new { entryId, text, next = offset + 8000 < body.Length ? (long?)offset + 8000 : null });
    });
}
