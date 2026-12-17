using Desks;
using Newtonsoft.Json.Linq;
using System.Text.Json;
using System.Text.Json.Serialization;
using Desks.Files;

// A fake model alone does not prevent an isolated build/check from looking
// up the machine's Codex executable. Keep discovery opt-in for test services.
string[] liveFlags = ["DESKS_BUILD_COMMAND", "DESKS_BUILD_LIVE", "DESKS_LIVE_TEST",
    "DESKS_LIVE_CODEX", "DESKS_LIVE_CLAUDE", "DESKS_LIVE_JOINT"];
if (args is not ["--service"] || Environment.GetEnvironmentVariable("DESKS_NO_PROVIDERS") == "1" ||
    !liveFlags.Any(name => Environment.GetEnvironmentVariable(name) == "1"))
    Installed.DisableDiscovery();

if (args is ["--owned", var group, var file, .. var extra])
{
    await using var owned = new OwnedProcess(ProcessOutput.Start(file, extra), group);
    Console.WriteLine(await owned.Child.StandardOutput.ReadLineAsync());
    await Console.In.ReadLineAsync();
    // Simulate a host crash. The launcher must drain the process tree by itself.
    Environment.Exit(0);
    return;
}
if (args is ["--seed-notices", var folder])
{
    // The window test owns this temporary database. The host holds its owner lock.
    if (!Path.GetFileName(folder).StartsWith("desks-window-", StringComparison.Ordinal))
        throw new ArgumentException("Expected temporary smoke-test directory.");
    using var db = new Store(Path.Join(folder, "Desks", "desks.sqlite"), claimOwnership: false);
    var project = db.CreateProject(Documents.Obj(new { name = "Tray", folder }));
    foreach (string name in new[] { "First notice", "Second notice" })
    {
        var task = db.CreateTask(Documents.Obj(new { projectId = project["id"], name }));
        db.Submit(Documents.Obj(new { deskId = task["id"], provider = "claude", purpose = "design", prompt = "test", requestId = Documents.Uid() }));
        db.Finish(db.Claim()!.Str("id"), Documents.Obj(new { text = "finished" }));
        Console.WriteLine(task["id"]);
    }
    return;
}
if (args is ["--service"]) { await new ServiceFixture().Run(); return; }
if (args is ["--store"]) { await new StoreFixture().Run(); return; }

// Test process only. A batch contains inputs and IDs, never the expected results.
var options = new JsonSerializerOptions(JsonSerializerDefaults.Web)
{
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
};
var doc = await JsonSerializer.DeserializeAsync<Envelope>(Console.OpenStandardInput(), options);
if (doc is not { Version: 1 } || doc.Cases.Select(x => x.Id).Distinct().Count() != doc.Cases.Length)
    throw new InvalidDataException("Invalid test document");
var cases = new List<object>();
foreach (var row in doc.Cases)
{
    var input = row.Input;
    string Read(string key) => input.GetProperty(key).GetString()!;
    var data = Documents.ParseObject(input.GetRawText());
    JObject Object(string key) => data.Child(key) ?? throw new ArgumentException(key);
    object? result = row.Task switch
    {
        "files.path" => new { valid = FileNames.IsValid(Read("name")), @private = FileNames.IsPrivate(Read("name")) },
        "files.identity" => FileIdentity.Get(Read("path")),
        "files.suggest" => await References.Suggest(input.GetProperty("roots").Deserialize<SearchRoot[]>(options)!,
            Read("query"), new(input.TryGetProperty("abort", out var abort) && abort.GetBoolean())),
        "files.read" => await ReadFile(Read("root"), Read("name")),
        "files.archive" => await Archive.Inspect(Read("root"), Read("name"), Read("dir"), [1, 2, 3], true),
        "edits.protect" => EditProtection.Preserves(Read("base"), Read("external"), Read("current"), Read("proposal")),
        "edits.diff" => new { ranges = LineDiff.Ranges(Read("before"), Read("after")),
            diff = LineDiff.Unified(Read("before"), Read("after"), data.Int("context", 3), data.Int("limit", int.MaxValue)) },
        "execution.lease" => new { dispatch = ExecutionRules.CanDispatch(Object("state")),
            hold = ExecutionRules.HoldAfterStop(Object("state")) },
        "execution.cancel" => ExecutionRules.FailureStatus(data.Flag("uncertain"), data.Flag("aborted")),
        "flow.resume" => FlowRules.ResumeKind(data.Child("flow"), Object("run")),
        "build.intent" => ArtifactRules.EditStatus(data["before"], data["after"], data["current"]),
        "build.publish" => ArtifactRules.CanApply(Object("build"), Object("attempt"), data.Long("decisionVersion"), data.Rows("decisions")),
        "storage.identity" => StorageRules.SameInstruction(Object("existing"), Object("first"), Object("request")),
        "storage.publication" => StorageRules.PublicationAction(data.Text("state")),
        "requests.publish" => Publication.FailureAction(data.Text("code"), data.Flag("retried"), data.Flag("recovering")),
        "api.origin" => RequestRules.AcceptsOrigin(data.Text("origin"), Object("headers").Text("host"),
            Object("headers").Text("origin"), Object("headers").Text("sec-fetch-site")),
        "storage.open" => OpenStore(Read("file"), data.Text("locale")),
        "providers.offline" => await CheckOffline(Read("provider")),
        "notebook.search" => NotebookSearch.SearchText(Read("kind"), Read("text")),
        _ => throw new ArgumentException("No implementation for " + row.Task)
    };
    cases.Add(new Dictionary<string, object?> { ["id"] = row.Id, ["result"] = result });
}
Console.WriteLine(JsonSerializer.Serialize(new { version = 1, cases }, options));

static async Task<bool> CheckOffline(string provider)
{
    // A cancelled token prevents any OS lookup even if the guard regresses.
    try { await Installed.Find(provider, ct: new CancellationToken(true)); return false; }
    catch (DeskError e) when (e.Code == "DESKS_PROVIDERS_DISABLED") { return true; }
}

static async Task<object> ReadFile(string root, string name)
{
    try
    {
        byte[] bytes = await References.Read(root, name);
        var text = References.Decode(bytes);
        return new { length = bytes.Length, text = text?.Length > 50 ? "long" : text };
    }
    catch (Exception e) { return new { error = e.Message }; }
}

static object OpenStore(string file, string? locale)
{
    try
    {
        using var db = new Store(file, locale);
        return new { language = db.Language };
    }
    catch (DeskError error) { return new { error = error.Message }; }
}

internal record Envelope(int Version, Case[] Cases);
internal record Case(string Id, string Task, JsonElement Input);
