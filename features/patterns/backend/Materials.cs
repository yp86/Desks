namespace Desks;

internal sealed partial class Store
{
    private long Tick()
    {
        long next = Clock() + 1;
        if (Exec("UPDATE sqlite_sequence SET seq=? WHERE name='entries'", next) == 0)
            Exec("INSERT INTO sqlite_sequence(name,seq) VALUES('entries',?)", next);
        return next;
    }

    public bool ReleaseWorkPatternMaterials(JObject data) =>
        Exec("DELETE FROM workPatternSnapshots WHERE projectId=? AND cutoffSeq=?", data["projectId"], data["cutoffSeq"]) != 0;

    // Only exact application sentences identify old handoffs. A user's edit, even
    // indentation, must remain their own evidence. Newer entries store the source.
    private static readonly (string Action, string Source)[] HandoffSources =
    [
        ("review", "공책의 대상 결과를 원래 지시와 참고 자료에 비추어 리뷰해 주세요."),
        ("implement", "공책의 설계안과 리뷰 내용을 바탕으로 구현하고 변경 내용과 검증 결과를 남겨 주세요."),
        ("independentReview", "원래 지시와 참고 자료를 기준으로, 이전 리뷰 의견 없이 대상 결과를 새로 검토해 주세요.")
    ];

    public JObject WorkPatternMaterials(JObject data) => Tx(() =>
    {
        string projectId = data.Str("projectId");
        Project(projectId);
        bool freeze = !data.ContainsKey("cutoffSeq");
        long cutoff = freeze ? Tick() : data.Long("cutoffSeq", -1);
        if (!freeze && One("SELECT body FROM workPatternSnapshots WHERE projectId=? AND cutoffSeq=?", projectId, cutoff).Text("body") is { } saved)
            return ParseObject(saved);
        if (cutoff < 0 || cutoff > Clock()) throw new DeskError("분석 시점을 확인해 주세요.");
        var phrases = new Dictionary<string, string>();
        var defaults = new HashSet<string>();
        foreach (string language in new[] { "ko", "en" })
        {
            foreach (var (action, source) in HandoffSources) phrases[Messages.Format(language, source)] = action;
            foreach (string source in new[] { "첨부 자료를 확인해 주세요.", "선택한 대상을 검토해 주세요." }) defaults.Add(Messages.Format(language, source));
        }
        static JObject Zero() => Obj(new { review = 0, implement = 0, independentReview = 0 });
        var requested = Zero();
        var toOther = Zero();
        int general = 0, unidentified = 0;
        var rows = All($"""
            SELECT e.seq,e.id,e.deskId,e.kind,e.text,e.createdAt,e.inputOrigin,e.inputAction,e.runId,
              r.requestId,r.provider,r.purpose,r.refId,r.independentReview,s.status supplementStatus,s.withdrawnSeq
            FROM entries e JOIN tasks t ON t.id=e.deskId LEFT JOIN runs r ON r.id=e.runId LEFT JOIN supplements s ON s.entryId=e.id
            WHERE t.projectId=? AND {OrdinaryTask} AND e.author='user' AND e.kind IN ('request','answer','supplement') AND e.seq<=?
            ORDER BY e.seq
            """, projectId, cutoff);
        var books = new Dictionary<string, JObject>();
        var evidenceIds = new List<string>();
        var contextOnlyIds = new HashSet<string>();
        JObject Book(string deskId)
        {
            if (books.TryGetValue(deskId, out var book)) return book;
            var task = One("SELECT name,done FROM tasks WHERE id=?", deskId);
            return books[deskId] = Obj(new { deskId, name = task.Text("name"), done = task.Flag("done"), items = new JArray(), handoffs = new JArray() });
        }
        foreach (var row in rows)
        {
            string requestId = row.Str("requestId"), desk = row.Str("deskId"), text = row.Str("text");
            bool request = row.Text("kind") == "request";
            if (request && requestId.StartsWith("follow:", StringComparison.Ordinal) ||
                row.Text("supplementStatus") == "withdrawn" && (row["withdrawnSeq"].Missing() || row.Long("withdrawnSeq") < cutoff)) continue;
            bool intake = request && requestId.StartsWith(IntakePrefix, StringComparison.Ordinal);
            bool stored = !row["inputOrigin"].Missing(), original = request && !intake;
            string? action = original ? stored ? row.Text("inputAction") : phrases.GetValueOrDefault(text) : null;
            if (!stored && action is "review" or "independentReview") action = row.Flag("independentReview") ? "independentReview" : "review";
            string? level = null;
            var reference = row.Flag("refId") ? One("SELECT id,deskId,kind,author,text FROM entries WHERE id=?", row["refId"]) : null;
            if (action != null && (stored || row.Flag("refId")))
            {
                bool same = reference.Text("deskId") == desk;
                if (same && reference.Text("author") == row.Text("provider") && reference.Text("kind") is "result" or "error")
                {
                    general++;
                    level = "general";
                }
                else
                {
                    requested[action] = requested.Int(action) + 1;
                    level = "requested";
                    if (same && reference.Text("kind") == "result")
                    {
                        toOther[action] = toOther.Int(action) + 1;
                        level = "toOther";
                    }
                }
            }
            else if (original && !stored && (action != null || row.Text("purpose") is "review" or "implement" or "projectReview" || row.Flag("independentReview")))
            {
                unidentified++;
                level = "unidentified";
            }
            var context = new List<JObject>();
            void Attach(JObject? entry)
            {
                if (entry == null || entry.Text("deskId") != desk || entry.Text("kind") is not ("result" or "question") ||
                    context.Any(c => c.Text("id") == entry.Text("id"))) return;
                context.Add(entry.Pick("id", "kind", "author", "text").Assign(new { contextOnly = true }));
                contextOnlyIds.Add(entry.Str("id"));
            }
            Attach(reference);
            JObject? question = null;
            if (row.Text("kind") == "answer" && One("SELECT * FROM questions WHERE nextRunId=?", row["runId"]) is { } asked)
            {
                question = QuestionView(asked).Pick("text", "options", "questions");
                foreach (var entry in All("SELECT id,deskId,kind,author,text FROM entries WHERE runId=? AND kind IN ('result','question') AND seq<=? ORDER BY seq",
                    asked["runId"], cutoff)) Attach(entry);
            }
            if (level != null) Book(desk).ArrayOf("handoffs").Add(Obj(new
            {
                requestId, entryId = row["id"], level, action, provider = row["provider"], refId = row["refId"], context
            }));
            bool generated = stored ? row.Text("inputOrigin") == "app" : intake || defaults.Contains(text) ||
                original && row.Flag("refId") && phrases.ContainsKey(text);
            if (generated) continue;
            var item = row.Pick("id", "kind", "text", "createdAt").Assign(new { context });
            if (level != null && level != "unidentified") item["handoff"] = action;
            if (question != null) item["question"] = question;
            Book(desk).ArrayOf("items").Add(item);
            evidenceIds.Add(row.Str("id"));
        }
        var notebooks = books.Values;
        var materials = Obj(new
        {
            projectId, cutoffSeq = cutoff, notebooks,
            index = notebooks.Select(b => b.Pick("deskId", "name", "done").Assign(new { items = b.ArrayOf("items").Count, handoffs = b.ArrayOf("handoffs").Count })),
            evidenceIds, contextOnlyIds, handoffs = new { requested, toOther, general, unidentified }
        });
        if (freeze) Exec("INSERT INTO workPatternSnapshots(projectId,cutoffSeq,body,createdAt) VALUES(?,?,?,?)", projectId, cutoff, Json(materials), Now());
        return materials;
    });
}
