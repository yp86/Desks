using Desks;
using Desks.Files;
using static Desks.Documents;

internal sealed partial class ServiceFixture
{
    internal sealed partial class Job
    {
        private async Task<object?> Files(string method)
        {
            string root = data.Str("root"), dir = data.Str("dir");
            switch (method)
            {
                case "files.capture": return await WorkspaceFiles.Capture(root, dir, ct);
                case "files.blob": return await WorkspaceFiles.Blob(dir, data["state"], ct);
                case "files.text": return await WorkspaceFiles.Text(dir, data.Str("text"), ct);
                case "files.current": return await WorkspaceFiles.Current(root, data.Strings("names"), data.Flag("bytes"), ct);
                case "files.read": return await References.Read(root, data.Str("path"), ct: ct);
                case "files.suggest":
                case "files.combine":
                    var list = method == "files.combine"
                        ? References.Combine(data["lists"]!.ToObject<List<Suggestion>[]>()!)
                        : await References.Suggest(data["roots"]!.ToObject<SearchRoot[]>()!, data.Str("query"),
                            data.Flag("aborted") ? new CancellationToken(true) : ct);
                    return new
                    {
                        files = list.Files.Select(f => new { root = f.Root, folder = f.Folder, path = f.Path }),
                        truncated = list.Truncated
                    };
                case "files.tools":
                case "files.call":
                    var tools = new ToolSet();
                    ReferenceTools.Folders(tools, data.Rows("folders").ToList(), ct);
                    return method == "files.tools" ? tools.Entries.Keys : await tools.Entries[data.Str("name")].Call(data.Child("input")!);
                default: throw new MissingMethodException(method);
            }
        }
    }
}
