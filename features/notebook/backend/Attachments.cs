namespace Desks;

internal sealed partial class Store
{
    public JObject? Attachment(string? id, string? deskId, int? previewLimit = null)
    {
        var file = previewLimit == null ? One("SELECT * FROM attachments WHERE id=? AND deskId=?", id, deskId) :
            One("SELECT name,mime,CASE WHEN length(bytes)<=? AND mime LIKE 'image/%' THEN bytes END AS bytes " +
                "FROM attachments WHERE id=? AND deskId=?", previewLimit, id, deskId);
        return file ?? One("""
            SELECT g.name,g.mime,CASE WHEN ? IS NULL OR length(g.bytes)<=? THEN g.bytes END AS bytes
            FROM generatedImages g JOIN runs r ON r.id=g.runId WHERE g.id=? AND r.deskId=?
            """, previewLimit, previewLimit, id, deskId);
    }

    public JObject Upload(string deskId, string name, string mime, byte[] bytes)
    {
        lock (gate)
        {
            TaskOnDesk(deskId);
            PruneUploads();
            long staged = One("SELECT coalesce(sum(length(bytes)),0) total FROM attachments " +
                "WHERE deskId=? AND entryId IS NULL AND inReply=0", deskId).Long("total");
            if (staged + bytes.Length > 64 * 1024 * 1024) throw new DeskError("미전송 첨부가 64 MiB를 넘어요. 불필요한 첨부를 지워 주세요.");
            string id = Uid();
            Exec("INSERT INTO attachments(id,deskId,name,mime,bytes,createdAt) VALUES(?,?,?,?,?,?)", id, deskId, name, mime, bytes, Now());
            return Obj(new { id, name, mime, size = bytes.Length });
        }
    }

    public void RemoveUpload(JObject data)
    {
        TaskOnDesk(data.Text("deskId"));
        Exec("DELETE FROM attachments WHERE id=? AND deskId=? AND entryId IS NULL AND inReply=0", data["id"], data["deskId"]);
    }

    private void Bind(string deskId, string entryId, JToken? files)
    {
        if (files == null) return;
        if (files is not JArray ids || ids.Count > 8 || ids.Select(v => v.StringValue()).Distinct().Count() != ids.Count)
            throw new DeskError("첨부는 서로 다른 파일 8개까지 가능해요.");
        long total = 0;
        for (int i = 0; i < ids.Count; i++)
        {
            var file = One("SELECT entryId,length(bytes) size FROM attachments WHERE id=? AND deskId=?", ids[i].StringValue(), deskId);
            if (file == null || file.Flag("entryId")) throw new DeskError("이 책상의 미전송 첨부를 선택해 주세요.");
            total += file.Long("size");
            Exec("UPDATE attachments SET entryId=?,position=? WHERE id=?", entryId, i, ids[i]);
        }
        if (total > 16 * 1024 * 1024) throw new DeskError("한 번에 첨부할 수 있는 총 크기는 16 MiB예요.");
    }

    private bool SameFiles(string entryId, JToken? ids) =>
        Equal(new JArray(All("SELECT id FROM attachments WHERE entryId=? ORDER BY position", entryId).Select(f => f.Str("id"))),
            ids ?? new JArray());

    internal JArray NotebookFiles(JObject run, JObject snapshot)
    {
        var ids = NotebookHistory.AttachmentIds(run, snapshot);
        var metadata = snapshot.Rows("attachments").Where(f => Equal(f["deskId"], run["deskId"]) && ids.Contains(f.Str("entryId"))).ToList();
        if (metadata.Sum(f => f.Long("size")) > 32 * 1024 * 1024) throw new DeskError("참조할 첨부가 32 MiB를 넘어요. 필요한 자료로 새 작업을 만들어 주세요.");
        return new JArray(metadata.Select(f => Attachment(f.Str("id"), run.Str("deskId"))));
    }
}
