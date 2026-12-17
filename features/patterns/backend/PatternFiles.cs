using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;

namespace Desks;

internal static class PatternFiles
{
    public static string[] Write(string path, JObject materials, List<JObject> decisions)
    {
        string parent = Path.GetDirectoryName(path)!;
        Directory.CreateDirectory(parent);
        if (!FileIdentity.Get(parent).At(parent) || Path.Exists(path)) throw new IOException("분석 자료를 보관할 폴더를 확인해 주세요.");
        Directory.CreateDirectory(path);
        var names = new List<string>();
        void Save(string name, object data)
        {
            if (!FileIdentity.Get(path).At(path)) throw new IOException("분석 자료를 보관할 폴더를 확인해 주세요.");
            using var stream = new FileStream(Path.Join(path, name), FileMode.CreateNew, FileAccess.Write, FileShare.None);
            using var writer = new StreamWriter(stream, new UTF8Encoding(false));
            using var output = new JsonTextWriter(writer) { Formatting = Formatting.Indented, Indentation = 1 };
            JsonSerializer.CreateDefault().Serialize(output, data);
            names.Add(name);
        }
        Save("index.json", new { cutoffSeq = materials["cutoffSeq"], notebooks = materials["index"], handoffs = materials["handoffs"] });
        Save("decisions.json", decisions.Select(d => d.Pick("id", "version", "text")));
        int index = 0;
        foreach (var book in materials.Rows("notebooks")) Save("notebook-" + (++index) + ".json", book);
        return names.ToArray();
    }

    public static void Clean(string folder, string? token = null)
    {
        try
        {
            if (!Directory.Exists(folder) || !FileIdentity.Get(folder).At(folder)) return;
            foreach (string path in token == null ? Directory.EnumerateDirectories(folder) : [Path.Join(folder, token)])
            {
                if (!Guid.TryParseExact(Path.GetFileName(path), "D", out _) || !Directory.Exists(path) || !FileIdentity.Get(path).At(path)) continue;
                foreach (string file in Directory.EnumerateFiles(path))
                {
                    if (!Regex.IsMatch(Path.GetFileName(file), @"^(?:index|decisions|notebook-[0-9]+)\.json\z")) continue;
                    if (FileIdentity.Get(file) is { Regular: true } identity && identity.At(file)) File.Delete(file);
                }
                if (!Directory.EnumerateFileSystemEntries(path).Any()) Directory.Delete(path);
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}
