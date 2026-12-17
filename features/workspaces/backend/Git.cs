using System.Diagnostics;
using System.Text;

namespace Desks;

internal sealed class GitError(string message, int code, string output) : IOException(message)
{
    public int ExitCode { get; } = code;
    public string Output { get; } = output;
}

internal static class Git
{
    private const int Limit = 32 * 1024 * 1024;
    internal static readonly string[] Locations = ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];

    public static ProcessStartInfo StartInfo(string dir, IEnumerable<string> args, bool isolated = false, string? index = null)
    {
        var info = new ProcessStartInfo("git")
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true, StandardInputEncoding = new UTF8Encoding(false)
        };
        foreach (string name in Locations) info.Environment.Remove(name);
        info.Environment["GIT_TERMINAL_PROMPT"] = "0";
        info.Environment["LC_ALL"] = "C";
        if (index != null) info.Environment["GIT_INDEX_FILE"] = index;
        if (isolated)
        {
            info.Environment["GIT_CONFIG_NOSYSTEM"] = "1";
            info.Environment["GIT_CONFIG_GLOBAL"] = OperatingSystem.IsWindows() ? "NUL" : "/dev/null";
            info.Environment["GIT_ATTR_NOSYSTEM"] = "1";
            info.Environment["GIT_CONFIG_COUNT"] = "0";
        }
        string[] prefix = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=NUL", "-C", dir];
        foreach (string arg in prefix.Concat(args)) info.ArgumentList.Add(arg);
        return info;
    }

    private static async Task<byte[]> Drain(Stream source, CancellationTokenSource stop, int limit = Limit)
    {
        using var data = new MemoryStream();
        byte[] buffer = new byte[32768];
        while (true)
        {
            int n = await source.ReadAsync(buffer, stop.Token);
            if (n == 0) return data.ToArray();
            if (data.Length + n > limit)
            {
                stop.Cancel();
                throw new IOException(limit == Limit ? "Git 출력이 32 MiB를 넘어요." : "Git 출력 한도를 넘었어요.");
            }
            data.Write(buffer, 0, n);
        }
    }

    public static async Task<byte[]> Bytes(string dir, string[] args, bool isolated = false, string? index = null,
        int timeout = 30000, CancellationToken ct = default, byte[]? input = null, int limit = Limit)
    {
        ct.ThrowIfCancellationRequested();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stop.CancelAfter(timeout);
        using var child = Process.Start(StartInfo(dir, args, isolated, index)) ?? throw new IOException("Git did not start");
        using var registration = stop.Token.Register(() =>
        {
            try { if (!child.HasExited) child.Kill(entireProcessTree: true); }
            catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
        });
        var stdout = Drain(child.StandardOutput.BaseStream, stop, limit);
        var stderr = Drain(child.StandardError.BaseStream, stop);
        try
        {
            if (input != null) await child.StandardInput.BaseStream.WriteAsync(input, stop.Token);
            child.StandardInput.Close();
            await Task.WhenAll(stdout, stderr, child.WaitForExitAsync(stop.Token));
            stop.Token.ThrowIfCancellationRequested();
            if (child.ExitCode != 0)
            {
                string error = Encoding.UTF8.GetString(await stderr).Trim();
                string output = Encoding.UTF8.GetString(await stdout);
                throw new GitError(error.Length == 0 ? output.Trim() : error, child.ExitCode, output);
            }
            return await stdout;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new IOException("Git 실행 시간이 초과됐어요.");
        }
        finally
        {
            if (!child.HasExited)
            {
                stop.Cancel();
                await child.WaitForExitAsync();
            }
        }
    }

    public static async Task<string> Run(string dir, string[] args, bool isolated = false, string? index = null,
        int timeout = 30000, CancellationToken ct = default, byte[]? input = null) =>
        Encoding.UTF8.GetString(await Bytes(dir, args, isolated, index, timeout, ct, input));

    public static async Task<string?> Try(string dir, string[] args, CancellationToken ct = default)
    {
        try { return await Run(dir, args, ct: ct); }
        catch (GitError) { return null; }
    }

    public static string[] NullSeparated(string data) => data.Split('\0', StringSplitOptions.RemoveEmptyEntries);
}
