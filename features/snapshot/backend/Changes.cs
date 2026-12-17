using System.Text;
using Desks.Snapshot;

namespace Desks;

internal sealed record Original(string? Content, string? Stamp);
internal sealed record ChangeStart(string Folder, string Prefix, string Base, Dictionary<string, Original> Dirty,
    HashSet<string> Uncompared, string? Note = null);

internal static partial class Changes
{
    public const string Omitted = "[크기·형식 또는 파일 경로 제한으로 내용 제외]";
    public const int PathLimit = 1000;
    private const int FileLimit = 128 * 1024, TotalLimit = 1024 * 1024, PatchLimit = 100, CompareLimit = Archive.FileLimit;

    private static string Text(byte[] bytes, int limit)
    {
        if (bytes.Length > limit || bytes.Contains((byte)0) || !System.Text.Unicode.Utf8.IsValid(bytes)) return Omitted;
        string content = Encoding.UTF8.GetString(bytes).Replace("\r\n", "\n");
        return content.StartsWith('\uFEFF') ? content[1..] : content;
    }

    private static async Task<string?> Current(string folder, string name, int limit, CancellationToken ct)
    {
        if (FileNames.IsPrivate(name) || !FileNames.IsValid(name)) return Omitted;
        try
        {
            if (FileIdentity.Get(Path.Join(folder, name)).Length > limit) return Omitted;
            var state = await Archive.Inspect(folder, name, includeBytes: true, ct: ct);
            return state == null ? null : state.Bytes == null ? Omitted : Text(state.Bytes, limit);
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return null; }
        catch (Exception) when (!ct.IsCancellationRequested) { return Omitted; }
    }

