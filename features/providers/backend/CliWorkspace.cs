namespace Desks;

// The temporary directory and its tool server share the lifetime of one call.
internal sealed class CliWorkspace : IAsyncDisposable
{
    private readonly FileIdentity root;
    private ToolEndpoint? endpoint;
    private bool schemaWritten;
    public string Folder => root.Actual;
    public CliWorkspace(string purpose, string? parent = null)
    {
        var dir = parent == null ? Directory.CreateTempSubdirectory("desks-" + purpose + "-") :
            Directory.CreateDirectory(Path.Join(parent, "desks-" + purpose + "-" + Uid()));
        root = FileIdentity.Get(dir.FullName);
    }

    public async Task Tools(JObject run, ToolSet tools, CancellationToken ct)
    {
        if (tools.Entries.Count == 0) return;
        endpoint = new ToolEndpoint(tools);
        string url = await endpoint.Start(ct);
        run.Assign(new { buildToolNames = tools.Entries.Keys, buildTools = new { type = "http", url } });
    }

    public async Task<JObject> Invoke(Turn turn, string prompt, string[]? command, JObject? schema = null)
    {
        var run = turn.Run;
        var ct = turn.Cancellation;
        ct.ThrowIfCancellationRequested();
        command ??= await Installed.Find(run.Str("provider"), run.Str("language", "ko"), ct: ct);
        if (!schemaWritten && run.Text("provider") == "codex" && !run.Flag("build"))
        {
            schema ??= Answers.Schema(run);
            await using var file = new FileStream(Path.Join(Folder, "response.json"), FileMode.CreateNew, FileAccess.Write, FileShare.None);
            await file.WriteAsync(System.Text.Encoding.UTF8.GetBytes(Json(schema)), ct);
            schemaWritten = true;
        }
        return await Invocation.Run(turn, command, Folder, prompt);
    }

    public async ValueTask DisposeAsync()
    {
        try { if (endpoint != null) await endpoint.DisposeAsync(); }
        finally
        {
            try
            {
                if (FileIdentity.Get(Folder).RepositoryId == root.RepositoryId) Directory.Delete(Folder, true);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                Console.Error.WriteLine("임시 실행 폴더 정리 실패 " + e.Message);
            }
        }
    }
}
