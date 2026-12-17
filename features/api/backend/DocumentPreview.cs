using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Markdig;
using Markdig.Renderers;
using Markdig.Renderers.Html;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;

namespace Desks;

// Parse markdown with GFM tables and tasks. All raw tags, links and headings
// pass through the same narrow rendering rules, including inline HTML images.
internal sealed class DocumentPreview(string project, string directory, string language = "ko", string? root = null, string? desk = null)
{
    private static readonly MarkdownPipeline Pipeline = new MarkdownPipelineBuilder()
        .UsePipeTables().UseTaskLists().UseEmphasisExtras().UseAutoLinks().Build();
    private readonly Dictionary<string, int> headings = [];
    private bool insideLink;
    private sealed record Target(string Url, bool External = false, bool Image = false);

    public static string Escape(string value) => value.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;")
        .Replace("\"", "&quot;").Replace("'", "&#39;");

    public static string Link(string project, string path, string? desk, string? root, string? line, string fragment)
    {
        static string Encode(string value) => WebUtility.UrlEncode(value);
        string url = "/api/project-file?projectId=" + Encode(project) + "&path=" + Encode(path);
        if (!string.IsNullOrEmpty(desk)) url += "&deskId=" + Encode(desk);
        if (root != null) url += "&root=" + Encode(root);
        if (!string.IsNullOrEmpty(line)) return url + "&line=" + Encode(line) + "#line";
        return url + (fragment.Length > 0 ? "#" + fragment : "");
    }

    private Target? Resolve(string href)
    {
        href = WebUtility.HtmlDecode(href);
        if (href.StartsWith('#')) return new(href);
        if (Regex.IsMatch(href, @"^https?://", RegexOptions.IgnoreCase) && Uri.TryCreate(href, UriKind.Absolute, out var external))
            return new(external.AbsoluteUri, true);
        if (project == "" || LocalLink.Parse(href) is not { } link) return null;
        string path = link.Pathname;
        if (directory.Length != 0 && !Regex.IsMatch(path, @"^(?:/|[a-zA-Z]:/)")) path = directory + "/" + path;
        var fragment = path.EndsWith(".md", StringComparison.OrdinalIgnoreCase) ? link.Fragment : "";
        return new(Link(project, path, desk == project ? null : desk, root, link.Line, fragment), Image: link.Image);
    }

    private string Image(string src, string description, Dictionary<string, string>? attributes = null)
    {
        string alt = Escape(WebUtility.HtmlDecode(description));
        var target = Resolve(src);
        if (target == null) return alt;
        string href = Escape(target.Url), label = alt == "" ? (language == "en" ? "Open image" : "이미지 열기") : alt;
        if (!target.Image) return insideLink ? alt : $"<a href=\"{href}\">{label}</a>";
        string dimensions = "";
        foreach (string name in new[] { "width", "height" })
            if (attributes?.GetValueOrDefault(name) is { } value && Regex.IsMatch(value, "^[1-9][0-9]{0,4}\\z"))
                dimensions += " " + name + "=\"" + value + "\"";
        string image = $"<img src=\"{href}&amp;preview=1\" alt=\"{label}\"{dimensions} loading=\"lazy\" decoding=\"async\">";
        return insideLink ? image : $"<a class=\"document-image\" href=\"{href}\">{image}</a>";
    }

