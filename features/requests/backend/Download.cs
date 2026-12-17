using static Desks.ConnectorRules;

namespace Desks;

internal sealed partial class ExternalRequests
{
    private bool AwaitingComment(JObject detail) => connector?.RequiresComment == true &&
        !detail.Rows("replies").Any(r => r.Str("body").Trim().Length != 0 || r.ArrayOf("attachments").Count > 0);

    private async Task<JObject> Detail(JObject data)
    {
        var target = Target(data);
        var result = await Latest(target);
        Current(target);
        if (!target.Flag("linked") && AwaitingComment(result)) result["awaitingComment"] = true;
        if (data.Flag("previewName")) result["taskName"] = TaskName(result.Str("title"));
        return result;
    }

    private async Task<(Dictionary<string, JObject> Files, JArray Errors)> Download(JObject detail)
    {
        var attachments = new Dictionary<string, JObject>();
        foreach (var file in detail.Rows("replies").SelectMany(reply => reply.Rows("attachments")))
            attachments[file.Str("id")] = file;
        var files = new Dictionary<string, JObject>();
        var errors = new JArray();
        int count = 0;
        long total = 0;
        foreach (var (id, file) in attachments)
        {
            string name = file.Str("name");
            long size = file.Long("size");
            string? reason = null;
            if (++count > 8) reason = "첨부는 서로 다른 파일 8개까지 가능해요.";
            else if (size is < 1 or > 4 * 1024 * 1024) reason = "파일은 1바이트부터 4 MiB까지 첨부할 수 있어요.";
            else if ((total += size) > 16 * 1024 * 1024) reason = "한 번에 첨부할 수 있는 총 크기는 16 MiB예요.";
            else if (connector?.CanDownload != true) reason = "이 연결에서 첨부 다운로드를 지원하지 않아요.";
            else
            {
                try
                {
                    byte[] bytes = await Call("downloadAttachment", Obj(new { id, size }),
                        value => value is JValue { Value: byte[] content } ? content : throw new InvalidDataException());
                    if (bytes.Length != size) throw Error("attachment_size_changed");
                    files[id] = Obj(new { name, mime = FileTypes.Mime(name, bytes), bytes });
                }
                catch (Exception error) { reason = error.Message; }
            }
            if (reason != null) errors.Add(Obj(new { name, reason }));
        }
        return (files, errors);
    }

    private async Task<JObject> Accept(JObject data)
    {
        var target = Target(data);
        if (target.Flag("linked")) return Record(target);
        var result = await Latest(target);
        if (AwaitingComment(result)) throw Error("awaiting_comment");
        var (files, errors) = await Download(result);
        lock (gate)
        {
            Current(target);
            var existing = store.RequestLink(target.Str("projectId"), target.Str("connectionId"), target.Child("source")!);
            if (existing != null) return existing;
            if (errors.Count > 0)
                throw new DeskError(string.Join('\n', errors.Select(e => e.Str("name") + " · " + e.Str("reason"))));
            return store.AcceptRequest(target, result, data.Text("repositoryId"), () => Current(target), files);
        }
    }
}
