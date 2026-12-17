using System.Globalization;
using System.Text.RegularExpressions;

namespace Desks;

internal static partial class NotebookMarkdown
{
    private static string Quote(string text) => "> " + text.Replace("\n", "\n> ");

    private static string QuestionBlock(JObject? question, string existing = "")
    {
        if (question == null) return "";
        var items = question.Rows("questions").ToList();
        if (items.Count == 0) items.Add(Obj(new { question = question.Text("text"), options = question.ArrayOf("options") }));
        var lines = new List<string>();
        var existingLines = existing.Split('\n').Select(line => line.Trim()).ToHashSet();
        foreach (var (index, item) in items.Index())
        {
            if (item.Flag("question") && !existing.Contains(item.Str("question")))
                lines.Add((items.Count > 1 ? (index + 1) + ". " : "") + item.Str("question"));
            foreach (string option in item.Strings("options").Where(option => !existingLines.Contains("- " + option))) lines.Add("   - " + option);
        }
        return string.Join("\n", lines);
    }

    private static string DesignBlock(JObject step, JObject data)
    {
        string T(string ko, string en) => Word(data.Text("language"), ko, en);
        string stage = step.Text("stage") switch
        {
            "draft" => T("원안", "Draft"), "review" => T("리뷰", "Review"), "synthesis" => T("최종 정리", "Synthesis"),
            "version" => T("판본", "Version"), "response" => T("응답", "Response"), _ => step.Str("stage")
        };
        var parts = new List<string> { "### " + step.Str("provider") + " · " + stage + " · " + T("회차", "Round") + " " + step["round"] };
        if (step.Flag("text")) parts.Add(EntryText(step, data));
        foreach (var answer in step.Rows("answers"))
        {
            string questions = QuestionBlock(Obj(new { text = answer["question"], questions = answer["questions"] }));
            if (questions != "") parts.Add(questions);
            parts.Add(Quote(EntryText(Obj(new { text = answer["text"], id = answer["referenceInputId"] }), data)));
        }
        if (step.Child("question") is { } question && !step.Rows("answers").Any(a => a.Text("question") == question.Text("text")))
        {
            string block = QuestionBlock(question);
            if (block != "") parts.Add(block);
            foreach (var issue in question.Rows("issues")) parts.Add(issue.Str("id") + " · " + issue.Str("topic"));
        }
        return parts.Count > 1 ? string.Join("\n\n", parts) : "";
    }

    private static string Title(JObject entry, string language)
    {
        string T(string ko, string en) => Word(language, ko, en);
        string title = entry.Text("author") switch
        {
            "user" => T("사용자", "User"), "codex" => "Codex", "claude" => "Claude", _ => T("공책", "Notebook")
        };
        string? purpose = entry.Text("purpose") switch
        {
            "chat" => T("대화·설계", "Chat & design"), "design" => T("설계", "Design"), "review" => T("리뷰", "Review"),
            "projectReview" => T("프로젝트 리뷰", "Project review"), "consensus" => T("설계 합의", "Design agreement"),
            "jointDesign" => T("방향 비교", "Direction comparison"), "agreedBuild" => T("구현 합의", "Implementation agreement"),
            "implement" => T("구현", "Implementation"), _ => null
        };
        if (purpose != null && entry.Text("author") != "user") title += " · " + purpose;
        if (entry.Text("kind") == "supplement")
        {
            string? delivery = entry.Text("delivery") switch
            {
                "held" => T("보류", "Held"), "withdrawn" => T("철회", "Withdrawn"), "pending" => T("예약 대기", "Pending"),
                "scheduled" => T("다음 차례에 예약", "Scheduled"), "attached" => T("지시에 추가", "Attached"),
                "sent" or "delivered" => T("전달됨", "Delivered"), "sending" => T("전달 중", "Sending"),
                "unconfirmed" => T("전달 미확인", "Delivery unconfirmed"), _ => null
            };
            title += " · " + T("추가 지시", "Additional instruction") + (delivery != null ? " · " + delivery : "");
        }
        if (entry.Text("kind") == "activity")
            title += " · " + (entry.Text("activityType") == "progress" ? T("진행 설명", "Progress") : T("상세 활동", "Activity"));
        if (entry.Text("kind") == "result" && entry.Text("outcome") == "unresolved") title += " · " + T("미합의", "Unresolved");
        return title;
    }

    private static string Notebook(JObject data, JObject options, bool single, DateTimeOffset now)
    {
        var task = data.Child("task")!;
        string language = data.Str("language");
        string T(string ko, string en) => Word(language, ko, en);
        var culture = CultureInfo.GetCultureInfo(language == "en" ? "en-US" : "ko-KR");
        string Format(DateTimeOffset value) => value.ToLocalTime().ToString(language == "en" ? "M/d/yy, h:mm tt" : "yy. M. d. tt h:mm", culture);
        var sections = new List<string> { "# " + task.Str("name"), T("프로젝트", "Project") + " · " + data.Child("project").Str("name") };
        if (task.Flag("alias")) sections.Add(T("작업 폴더", "Working folder") + " · " + task.Str("alias"));
        var parent = task.Flag("parentTaskId") ? task.Rows("goalItems").FirstOrDefault(g => Equal(g["id"], task["parentGoalId"])) : null;
        static string Goal(JObject goal) => "- [" + (goal.Flag("done") ? "x" : " ") + "] " + Regex.Replace(goal.Str("text"), @"\r\n?|\n", "\n  ");
        if (parent != null) sections.AddRange(["## " + T("상위 목표", "Parent goal"), Goal(parent)]);
        var goals = task.Rows("goalItems").Where(goal => goal != parent).Select(Goal).ToArray();
        if (goals.Length > 0) sections.AddRange(["## " + T("작업 목표", "Task goal"), string.Join("\n", goals)]);
        sections.Add(T("내보낸 시각", "Exported") + " · " + Format(now));
        var files = data.Rows("attachments").ToLookup(f => f.Str("entryId"));
        var steps = data.Rows("steps").ToLookup(step => step.Str("runId"));
        foreach (var entry in data.Rows("entries"))
        {
            var contents = new List<string> { EntryText(entry, data) };
            if (entry.Text("kind") == "question")
                contents.Add(QuestionBlock(data.Rows("questions").FirstOrDefault(q => Equal(q["runId"], entry["runId"])), entry.Str("text")));
            if (options.Flag("files")) contents.Add(ChangedFiles(entry, language).TrimStart());
            foreach (var file in files[entry.Str("id")])
            {
                string name = Regex.Replace(file.Str("name"), @"[\\\[\]]", m => "\\" + m.Value);
                contents.Add(file.Str("mime").StartsWith("image/", StringComparison.Ordinal) ?
                    $"![{name}](/api/attachment?deskId={task.Str("id")}&id={file.Str("id")})" : Code(file.Str("name")));
            }
            string body = string.Join("\n\n", contents.Where(c => c.Length != 0));
            if (single && entry.Text("kind") is "request" or "answer") body = Quote(body);
            var created = DateTimeOffset.Parse(entry.Str("createdAt"), CultureInfo.InvariantCulture);
            sections.AddRange(["## " + Title(entry, language) + " · " + Format(created), body]);
            if (entry.Text("kind") == "request")
                sections.AddRange(steps[entry.Str("runId")].Select(step => DesignBlock(step, data)).Where(block => block != ""));
        }
        return string.Join("\n\n", sections) + "\n";
    }
}
