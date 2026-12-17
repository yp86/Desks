using Markdig;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;
using Microsoft.AspNetCore.WebUtilities;

namespace Desks;

internal static partial class Images
{
    // A Markdown link may already display a copy. Compare actual bytes, never
    // just the filename. Explicit image placeholders must still be resolved.
    public static async Task OmitLinked(JObject result, JObject run, Store store)
    {
        if (result["generatedImages"] is not JArray { Count: > 0 } images) return;
        string text = result.Str("text");
        var candidates = images.OfType<JObject>().Where(i => !text.Contains("](codex-image:" + i.Str("name") + ")"))
            .Select(i => (Item: i, Data: Bytes(i["bytes"]))).ToList();
        if (candidates.Count == 0) return;
        var document = Markdown.Parse(text, NotebookSearch.Pipeline);
        foreach (var href in document.Descendants<LinkInline>().Select(l => l.Url).OfType<string>().Distinct().Take(64))
        {
            byte[]? bytes = null;
            if (href.StartsWith("/api/attachment?", StringComparison.Ordinal))
            {
                var query = QueryHelpers.ParseQuery(href[href.IndexOf('?')..]);
                if (query.GetValueOrDefault("deskId").FirstOrDefault() == run.Str("deskId"))
                {
                    var file = store.Attachment(query.GetValueOrDefault("id").FirstOrDefault(), run.Str("deskId"), 16 * 1024 * 1024);
                    if (file.Flag("bytes")) bytes = Bytes(file!["bytes"]);
                }
            }
            else if (!href.StartsWith("/api/", StringComparison.Ordinal) && LocalLink.Parse(href) is { Image: true } link)
            {
                var location = new FileLocation(run.Str("folder"), null, link.Pathname);
                if (location.Resolve() is { } file && candidates.Any(i => i.Data.Length == file.Length))
                    try { bytes = await location.Read(file, 16 * 1024 * 1024); }
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            }
            if (bytes == null) continue;
            candidates.RemoveAll(i =>
            {
                if (!i.Data.AsSpan().SequenceEqual(bytes)) return false;
                i.Item.Remove();
                return true;
            });
            if (candidates.Count == 0) break;
        }
    }
}
