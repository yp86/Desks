using System.Text;

namespace Desks;

internal sealed partial class Store
{
    private static List<(string Key, string Value)> ReviewSelection(JObject data)
    {
        if (data.ContainsKey("materials") && data["materials"] is not JArray || data.ContainsKey("files") && data["files"] is not JArray)
            throw new DeskError("합의 리뷰의 자료를 확인해 주세요.");
        var selected = new List<(string Key, string Value)>();
        foreach (var value in data.ArrayOf("materials").Concat(data.ArrayOf("files").Select(attachmentId => Obj(new { attachmentId }))))
        {
            if (value is not JObject item || item.Count != 1 || item.Properties().First().Name is not ("path" or "entryId" or "attachmentId"))
                throw new DeskError("파일 경로, 공책 기록, 첨부 중에서 자료를 선택해 주세요.");
            string key = item.Properties().First().Name;
            selected.Add((key, Required(item.Text(key), "자료", 1024)));
        }
        if (data.Flag("refId")) selected.Add(("entryId", Required(data.Text("refId"), "공책 기록", 1024)));
        selected = selected.Distinct().ToList();
        if (selected.Count > 64) throw new DeskError("합의 리뷰 자료는 64개까지 선택할 수 있어요.");
        return selected;
    }

    // File I/O stays outside the transaction. The same request key and the
    // selected notebook revision are checked again when the snapshot is committed.
    public async Task<JObject> StartConsensusReview(JObject data, JObject providers)
    {
        string type = data.Str("type"), desk = data.Str("deskId"), key = Required(data.Text("requestId"), "요청 ID", 256);
        string request = Body(data.Text("prompt"), "지시", 200000);
        string revision = data["reviewRevision"].Missing() ? "" : Required(data.Text("reviewRevision"), "검토 판본", 256);
        Review.Label(type);
        var selection = ReviewSelection(data);
        string signature = Json(new { type, revision, selected = selection.Select(item => new { key = item.Key, value = item.Value }) });
        JObject? Find() => One("SELECT id FROM runs WHERE requestId=?", key);
        JObject Enqueue() => Queue(data.With(new { requestId = key, prompt = request, purpose = "consensusReview", toOwner = true, cancelQuestionId = (string?)null }), joint: true);
        string? folder = null, failure = null;
        var materials = new List<JObject>();
        if (Find() == null)
        {
            var task = TaskOnDesk(desk);
            CheckBook(task, data);
            if (!Providers.All(p => providers.Child(p).Flag("available"))) throw new DeskError("두 좌석의 CLI를 연결해 주세요.");
            if (type == "implementation" && selection.Count == 0) failure = "검토할 구현 판본 또는 파일을 선택해 주세요.";
            int size = 0;
            foreach (var (kind, value) in selection)
            {
                string name = value;
                try
                {
                    string? text, hash = null;
                    if (kind == "path")
                    {
                        folder ??= DeskFolder(task.Str("projectId"), desk);
                        var before = References.Mention(folder, value) ?? throw new DeskError("파일을 열 수 없어요. 경로와 접근 권한을 확인해 주세요.");
                        name = Path.GetRelativePath(folder, Path.GetFullPath(value.Replace('\\', '/'), folder)).Replace('\\', '/');
                        var bytes = await References.Read(folder, name);
                        if (References.Mention(folder, name) != before || bytes.Length != before.Length) throw new DeskError("자료를 고정하는 중 파일이 바뀌었어요.");
                        text = References.Decode(bytes);
                        hash = Archive.Digest(bytes);
                    }
                    else if (kind == "entryId")
                    {
                        name = "@notebook:" + value;
                        text = One("SELECT text FROM entries WHERE id=? AND deskId=?", value, desk).Text("text") ??
                            throw new DeskError("이 공책에서 자료를 찾을 수 없어요.");
                    }
                    else
                    {
                        name = "@attachment:" + value;
                        var file = Attachment(value, desk).Require("이 공책에서 첨부를 찾을 수 없어요.");
                        name += " (" + file.Str("name") + ")";
                        byte[] bytes = Images.Bytes(file["bytes"]);
                        text = References.Decode(bytes);
                        hash = Archive.Digest(bytes);
                    }
                    if (text == null) throw new DeskError("텍스트 자료로 읽을 수 없어요.");
                    if (materials.Any(m => m.Text("name") == name)) continue;
                    size += Encoding.UTF8.GetByteCount(text);
                    if (size > 16 * 1024 * 1024) throw new DeskError("고정 자료의 총 크기가 16 MiB를 넘어요.");
                    materials.Add(Obj(new { name, text, hash = hash ?? Archive.Digest(text) }));
                }
                catch (Exception e) when (e is DeskError or IOException or UnauthorizedAccessException or ArgumentException)
                {
                    failure = Msg("합의 리뷰 자료 “{name}” · {reason}", new { name, reason = Msg(e.Message) });
                    break;
                }
            }
        }
        return Tx(() =>
        {
            if (Find() is { } existing)
            {
                var group = One("SELECT baseline FROM jointDesigns WHERE runId=?", existing["id"]);
                if (TryParse(group.Text("baseline")).Text("reviewSignature") != signature) throw new DeskError(DuplicateInstruction);
                return Enqueue();
            }
            CancelHeld(desk, new JArray());
            var run = Enqueue();
            string id = run.Str("id");
            if (folder != null && !FileNames.Comparer.Equals(folder, run.Text("folder"))) throw new DeskError("자료를 고정하는 중 작업 폴더가 바뀌었어요.");
            var seats = CollaborationSeats(desk, providers);
            if (failure == null) CheckFast(seats, providers, Providers.Select(p => (p, "review")));
            var seat = ModelRules.StageSeat(seats.First(s => s.Text("provider") == run.Text("provider")), "review");
            Exec("UPDATE runs SET status='running',modelKind='review',model=?,effort=? WHERE id=?", seat["model"], seat["effort"], id);
            string fingerprint = Archive.Digest(Json(new object[] { type, request, materials.Select(m => new[] { m.Text("name"), m.Text("hash") }) }));
            var review = new { type, request, revision = revision == "" ? "sha256:" + fingerprint : revision, materials = failure == null ? materials : [] };
            var baseline = new { seats, review, reviewSignature = signature, fingerprint };
            Exec("INSERT INTO jointDesigns(runId,baseline,maxTurns) VALUES(?,?,?)", id, Json(baseline), Review.RoundLimit);
            if (failure != null) return CompleteRun(id, Obj(new { status = "failed", author = "system", text = Msg(failure) }));
            foreach (string provider in Providers) DesignStep(id, 1, "reviewOpening", provider);
            return Run(id);
        });
    }
}