    private static readonly Regex Tags = new("""<(/?)(div|p|h[1-6]|img|br|details|summary)(?=[\s/>])((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
    private static readonly Regex Attributes = new("""([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?""",
        RegexOptions.None, TimeSpan.FromSeconds(1));

    private string Html(string text)
    {
        var result = new StringBuilder();
        int end = 0;
        foreach (Match match in Tags.Matches(text))
        {
            result.Append(Escape(text[end..match.Index]));
            end = match.Index + match.Length;
            string tag = match.Groups[2].Value.ToLowerInvariant();
            if (match.Groups[1].Length != 0)
            {
                if (tag is not ("img" or "br")) result.Append("</" + tag + ">");
                continue;
            }
            var attrs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (Match attr in Attributes.Matches(match.Groups[3].Value))
                attrs[attr.Groups[1].Value] = attr.Groups[2].Value + attr.Groups[3].Value + attr.Groups[4].Value;
            if (tag == "img") result.Append(Image(attrs.GetValueOrDefault("src", ""), attrs.GetValueOrDefault("alt", ""), attrs));
            else
            {
                result.Append('<').Append(tag);
                string align = attrs.GetValueOrDefault("align", "").ToLowerInvariant();
                if (tag is "div" or "p" && align is "left" or "center" or "right") result.Append(" align=\"" + align + "\"");
                if (tag == "details" && attrs.ContainsKey("open")) result.Append(" open");
                result.Append('>');
            }
        }
        return result.Append(Escape(text[end..])).ToString();
    }

    private static string Label(ContainerInline? inline)
    {
        if (inline == null) return "";
        return string.Concat(inline.Select(child => child switch
        {
            LiteralInline text => text.Content.ToString(), CodeInline code => code.Content,
            HtmlEntityInline entity => entity.Transcoded.ToString(), LineBreakInline => " ",
            ContainerInline container => Label(container), _ => ""
        }));
    }

    private string Heading(string title)
    {
        string stem = Regex.Replace(Regex.Replace(title.ToLowerInvariant(), @"[^\p{L}\p{M}\p{N}_\s-]", "").Trim(), @"\s", "-");
        if (stem == "") stem = "section";
        int count = headings.GetValueOrDefault(stem);
        string id = stem;
        while (headings.ContainsKey(id)) id = stem + "-" + (++count);
        headings[stem] = count;
        headings[id] = 0;
        return id;
    }

    private sealed class Part<T>(Action<HtmlRenderer, T> render) : HtmlObjectRenderer<T> where T : MarkdownObject
    {
        protected override void Write(HtmlRenderer renderer, T obj) => render(renderer, obj);
    }

    private void Anchor(HtmlRenderer render, string href, Action children)
    {
        var target = Resolve(href);
        if (insideLink || target == null) { children(); return; }
        string extra = target.External ? " target=\"_blank\" rel=\"noopener noreferrer\"" : "";
        render.Write($"<a href=\"{Escape(target.Url)}\"{extra}>");
        insideLink = true;
        try { children(); } finally { insideLink = false; }
        render.Write("</a>");
    }

    public string Render(string text)
    {
        try
        {
            headings.Clear();
            using var writer = new StringWriter();
            var renderer = new HtmlRenderer(writer);
            Pipeline.Setup(renderer);
            void Add<T>(Action<HtmlRenderer, T> render) where T : MarkdownObject => renderer.ObjectRenderers.Insert(0, new Part<T>(render));
            Add<HeadingBlock>((r, block) =>
            {
                r.Write($"<h{block.Level} id=\"{Escape(Heading(Label(block.Inline)))}\">");
                r.WriteLeafInline(block);
                r.WriteLine($"</h{block.Level}>");
            });
            Add<HtmlBlock>((r, block) => r.WriteLine(Html(block.Lines.ToString())));
            Add<HtmlInline>((r, tag) => r.Write(Html(tag.Tag)));
            Add<LinkInline>((r, link) =>
            {
                if (link.IsImage) r.Write(Image(link.Url ?? "", Label(link)));
                else Anchor(r, link.Url ?? "", () => r.WriteChildren(link));
            });
            Add<AutolinkInline>((r, link) => Anchor(r, link.Url, () => r.Write(Escape(link.Url))));
            renderer.Render(Markdown.Parse(text, Pipeline));
            return writer.ToString();
        }
        catch (Exception e) when (e is ArgumentException or RegexMatchTimeoutException or InvalidOperationException)
        {
            return "<pre>" + Escape(text) + "</pre>";
        }
    }
}
