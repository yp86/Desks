using Markdig;
using System.Net;
using System.Text.RegularExpressions;

namespace Desks;

internal static class NotebookSearch
{
    internal static readonly MarkdownPipeline Pipeline = new MarkdownPipelineBuilder()
        .UsePipeTables().UseEmphasisExtras().DisableHtml().Build();

    public static string Normalize(string text) => Regex.Replace(text.Normalize(), @"\s+", " ").Trim();

    public static string SearchText(string kind, string text)
    {
        if (kind is "result" or "question")
        {
            try
            {
                var html = Markdown.ToHtml(text, Pipeline);
                html = Regex.Replace(html, @"<br\s*/?>|</(?:p|li|h[1-6]|pre|blockquote|td|th|tr)>", " ", RegexOptions.IgnoreCase);
                return Normalize(WebUtility.HtmlDecode(Regex.Replace(html, @"<[^>]+>", "")));
            }
            catch (Exception e) when (e is ArgumentException or InvalidOperationException) { return Normalize(text); }
        }
        return Normalize(kind == "error" ? text : FileMention.Map(text, f => f.Label));
    }

    public static string Parts(string status, string text, string? questionJson, string answersJson)
    {
        var question = TryParse(questionJson) as JObject;
        var answers = (TryParse(answersJson) as JArray ?? []).OfType<JObject>().ToList();
        var parts = new JObject();
        static string Render(string t) => SearchText("result", t);
        static string Question(string heading, List<JObject> group)
        {
            if (group.Count == 0) return Render(heading);
            var titles = string.Join('\n', group.Select((q, i) => $"{i + 1}. {q.Str("question")}"));
            var labels = group.SelectMany(q => q.ArrayOf("options").Select(o => o.ToString()).Prepend(q.Str("question")));
            return Normalize(string.Join(' ', labels.Prepend(heading == titles ? "" : Render(heading))));
        }
        if (text.Length > 0 && text != question.Text("text") && answers.All(a => a.Text("question") != text))
            parts["text"] = Render(text);
        for (int i = 0; i < answers.Count; i++)
        {
            var a = answers[i];
            if (a.Flag("question")) parts["question:" + i] = Question(a.Str("question"), [.. a.Rows("questions")]);
            if (a.Flag("text")) parts["answer:" + i] = Render(a.Str("text"));
        }
        if (question != null)
        {
            bool answered = status != "question" && answers.Any(a => a.Text("question") == question.Text("text") &&
                (question.ArrayOf("questions").Count == 0 || Equal(a["questions"], question["questions"])));
            var words = new List<string>();
            if (!answered) words.Add(Question(question.Str("text"), [.. question.Rows("questions")]));
            words.AddRange(question.ArrayOf("options").Select(o => o.ToString()));
            foreach (var issue in question.Rows("issues"))
            {
                words.AddRange([issue.Str("id"), issue.Str("topic")]);
                foreach (var stance in issue.Rows("stances")) words.AddRange([stance.Str("position"), stance.Str("reason")]);
            }
            parts["currentQuestion"] = Normalize(string.Join(' ', words));
        }
        return Json(parts);
    }
}