    private static string? Stamp(string folder, string name)
    {
        try { return FileNames.IsValid(name) ? FileIdentity.Get(Path.Join(folder, name)).Stamp : null; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }

    private static async Task<string[]> Paths(string folder, string commit, CancellationToken ct)
    {
        var tracked = Git.Run(folder, ["diff", "--relative", "--no-ext-diff", "--no-renames", "--name-only", "-z", commit, "--", "."],
            timeout: 15000, ct: ct);
        var others = Git.Run(folder, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."], timeout: 15000, ct: ct);
        await Task.WhenAll(tracked, others);
        return Git.NullSeparated(await tracked + await others).Distinct().ToArray();
    }

    private static async Task<string> Commit(string folder, CancellationToken ct) =>
        (await Git.Try(folder, ["rev-parse", "--verify", "HEAD"], ct)
            ?? await Git.Run(folder, ["hash-object", "-t", "tree", "--stdin"], ct: ct)).Trim();

    public static async Task<ChangeStart> Begin(string folder, CancellationToken ct = default)
    {
        try
        {
            folder = FileIdentity.Get(folder).Actual;
            string prefix = (await Git.Run(folder, ["rev-parse", "--show-prefix"], ct: ct)).TrimEnd();
            string commit = await Commit(folder, ct);
            string[] paths = await Paths(folder, commit, ct);
            var dirty = new Dictionary<string, Original>();
            int used = 0;
            foreach (string path in paths.Take(PathLimit))
            {
                ct.ThrowIfCancellationRequested();
                var content = await Current(folder, path, Math.Min(CompareLimit, TotalLimit - used), ct);
                dirty.Add(path, new(content, content == Omitted ? Stamp(folder, path) : null));
                if (content is not (null or Omitted)) used += Encoding.UTF8.GetByteCount(content);
            }
            // Paths beyond the initial budget already belonged to the user.
            return new(folder, prefix, commit, dirty, paths.Skip(PathLimit).ToHashSet());
        }
        catch (Exception) when (!ct.IsCancellationRequested)
        {
            return new(folder, "", "", [], [], "Git 기준 버전을 확보하지 못해 공책의 작업 결과만 전달합니다.");
        }
    }

    private static async Task<string?> Single(string folder, string spec)
    {
        try
        {
            long size = long.Parse((await Git.Run(folder, ["cat-file", "-s", spec], timeout: 15000)).Trim());
            return size > CompareLimit ? Omitted :
                Text(await Git.Bytes(folder, ["cat-file", "blob", spec], timeout: 15000, limit: CompareLimit), CompareLimit);
        }
        catch (GitError e) when (e.Message.Contains("does not exist") || e.Message.Contains("not exist in") ||
            e.Message.Contains("exists on disk, but not in")) { return null; }
        catch (Exception) { return Omitted; }
    }

    private sealed class Originals(string folder, bool batch) : IAsyncDisposable
    {
        private GitBaseline? reader;
        public async Task<string?> Read(string spec)
        {
            if (batch)
            {
                try
                {
                    reader ??= new GitBaseline(folder);
                    using var stop = new CancellationTokenSource(15000);
                    return await reader.Read(spec, stop.Token) switch
                    {
                        Baseline.Blob blob => Text(blob.Bytes, CompareLimit),
                        Baseline.Missing => null,
                        _ => Omitted
                    };
                }
                catch (Exception)
                {
                    batch = false;
                    await DisposeAsync();
                }
            }
            return await Single(folder, spec);
        }

        public async ValueTask DisposeAsync()
        {
            if (reader == null) return;
            var current = reader;
            reader = null;
            try { await current.DisposeAsync(); }
            catch (Exception e) when (e is IOException or InvalidOperationException) { }
        }
    }

    public static async Task<JObject> End(ChangeStart start, bool batch = true)
    {
        if (start.Note != null) return Obj(new { files = new JArray(), note = start.Note });
        var files = new JArray();
        int omitted = 0, used = 0;
        await using var reader = new Originals(start.Folder, batch);
        try
        {
            var paths = await Paths(start.Folder, start.Base, CancellationToken.None);
            foreach (string name in paths.Union(start.Dirty.Keys))
            {
                if (start.Uncompared.Contains(name)) continue;
                var original = start.Dirty.GetValueOrDefault(name);
                if (original?.Stamp is string stamp && stamp == Stamp(start.Folder, name)) continue;
                bool budget = used < TotalLimit && files.Count < PatchLimit;
                if (!budget && original == null)
                {
                    if (files.Count < PathLimit) files.Add(Obj(new { path = name, diff = Omitted }));
                    else omitted++;
                    continue;
                }
                string? after = await Current(start.Folder, name, CompareLimit, CancellationToken.None);
                string? before = FileNames.IsPrivate(name) ? Omitted : original != null ? original.Content :
                    await reader.Read(start.Base + ":" + start.Prefix + name);
                if (before == after && before != Omitted) continue;
                if (files.Count >= PathLimit) { omitted++; continue; }
                string diff = Omitted;
                int remaining = Math.Min(FileLimit, TotalLimit - used);
                if (budget && before != Omitted && after != Omitted &&
                    Math.Abs(Encoding.UTF8.GetByteCount(before ?? "") - Encoding.UTF8.GetByteCount(after ?? "")) <= remaining)
                {
                    string patch = Material(Obj(new { path = name, before, after }), FileLimit);
                    int size = Encoding.UTF8.GetByteCount(patch);
                    if (patch != Omitted && size <= remaining) { diff = patch; used += size; }
                }
                files.Add(Obj(new { path = name, diff }));
            }
            string note = "실행 전후 작업 폴더 비교 (동시 수동 편집 포함)";
            if (start.Uncompared.Count > 0) note += " · 실행 전 변경 중 비교하지 않은 경로 " + start.Uncompared.Count + "개";
            return Artifacts(files, note, omitted);
        }
        catch (Exception) { return Obj(new { files, note = "파일 상태 변경 또는 Git 오류로 변경본 일부를 확보하지 못했습니다." }); }
    }
}
