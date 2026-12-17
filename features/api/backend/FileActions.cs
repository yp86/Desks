using System.Text.RegularExpressions;

namespace Desks;

internal sealed partial class Server
{
    private FileLocation Location(JObject data)
    {
        string project = data.Str("projectId"), name = data.Str("path");
        string? root = data.Text("root");
        if (!data["root"].Missing() && root == null) return new(null, null, name);
        if (root != null && root != "project")
        {
            var selected = store.ProjectReferenceFolders(project).FirstOrDefault(f => FileNames.Comparer.Equals(f.Text("path"), root));
            return new(selected.Text("path"), root, name);
        }
        string folder = store.DeskFolder(project, data.Text("deskId"));
        if (root == null && FileLocation.Valid(name))
        {
            string target = Path.GetFullPath(name, folder);
            if (!FileNames.Contains(folder, target))
            {
                var outside = store.ProjectReferenceFolders(project).FirstOrDefault(f => FileNames.Contains(f.Str("path"), target));
                if (outside.Text("path") is { } reference) return new(reference, reference, Path.GetRelativePath(reference, target));
            }
        }
        return new(folder, root, name);
    }

    private static DeskError FileMissing => new("프로젝트에서 해당 파일을 찾지 못했어요.", status: 404);

    private async Task<object> FileAction(HttpContext context, string action, JObject data)
    {
        if (action is "openFileFolder" or "runProjectFile" && context.Request.Headers.Origin.ToString() != origin)
            throw new DeskError("Desks 창에서 다시 열어 주세요.", status: 403);
        if (action == "runProjectFile")
        {
            const string invalid = "공책의 작업 폴더에 있는 .exe 파일만 실행할 수 있어요.";
            if (!data["root"].Missing() && data.Text("root") != "project") throw new DeskError(invalid);
            string folder = store.DeskFolder(data.Str("projectId"), data.Text("deskId"));
            var target = FileLocation.Project(folder, data.Str("path")) ?? throw FileMissing;
            if (!target.Actual.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) || !data.Str("path").EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                throw new DeskError(invalid);
            await services.RunExecutable(target.Actual);
            return new { ok = true };
        }
        if (action == "openMarkdown" && data.Text("app") is not ("chrome" or "system" or "vscode"))
            throw new DeskError("파일을 열 프로그램을 선택해 주세요.");
        var location = Location(action == "openFileFolder" ? Parameters(context.Request.Query) : data);
        var file = location.Resolve();
        if (action == "openFileFolder")
        {
            string target = file?.Actual ?? location.DirectoryFor() ?? throw new DeskError("링크가 가리키는 폴더를 찾을 수 없어요.", status: 404);
            await services.Reveal(target, file != null);
            return true;
        }
        if (action == "revealAudio")
        {
            if (file == null || !file.Actual.EndsWith(".wav", StringComparison.OrdinalIgnoreCase))
                throw new DeskError("프로젝트에서 해당 WAV 파일을 찾지 못했어요.", status: 404);
            await services.Reveal(file.Actual, true);
            return true;
        }
        if (file == null) throw FileMissing;
        string line = data["line"]?.ToString() ?? "";
        if (line != "" && (!Regex.IsMatch(line, @"^[0-9]+\z") || !long.TryParse(line, out var n) || n is < 1 or > 9007199254740991))
            throw new DeskError("문서의 줄 번호를 확인해 주세요.");
        string app = data.Str("app");
        if (app == "chrome")
        {
            var url = DocumentPreview.Link(data.Str("projectId"), Path.GetRelativePath(location.Folder!, file.Actual),
                data.Text("deskId"), location.Root, line, data.Str("hash").TrimStart('#'));
            await services.OpenMarkdown(app, [new Uri(origin + url).AbsoluteUri]);
        }
        else if (app == "system")
        {
            if (Store.Runnable(Path.GetExtension(file.Actual.TrimEnd('.', ' ')).TrimStart('.')))
                throw new DeskError("실행 파일은 Windows 기본 앱으로 열 수 없어요.");
            await services.OpenMarkdown(app, [file.Actual]);
        }
        else await services.OpenMarkdown(app, line == "" ? [file.Actual] : ["--goto", file.Actual + ":" + line]);
        return new { ok = true };
    }
}
