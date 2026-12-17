using System.Text.RegularExpressions;

namespace Desks;

internal static partial class NotebookMarkdown
{
    internal static string Word(string? language, string ko, string en) => language == "en" ? en : ko;

    private static string Code(string text)
    {
        string fence = new((char)96, Regex.Matches(text, @"\x60+").Select(m => m.Length).DefaultIfEmpty().Max() + 1);
        return fence + (Regex.IsMatch(text, @"^[ \x60]|[ \x60]$") ? " " + text + " " : text) + fence;
    }

    internal static string PrivatePaths(string text, JObject ctx)
    {
        var task = ctx.Child("task");
        var project = ctx.Child("project");
        List<(string Path, string Name)> folders =
        [
            (task.Str("folder"), task.Flag("alias") ? task.Str("alias") : project.Str("name")),
            (project.Str("folder"), project.Str("name")),
            .. project.Rows("referenceFolders").Select(f => (f.Str("path"), f.Str("name"))),
            (Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "~")
        ];
        foreach (var (path, name) in folders.Where(f => f.Path != "" && f.Name != "").OrderByDescending(f => f.Path.Length))
        {
            bool windows = Regex.IsMatch(path, @"^[a-zA-Z]:|^\\\\");
            string pattern = windows ? string.Join(@"[\\/]", path.Split('\\', '/').Select(Regex.Escape)) : Regex.Escape(path);
            text = Regex.Replace(text, pattern + @"(?=[\\/\s)\x60\]>""\x27]|$)", _ => name,
                windows ? RegexOptions.IgnoreCase | RegexOptions.CultureInvariant : RegexOptions.None);
        }
        text = Regex.Replace(text, @"(?i)(?:file:///)?[a-z]:[\\/]Users[\\/][^\\/\r\n\t\x60<>""|)]+(?=[\\/]|$)", "~");
        return Regex.Replace(text, @"(?:/Users|/home)/[^/\s<>()]+(?=/)", "~");
    }

    internal static string EntryText(JObject entry, JObject ctx)
    {
        string text = FileMention.Map(entry.Str("text"), file =>
        {
            if (file.Root == "project") return Code(file.Path);
            string? label = ctx.Child("project").Rows("referenceFolders").FirstOrDefault(f =>
                f.Str("path").Replace('\\', '/').Equals(file.Root.Replace('\\', '/'), StringComparison.OrdinalIgnoreCase)).Text("name");
            return Code((label ?? file.Folder) + "/" + file.Path);
        });
        var refs = ctx.Rows("references").Where(r => r.Text("requestEntryId") == entry.Text("id")).ToList();
        return FileMention.MapNotebooks(text, (raw, label) =>
        {
            var saved = refs.Find(r => r.Text("raw") == raw);
            if (saved != null) refs.Remove(saved);
            return "「" + (saved.Text("label") ?? label) + "」" + (saved.Flag("createdAt") ? " · " + saved.Str("createdAt") : "") +
                (saved.Flag("unavailable") ? " (" + Word(ctx.Text("language"), "현재 열 수 없음", "unavailable") + ")" : "");
        });
    }

    private static string ChangedFiles(JObject entry, string? language)
    {
        var artifacts = entry.Child("artifacts");
        int omitted = artifacts.Int("omittedPathCount");
        if (artifacts.ArrayOf("files").Count == 0 && omitted == 0) return "";
        return "\n\n" + Word(language, "변경 파일", "Changed files") + "\n" +
            string.Join("\n", artifacts.Rows("files").Select(file => "- " + Code(file.Str("path")))) +
            (omitted > 0 ? "\n- " + Word(language, "생략된 경로", "Omitted paths") + " · " + omitted : "");
    }

    public static string RenderEntry(JObject entry, JObject ctx) =>
        PrivatePaths(EntryText(entry, ctx) + ChangedFiles(entry, ctx.Text("language")), ctx);
}
