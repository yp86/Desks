using System.Text;
using Markdig;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;
using Microsoft.AspNetCore.WebUtilities;

namespace Desks;

internal static partial class NotebookMarkdown
{
    private sealed record Edit(int Start, int End, string Text);

    private static (string Text, List<Asset> Assets) FormatLinks(string markdown, JObject data, string? folder,
        string stem, Store store, string origin)
    {
        var assets = new Dictionary<string, Asset>();
        var edits = new List<Edit>();
        string desk = data.Child("task").Str("id"), language = data.Str("language");
        string missing = Word(language, "현재 열 수 없음", "unavailable");
        bool copied = false;
        static string UrlPath(string value) => string.Join('/', value.Split(Path.DirectorySeparatorChar).Select(Uri.EscapeDataString));
        var local = new Uri(origin);

        string? Rewrite(LinkInline token, string raw)
        {
            if (token.Url is not { Length: > 0 } href || href.StartsWith('#')) return null;
            int end = raw.LastIndexOf("](", StringComparison.Ordinal);
            string label = end >= 0 ? raw[(token.IsImage ? 2 : 1)..end] : raw.Trim('!', '[', ']');
            string unavailable = label + " (" + missing + ")";
            string? destination = null, key = null, name = null;
            string fragment = "";
            FileLocation? location = null;
            FileIdentity? file = null;
            byte[]? content = null;
            bool api = Uri.TryCreate(local, href, out var uri) && uri.GetLeftPart(UriPartial.Authority) == local.GetLeftPart(UriPartial.Authority) &&
                uri.AbsolutePath.StartsWith("/api/", StringComparison.Ordinal) && (href.StartsWith("/api/", StringComparison.Ordinal) ||
                    href.StartsWith("http:", StringComparison.OrdinalIgnoreCase) || href.StartsWith("https:", StringComparison.OrdinalIgnoreCase));
            var query = api ? QueryHelpers.ParseQuery(uri!.Query) : null;
            string? Get(string param) => query?.GetValueOrDefault(param).FirstOrDefault();

            if (api && uri!.AbsolutePath == "/api/attachment")
            {
                string? id = Get("id");
                var attachment = Get("deskId") == desk ? store.Attachment(id, desk, folder == null ? 0 : null) : null;
                if (attachment == null || !attachment.Str("mime").StartsWith("image/", StringComparison.Ordinal)) return unavailable;
                name = attachment.Str("name");
                key = "attachment:" + id;
                if (folder != null) content = Images.Bytes(attachment["bytes"]);
            }
            else
            {
                if (api && uri!.AbsolutePath != "/api/project-file") return null;
                var target = api ? LocalLink.Parse(Uri.EscapeDataString(Get("path") ?? "") + uri!.Fragment) : LocalLink.Parse(href);
                if (target == null) return api ? unavailable : null;
                string path = target.Pathname;
                string? line = Get("line") ?? target.Line;
                if (!string.IsNullOrEmpty(line)) fragment = "#L" + line;
                else if (target.Fragment.Length > 0) fragment = "#" + target.Fragment;
                if (folder == null && !target.Image && !api && !href.StartsWith("file:///", StringComparison.OrdinalIgnoreCase)) return null;
                name = Path.GetFileName(path);
                string? selected = Get("root");
                var project = data.Child("project");
                bool reference = !string.IsNullOrEmpty(selected) && selected != "project";
                string? root = reference ? project.Rows("referenceFolders").FirstOrDefault(f => f.Text("path") == selected).Text("path")
                    : data.Child("task").Text("folder");
                if (root == null || api && (Get("projectId") != project.Text("id") || Get("deskId") is { Length: > 0 } owner && owner != desk))
                    return unavailable;
                if (target.Image && folder == null) return Code(name);
                location = new(root, selected, path);
                file = location.Resolve();
                if (file == null) return unavailable;
                if (target.Image) { key = file.Actual; copied = true; }
                else if (folder == null)
                {
                    if (reference) return Code(name);
                    destination = UrlPath(Path.GetRelativePath(root, file.Actual)) + fragment;
                }
                else
                {
                    string relative = Path.GetRelativePath(folder, file.Actual);
                    if (Path.IsPathFullyQualified(relative)) return unavailable;
                    destination = UrlPath(relative) + fragment;
                }
            }
            if (key != null)
            {
                if (folder == null) return Code(name);
                if (!assets.TryGetValue(key, out var asset))
                    assets[key] = asset = new((assets.Count + 1) + "-" + SafeName(name), content, location, file);
                destination = UrlPath(Path.Join(stem + ".assets", asset.Name)) + fragment;
            }
            if (destination == null || destination == href) return null;
            int start = end >= 0 ? raw.IndexOf(href, end + 2, StringComparison.Ordinal) : -1;
            if (start >= 0) return raw[..start] + destination + raw[(start + href.Length)..];
            return (token.IsImage ? "!" : "") + "[" + label + "](" + destination + ")";
        }

        var document = Markdown.Parse(markdown, NotebookSearch.Pipeline);
        foreach (var link in document.Descendants<LinkInline>().OrderByDescending(l => l.Span.Start))
        {
            int start = link.Span.Start, end = link.Span.End + 1;
            if (start < 0 || end <= start || end > markdown.Length) continue;
            var replacement = Rewrite(link, markdown[start..end]);
            if (replacement == null) continue;
            while (edits.Count != 0 && edits[^1].End <= end)
            {
                var child = edits[^1];
                edits.RemoveAt(edits.Count - 1);
                string inner = markdown[child.Start..child.End];
                int at = replacement.IndexOf(inner, StringComparison.Ordinal);
                if (at >= 0) replacement = replacement[..at] + child.Text + replacement[(at + inner.Length)..];
            }
            edits.Add(new(start, end, replacement));
        }
        var output = new StringBuilder(markdown.Length);
        int offset = 0;
        for (int i = edits.Count - 1; i >= 0; i--)
        {
            var edit = edits[i];
            output.Append(markdown, offset, edit.Start - offset).Append(edit.Text);
            offset = edit.End;
        }
        output.Append(markdown, offset, markdown.Length - offset);
        if (copied) output.Append('\n').Append(Word(language, "프로젝트 그림은 내보낸 시점의 파일입니다.",
            "Project images were copied at export time.")).Append('\n');
        return (PrivatePaths(output.ToString(), data), assets.Values.ToList());
    }
}
