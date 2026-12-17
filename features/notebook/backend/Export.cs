using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Desks;

internal static partial class NotebookMarkdown
{
    private sealed record Asset(string Name, byte[]? Bytes, FileLocation? Location, FileIdentity? File);

    private static string SafeName(string name)
    {
        string safe = Regex.Replace(name, """[<>:"/\\|?*\x00-\x1f]""", "_").Trim().Clip(100).TrimEnd('.', ' ');
        return safe == "" || Regex.IsMatch(safe, @"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", RegexOptions.IgnoreCase)
            ? "_" + safe : safe;
    }

    public static async Task<JObject> Export(Store store, JObject data, string origin, string? folder = null, CancellationToken ct = default)
    {
        bool Flag(string key, bool fallback) => data[key].Missing() ? fallback : Equal(data[key], true) || data.Text(key) == "1";
        var options = Obj(new
        {
            progress = Flag("progress", false), activity = Flag("activity", false), files = Flag("files", true), instruction = Flag("instruction", true)
        });
        string? entry = data.Flag("entryId") ? data.Text("entryId") : null;
        var notebook = store.ExportNotebookData(data.Str("deskId"), entry, options);
        var now = DateTimeOffset.Now;
        string source = Notebook(notebook, options, entry != null, now);
        if (folder == null) return Obj(new { markdown = FormatLinks(source, notebook, null, "", store, origin).Text });

        var location = FileIdentity.Get(folder);
        if (!location.Directory) throw new DeskError("내보낼 폴더를 확인해 주세요.");
        folder = location.Actual;
        string prefix = SafeName(notebook.Child("task").Str("name")) + "-" + now.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
        for (int n = 1; ; n++)
        {
            ct.ThrowIfCancellationRequested();
            string stem = prefix + (n == 1 ? "" : "-" + n);
            string path = Path.Join(folder, stem + ".md"), assets = Path.Join(folder, stem + ".assets");
            if (Path.Exists(assets) || Path.Exists(path)) continue;
            var formatted = FormatLinks(source, notebook, folder, stem, store, origin);
            string draft = Path.Join(folder, ".desks-" + Uid());
            var written = new List<(string Name, string Id)>();
            string? directoryId = null, outputId = null;
            bool success = false, moved = false;
            try
            {
                if (FileIdentity.Get(folder).RepositoryId != location.RepositoryId) throw new IOException("내보낼 폴더가 바뀌었어요.");
                FileStream output;
                try { output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None); }
                catch (IOException) when (Path.Exists(path)) { continue; }
                await using (output)
                {
                    outputId = FileIdentity.Get(output.SafeFileHandle).Id;
                    if (formatted.Assets.Count > 0)
                    {
                        Directory.CreateDirectory(draft);
                        var dir = FileIdentity.Get(draft);
                        if (!dir.At(draft)) throw new IOException("연결된 경로에는 내보낼 수 없어요.");
                        directoryId = dir.Id;
                        foreach (var asset in formatted.Assets)
                        {
                            await using var image = new FileStream(Path.Join(draft, asset.Name), FileMode.CreateNew, FileAccess.Write, FileShare.None);
                            written.Add((asset.Name, FileIdentity.Get(image.SafeFileHandle).Id));
                            if (asset.Bytes != null) await image.WriteAsync(asset.Bytes, ct);
                            else
                            {
                                await using var sourceFile = asset.Location!.Open(asset.File!);
                                await sourceFile.CopyToAsync(image, ct);
                                if (FileIdentity.Get(sourceFile.SafeFileHandle) != asset.File) throw new IOException("파일이 바뀌었어요. 다시 조회해 주세요.");
                            }
                        }
                        Directory.Move(draft, assets);
                        moved = true;
                    }
                    await output.WriteAsync(Encoding.UTF8.GetBytes(formatted.Text), ct);
                }
                success = true;
                return Obj(new { path });
            }
            finally
            {
                // Roll back only files created by this attempt. Leave concurrent user edits alone.
                if (!success)
                {
                    static void Remove(string file, string? id, bool directory = false)
                    {
                        if (id == null) return;
                        try
                        {
                            if (FileIdentity.Get(file) is var actual && actual.Id == id && actual.At(file))
                            {
                                if (directory) Directory.Delete(file);
                                else File.Delete(file);
                            }
                        }
                        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
                    }
                    string parent = moved ? assets : draft;
                    foreach (var item in written) Remove(Path.Join(parent, item.Name), item.Id);
                    Remove(parent, directoryId, true);
                    Remove(path, outputId);
                }
            }
        }
    }
}
