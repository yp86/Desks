using System.ComponentModel;
using System.Text;

namespace Desks;

internal static class AttachmentContent
{
    private static readonly object Gate = new();
    private static readonly Dictionary<string, Task<string?>> Pending = [];
    private static readonly Dictionary<string, string> Recent = [];
    private static readonly LinkedList<string> Order = [];

    internal static async Task<string?> Extract(byte[] bytes, string? temporaryRoot = null)
    {
        var dir = temporaryRoot == null ? Directory.CreateTempSubdirectory("desks-pdf-").FullName :
            Directory.CreateDirectory(Path.Join(temporaryRoot, "desks-pdf-" + Uid())).FullName;
        var pdf = Path.Join(dir, Uid() + ".pdf");
        try
        {
            await File.WriteAllBytesAsync(pdf, bytes);
            var commands = new List<string> { "pdftotext" };
            if (OperatingSystem.IsWindows()) commands.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                "Git", "mingw64", "bin", "pdftotext.exe"));
            foreach (var command in commands)
            {
                try
                {
                    var info = ProcessOutput.Start(command, ["-enc", "UTF-8", pdf, "-"], dir);
                    var result = await ProcessOutput.Run(info, 12000, 512 * 1024);
                    return result.ExitCode == 0 && !string.IsNullOrWhiteSpace(result.Stdout) ? result.Stdout : null;
                }
                catch (Win32Exception e) when (e.NativeErrorCode == 2) { }
                catch (Exception e) when (e is TimeoutException or IOException or Win32Exception) { return null; }
            }
            return null;
        }
        finally
        {
            try { File.Delete(pdf); Directory.Delete(dir); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
    }

    public static async Task<string?> Pdf(byte[] bytes, Func<byte[], Task<string?>>? extract = null)
    {
        string key = Archive.Digest(bytes);
        async Task<string?> Read()
        {
            await Task.Yield();
            var value = extract == null ? await Extract(bytes) : await extract(bytes);
            return string.IsNullOrWhiteSpace(value) ? null : value;
        }
        Task<string?> job;
        lock (Gate)
        {
            if (Recent.TryGetValue(key, out var value))
            {
                Order.Remove(key);
                Order.AddLast(key);
                return value;
            }
            if (!Pending.TryGetValue(key, out var task)) Pending[key] = task = Read();
            job = task;
        }
        try
        {
            string? text = await job;
            lock (Gate)
            {
                if (text != null && Recent.TryAdd(key, text))
                {
                    Order.AddLast(key);
                    if (Order.Count > 32) { Recent.Remove(Order.First!.Value); Order.RemoveFirst(); }
                }
            }
            return text;
        }
        finally { lock (Gate) { if (Pending.GetValueOrDefault(key) == job) Pending.Remove(key); } }
    }

    public static byte[] Bytes(JToken? token) => token switch
    {
        { Type: JTokenType.Bytes } => (byte[])token!,
        { Type: JTokenType.String } => Convert.FromBase64String(token.ToString()),
        JArray array => array.Values<byte>().ToArray(),
        JObject obj => obj.ArrayOf("data").Values<byte>().ToArray(),
        _ => []
    };

    public static async Task<JArray> Blocks(JArray files, string provider, Func<byte[], Task<string?>>? extract = null)
    {
        var blocks = new JArray();
        void Text(string text) => blocks.Add(Obj(new { type = "text", text }));
        foreach (var file in files.OfType<JObject>())
        {
            byte[] bytes = Bytes(file["bytes"]);
            string mime = file.Str("mime");
            Text("[참고 자료 · " + file.Str("name") + "]");
            if (mime == "text/plain") Text(Encoding.UTF8.GetString(bytes));
            else if (provider == "claude")
                blocks.Add(Obj(new { type = mime == "application/pdf" ? "document" : "image",
                    source = new { type = "base64", media_type = mime, data = Convert.ToBase64String(bytes) } }));
            else if (mime.StartsWith("image/")) blocks.Add(Obj(new { type = "image", url = "data:" + mime + ";base64," + Convert.ToBase64String(bytes) }));
            else Text(await Pdf(bytes, extract) ?? throw new DeskError(file.Str("name") + "의 PDF 텍스트를 읽지 못했어요. 페이지 이미지를 첨부해 주세요."));
        }
        return blocks;
    }
}
