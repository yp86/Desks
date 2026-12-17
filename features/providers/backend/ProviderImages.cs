using System.Text.RegularExpressions;

namespace Desks;

// Only completed provider events can supply image data. Model text is never a file path.
internal sealed class ProviderImages(string? directory = null)
{
    private const int MaxBytes = 16 * 1024 * 1024;
    private readonly Dictionary<string, JObject> items = [];
    private long retained;
    private bool omitted;

    public void Add(JObject? item)
    {
        if (item == null || item.Text("type") is not ("imageGeneration" or "image_generation") ||
            item.Text("status") != "completed" || item.Text("id") is not { Length: > 0 } id || items.ContainsKey(id)) return;
        int size = item.Str("result").Length;
        if (items.Count >= 16 || retained + size > 48 * 1024 * 1024) { omitted = true; return; }
        items.Add(id, item.Pick("id", "savedPath", "result"));
        retained += size;
    }

    private async Task<byte[]> Saved(string? saved, string? thread, string name)
    {
        if (saved == null || !Path.IsPathFullyQualified(saved) || !Guid.TryParseExact(thread, "D", out _))
            throw new InvalidDataException();
        string home = directory ?? Discovery.Home;
        string path = Path.Join(FileIdentity.Get(home).Actual, "generated_images", thread, name);
        if (!FileNames.Comparer.Equals(Path.GetFullPath(saved), Path.GetFullPath(Path.Join(home, "generated_images", thread, name)))
            && !FileNames.Comparer.Equals(Path.GetFullPath(saved), path)) throw new InvalidDataException();
        var prior = FileIdentity.Get(saved);
        if (!prior.At(path) || !prior.Regular || prior.Links != 1 || prior.Length > MaxBytes) throw new InvalidDataException();
        await using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 16384, true);
        if (FileIdentity.Get(file.SafeFileHandle) != prior) throw new InvalidDataException();
        var bytes = new byte[prior.Length];
        await file.ReadExactlyAsync(bytes);
        if (FileIdentity.Get(file.SafeFileHandle) != prior) throw new InvalidDataException();
        return bytes;
    }

    private async Task<(string Name, byte[] Bytes)> Read(JObject item, string? thread)
    {
        var saved = item.Text("savedPath");
        string name = saved == null ? item.Str("id") + ".png" : Path.GetFileName(saved);
        if (!Regex.IsMatch(name, @"^[a-zA-Z0-9_.-]{1,180}\.(?:png|jpe?g|webp)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
            throw new InvalidDataException();
        string ext = Path.GetExtension(name)[1..].ToLowerInvariant();
        if (item.Text("result") is { Length: > 0 } result)
        {
            if (result.Length > 4 * ((MaxBytes + 2) / 3)) throw new InvalidDataException();
            try
            {
                var bytes = Convert.FromBase64String(result);
                if (bytes.Length > MaxBytes) throw new InvalidDataException();
                if (Images.ImageType(ext, bytes) != null) return (name, bytes);
            }
            catch (FormatException) { }
        }
        byte[] content = await Saved(saved, thread, name);
        if (Images.ImageType(ext, content) == null) throw new InvalidDataException();
        return (name, content);
    }

    public async Task<JObject> Attach(JObject result, string? thread, string language)
    {
        var images = new JArray();
        int total = 0;
        foreach (var item in items.Values)
        {
            try
            {
                var (name, bytes) = await Read(item, thread);
                if (total + bytes.Length > 32 * 1024 * 1024) throw new InvalidDataException();
                images.Add(Obj(new { name, bytes }));
                total += bytes.Length;
            }
            catch (Exception) { omitted = true; }
        }
        if (omitted) result["text"] = result.Str("text") + "\n\n" +
            Messages.Format(language, "일부 생성 이미지를 공책에 첨부하지 못했어요. 이미지 형식과 크기를 확인해 주세요.");
        if (images.Count > 0) result["generatedImages"] = images;
        return result;
    }
}
