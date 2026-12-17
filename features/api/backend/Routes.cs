namespace Desks;

internal sealed partial class Server
{
    private const int PreviewLimit = 2 * 1024 * 1024;

    private static JObject Parameters(IQueryCollection query) =>
        new(query.Select(item => new JProperty(item.Key, item.Value.FirstOrDefault())));

    private async Task Query(HttpContext context, string route)
    {
        var query = context.Request.Query;
        string? Get(string key) => query[key].FirstOrDefault();
        string project = Get("projectId") ?? "", run = Get("runId") ?? "";
        string? desk = Get("deskId");
        long after = long.TryParse(Get("after"), out var n) ? n : 0;
        var ct = context.RequestAborted;
        object? value;
        switch (route)
        {
            case "/api/health": value = new { app = "Desks", protocol = Protocol, language = Language }; break;
            case "/api/events": await events.Subscribe(context); return;
            case "/api/state": value = State(desk); break;
            case "/api/entry":
                var entry = store.GetEntry(Get("id")) ?? throw new DeskError("기록을 찾을 수 없어요.", status: 404);
                value = new { entry };
                break;
            case "/api/merge-view": value = await pool.Merges.View(project, Get("repositoryId") ?? ""); break;
            case "/api/merge-diff": value = await pool.Merges.Diff(Parameters(query)); break;
            case "/api/repository-options": value = await Repositories.Options(store.ProjectFolder(project), ct); break;
            case "/api/export": value = await NotebookMarkdown.Export(store, Parameters(query), origin!, ct: ct); break;
            case "/api/project-file": await ProjectFile(context); return;
            case "/api/file-suggestions":
                var roots = store.ProjectReferenceFolders(project).Select(f => new SearchRoot(f.Str("path"), f.Str("name"), f.Str("path")))
                    .Prepend(new("project", "", store.DeskFolder(project, desk)));
                var matches = await References.Suggest(roots, Get("query") ?? "", ct);
                value = new { files = matches.Files.Select(m => new { root = m.Root, path = m.Path, folder = m.Folder }), truncated = matches.Truncated };
                break;
            case "/api/skill-suggestions": value = await Suggestions(Get("provider") ?? "", project, desk); break;
            case "/api/extensions": value = ExtensionState(Get("scope") ?? ""); break;
            case "/api/work-pattern": value = pool.PatternView(project); break;
            case "/api/weekly-usage": value = await WeeklyUsage(); break;
            case "/api/activities": value = new { entries = store.Activities(run, after) }; break;
            case "/api/progress": value = new { entries = store.Progress(run, after) }; break;
            case "/api/cli-output": value = new { entries = store.CliOutput(run, after) }; break;
            case "/api/run-usage":
                var usage = Obj(new { calls = store.UsageForRun(run) });
                if (Get("includeTask") == "1") usage["taskUsage"] = store.TaskUsageForRun(run);
                value = usage;
                break;
            case "/api/skills": value = new { skills = store.Skills(run), subagents = store.Subagents(run),
                subagentCoverageLimited = store.SubagentCoverageLimited(run) }; break;
            case "/api/designStep": value = store.DesignDetail(Get("id") ?? "", Obj(new { publicView = true })); break;
            case "/api/buildDetail": value = await BuildDetail(Parameters(query), ct); break;
            case "/api/consensusReview": value = store.ConsensusReview(run); break;
            case "/api/ledger": value = new { issues = store.Ledger(run) }; break;
            case "/api/attachment":
                var file = store.Attachment(Get("id"), desk, query.ContainsKey("preview") ? PreviewLimit : null)
                    ?? throw new DeskError("첨부를 찾을 수 없어요.", status: 404);
                if (file["bytes"].Missing()) { context.Response.StatusCode = 204; return; }
                var res = context.Response;
                res.ContentType = file.Str("mime");
                res.Headers.ContentDisposition = (res.ContentType.StartsWith("image/", StringComparison.Ordinal) ? "inline" : "attachment") +
                    "; filename*=UTF-8''" + Uri.EscapeDataString(file.Str("name"));
                await res.Body.WriteAsync(AttachmentContent.Bytes(file["bytes"]), ct);
                return;
            default:
                // Keep previously published script URLs working. Redirecting to
                // the module URL also preserves the base of relative imports.
                if (AssetAliases.Text(route) is { } target && Assets.Text(target) != null)
                {
                    context.Response.Redirect(target);
                    return;
                }
                if (Assets.Text(route) is not { } asset) throw MissingRoute;
                await Asset(context, asset);
                return;
        }
        await Reply(context, value);
    }
}
