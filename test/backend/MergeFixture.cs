using Desks;
using Newtonsoft.Json.Linq;
using static Desks.Documents;

internal sealed partial class ServiceFixture
{
    internal sealed partial class Job
    {
        private async Task<JObject> Query(JObject request, ToolSet tools, CancellationToken token, Action<JObject>? usage)
        {
            await using var endpoint = new ToolEndpoint(tools);
            var url = await endpoint.Start(token);
            var answer = await Ask("query", new { request, names = tools.Entries.Keys, url }, token);
            return answer.Child("value") ?? new();
        }

        private async Task<JObject> RunCheck(string folder, string[] argv, CancellationToken token, string? group, string temp, int timeout) =>
            (await Ask("runCommand", new { folder, argv, processGroup = group, temporaryDirectory = temp, timeoutMs = timeout }, token)).Child("value")!;

        private async Task<object?> Merge(string method)
        {
            string root = data.Str("root");
            var repo = data.Child("repo") ?? new();
            var preview = data.Child("preview") ?? new();
            var input = data.Child("input") ?? new();
            switch (method)
            {
                case "merge.approve": return await MergeChecks.Approve(data.Str("folder"), data.Str("sha"),
                    data.Rows("templates").ToList(), data["selections"], ct);
                case "merge.recommend": return await MergeChecks.Recommend(data, Query, ct);
                case "merge.run": return await MergeChecks.Run(data.Str("folder"), data.Str("sha"), data.Rows("checks").ToList(), ct,
                    value => { Notify("onUpdate", value); return Task.CompletedTask; }, data.Text("processGroup"), data.Flag("custom") ? RunCheck : null);
                case "merge.overview": return await MergeGit.Overview(root, repo);
                case "merge.commit": return await MergeGit.Commit(root, repo, input);
                case "merge.start": return await MergeGit.Start(root, repo, preview);
                case "merge.conflict": return await MergeGit.Conflict(root, repo, preview);
                case "merge.resolve": return await MergeGit.Resolve(root, repo, preview, input);
                case "merge.finish": return await MergeGit.Finish(root, repo, preview, data.Text("guard"), data.Text("digest"));
                case "merge.abort": await MergeGit.Abort(root, repo, preview, data.Text("guard")); return true;
                case "merge.apply": return await MergeGit.Apply(root, repo, preview, data.Str("head"));
                case "merge.recovered": return await MergeGit.RecoveredHead(root, repo, preview);
                default: throw new ArgumentException(method);
            }
        }
    }
}
