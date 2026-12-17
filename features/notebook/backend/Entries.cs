using Microsoft.AspNetCore.WebUtilities;
using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Store
{
    private const string FullEntries = """
        SELECT e.seq,e.id,e.deskId,e.author,e.kind,e.text,e.runId,e.createdAt,a.body AS artifacts
        FROM entries e LEFT JOIN entryArtifacts a ON a.entryId=e.id
        """;
    private const string Omitted = Changes.Omitted;

    private static JObject Summary(JObject artifacts)
    {
        var files = artifacts.ArrayOf("files");
        int omitted = artifacts.Int("omittedPathCount") + Math.Max(0, files.Count - 1000);
        var result = Obj(new { files = files.OfType<JObject>().Take(1000).Select(f => f.Pick("path")) });
        if (artifacts.ContainsKey("note")) result["note"] = artifacts["note"];
        if (omitted > 0) result["omittedPathCount"] = omitted;
        return result;
    }

    private static JObject Protect(JObject artifacts)
    {
        foreach (var file in artifacts.Rows("files").ToList())
            if (FileNames.IsPrivate(file.Str("path"))) file.Replace(file.Pick("path").Assign(new { diff = Omitted }));
        return artifacts;
    }

    private void SaveArtifacts(string id, JObject artifacts)
    {
        Exec("INSERT INTO entryArtifacts(entryId,body) VALUES(?,?)", id, Json(Protect(artifacts)));
        Exec("UPDATE entries SET artifacts=? WHERE id=?", Json(Summary(artifacts)), id);
    }

    private void IndexEntry(long seq, string kind, string text) =>
        Exec("INSERT INTO notebookSearchBodies(seq,body) VALUES(?,?)", seq, NotebookSearch.SearchText(kind, text));

    private static JObject EntryView(JObject row, bool summaries = false)
    {
        row.Remove("inputOrigin");
        row.Remove("inputAction");
        row["artifacts"] = TryParse(row.Text("artifacts")) is JObject data ? summaries ? Summary(data) : Protect(data) : null;
        return row;
    }

    private static JObject QuestionView(JObject row)
    {
        row["options"] = Parse(row.Str("options", "[]"));
        row["questions"] = Parse(row.Str("questions", "[]"));
        return row;
    }

    public JObject? GetEntry(string? id) => One(FullEntries + " WHERE e.id=?", id ?? "") is { } row ? EntryView(row) : null;

    private void KeepReplyImages(string deskId, string text)
    {
        foreach (Match match in Regex.Matches(text, @"/api/attachment\?([^\s<>)\]]+)"))
        {
            var query = QueryHelpers.ParseQuery(match.Groups[1].Value.Replace("&amp;", "&"));
            if (query.TryGetValue("deskId", out var desk) && desk.FirstOrDefault() == deskId && query.TryGetValue("id", out var id))
                Exec("UPDATE attachments SET inReply=1 WHERE id=? AND deskId=? AND mime LIKE 'image/%' AND inReply=0",
                    id.FirstOrDefault(), deskId);
        }
    }

    private void PruneUploads() =>
        Exec("DELETE FROM attachments WHERE entryId IS NULL AND inReply=0 AND createdAt<?", Iso(DateTimeOffset.UtcNow.AddDays(-7)));
}
