namespace Desks;

internal delegate Task<JObject> ReadInventory(string folder, string language, CancellationToken ct);
internal delegate Task<JToken> SuggestSkills(string provider, string folder, string language, CancellationToken ct);

internal sealed partial class Server
{
    private readonly object extensions = new();
    private readonly Dictionary<string, Task> checking = [];
    private readonly Dictionary<string, string> checkErrors = [];
    private readonly Dictionary<(string Folder, string Provider, string Locale), Task<JToken>> skills = [];

    private Task<JToken> Suggestions(string provider, string project, string? desk)
    {
        if (!Provider(provider)) throw new DeskError("스킬을 조회할 AI를 선택해 주세요.");
        string folder = store.DeskFolder(project, desk), language = Language;
        var key = (folder, provider, language);
        lock (extensions)
        {
            if (skills.TryGetValue(key, out var active)) return active;
            var task = Task.Run(async () =>
            {
                try { return await services.Suggest(provider, folder, language, stopping.Token); }
                finally { lock (extensions) skills.Remove(key); }
            });
            skills[key] = task;
            return task;
        }
    }

    private JObject ExtensionState(string scope)
    {
        lock (extensions)
        {
            var state = store.ExtensionState(scope);
            if (checking.ContainsKey(scope)) state["checking"] = true;
            if (checkErrors.TryGetValue(scope, out var error)) state["checkError"] = error;
            return state;
        }
    }

    private async Task CheckExtensions(HttpContext context, JObject data)
    {
        string scope = data.Str("scope");
        string folder = scope.Length != 0 ? store.ProjectFolder(scope) : Installed.RuntimeDirectory;
        Task current;
        lock (extensions)
        {
            if (!checking.TryGetValue(scope, out current!))
            {
                checkErrors.Remove(scope);
                current = Task.Run(async () =>
                {
                    try { store.SaveExtensionChecks(scope, await services.Inventory(folder, Language, stopping.Token)); }
                    catch (Exception e)
                    {
                        lock (extensions) checkErrors[scope] = e.Message.Length == 0 ? Messages.Format(Language, "설치 목록을 갱신하지 못했어요.") : e.Message;
                    }
                    finally
                    {
                        lock (extensions) checking.Remove(scope);
                        events.Extensions();
                    }
                });
                checking.Add(scope, current);
                events.Extensions();
            }
        }
        if (Equal(data["background"], true))
        {
            await Reply(context, new { result = new { accepted = true } }, 202);
            return;
        }
        await current;
        lock (extensions)
            if (checkErrors.TryGetValue(scope, out var error)) throw new DeskError(error);
        await Reply(context, new { result = store.ExtensionState(scope) });
    }

    private Task ExtensionJobs()
    {
        lock (extensions) return Task.WhenAll(checking.Values);
    }
}
