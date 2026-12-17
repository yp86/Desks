using static Desks.WorkspaceFiles;

namespace Desks;

internal static class IntentRecovery
{
    private static bool Occupied(string root, string name)
    {
        string entry = root;
        var parts = FileNames.RequireValid(name).Split('/');
        for (int i = 0; i < parts.Length; i++)
        {
            entry = Path.Join(entry, parts[i]);
            try
            {
                var attrs = File.GetAttributes(entry);
                if (!attrs.HasFlag(FileAttributes.Directory) || attrs.HasFlag(FileAttributes.ReparsePoint) || i == parts.Length - 1)
                    return true;
            }
            catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return false; }
        }
        return false;
    }

    public static List<JObject> Compare(JObject intent, JObject files, string root)
    {
        var rows = new List<JObject>();
        foreach (string path in intent.Strings("paths"))
        {
            var current = files.Child(path);
            if (current == null && Occupied(root, path)) current = Obj(new { kind = "excluded" });
            var status = current.Text("kind") == "excluded" ? "excluded" :
                ArtifactRules.EditStatus(intent.Child("before")?[path], intent.Child("after")?[path], current);
            rows.Add(Obj(new { path, current, status }));
        }
        return rows;
    }

    internal static void Revoke(JObject intent)
    {
        try { File.Delete(intent.Str("grant")); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        { throw new DeskError("이전 적용기의 종료 확인이 필요해요.", "holdsLease"); }
    }

    public static void Retire(Store store, string id)
    {
        Store.RetireProcesses(store.WorkerGroup(id));
        if (store.BuildState(id).Text("pending") is { } pending)
            Revoke(store.BuildRecord(id, pending).Child("body")!);
    }

    public static async Task<JObject> CancelledFiles(Store store, string id, string dir, CancellationToken ct = default)
    {
        Retire(store, id);
        var s = store.BuildState(id);
        var ids = s.Strings("partialIntents").Append(s.Text("pending")).OfType<string>().Distinct().ToArray();
        string projectFolder = store.RunFolder(id);
        string? workspace = s.Text("workspace") is { } name ? Path.Combine(dir, name) : null;
        if (ids.Length == 0) return Obj(new { projectFolder, workspace, files = new JArray() });
        var archive = await Capture(projectFolder, dir, ct);
        var entries = new Dictionary<string, JObject>();
        foreach (var intent in ids)
            foreach (var row in Compare(store.BuildRecord(id, intent).Child("body")!, archive.Child("files")!, projectFolder))
                entries[row.Str("path")] = row.Assign(new { intent });
        return Obj(new { projectFolder, workspace, intents = ids, files = entries.Values, comparedAt = Now() });
    }
}
