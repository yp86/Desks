using System.Text;

namespace Desks;

// Watch from before the review material is prepared through the last CLI attempt.
// Keep only relative names in memory, never copy file contents into the result.
internal sealed class ReviewWatch : IDisposable
{
    private readonly FileSystemWatcher? watcher;
    private readonly HashSet<string> paths = new(StringComparer.Ordinal);
    private volatile bool incomplete;

    public ReviewWatch(string folder)
    {
        try
        {
            watcher = new FileSystemWatcher(folder) { IncludeSubdirectories = true };
            watcher.Created += Record;
            watcher.Changed += Record;
            watcher.Deleted += Record;
            watcher.Renamed += (sender, e) => { Add(e.OldName); Add(e.Name); };
            watcher.Error += (_, _) => incomplete = true;
            watcher.EnableRaisingEvents = true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException
            or System.ComponentModel.Win32Exception or PlatformNotSupportedException)
        {
            incomplete = true;
        }
    }

    private void Record(object sender, FileSystemEventArgs e) => Add(e.Name);

    private void Add(string? name)
    {
        if (string.IsNullOrEmpty(name) || incomplete) return;
        string path = name.Replace(Path.DirectorySeparatorChar, '/');
        if (path.Split('/').Contains(".git", FileNames.Comparer)) return;
        lock (paths)
        {
            if (paths.Count < Changes.PathLimit) paths.Add(path);
            else incomplete = true;
        }
    }

    public async Task<bool?> Changed(CancellationToken ct)
    {
        string[] names;
        lock (paths) names = paths.ToArray();
        if (names.Length > 0)
        {
            try
            {
                // Build outputs and local caches are often written during a review.
                var input = Encoding.UTF8.GetBytes(string.Join('\0', names) + '\0');
                string ignored = await Git.Run(watcher!.Path, ["check-ignore", "-z", "--stdin"],
                    timeout: 3000, ct: ct, input: input);
                if (Git.NullSeparated(ignored).Length < names.Length) return true;
            }
            catch (GitError) { return true; } // No ignored paths, or a folder without Git.
            catch (Exception) when (!ct.IsCancellationRequested) { return null; }
        }
        return incomplete ? null : false;
    }

    public void Dispose() => watcher?.Dispose();
}
