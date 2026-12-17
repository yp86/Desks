using System.Diagnostics;
using System.Text;

namespace Desks;

internal sealed partial record ProcessOutput(int ExitCode, string Stdout, string Stderr)
{
    // Only installations with a private adapter know which legacy variables to drop.
    static partial void OmitConnectorKeys(Action<string> remove);
    public static void ClearConnectorEnvironment() =>
        OmitConnectorKeys(name => Environment.SetEnvironmentVariable(name, null));

    public static ProcessStartInfo Start(string command, IEnumerable<string> args, string? directory = null)
    {
        var info = new ProcessStartInfo(command)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        if (directory != null) info.WorkingDirectory = directory;
        foreach (var arg in args) info.ArgumentList.Add(arg);
        OmitConnectorKeys(name => info.Environment.Remove(name));
        return info;
    }

    private static async Task<string> Read(Stream input, int limit, CancellationTokenSource stop)
    {
        using var data = new MemoryStream();
        byte[] bytes = new byte[16384];
        int count;
        while ((count = await input.ReadAsync(bytes, stop.Token)) > 0)
        {
            if (data.Length + count > limit)
            {
                stop.Cancel();
                throw new IOException("프로세스 출력 한도를 넘었어요.");
            }
            data.Write(bytes, 0, count);
        }
        return Encoding.UTF8.GetString(data.GetBuffer(), 0, (int)data.Length);
    }

    public static void Stop(Process child)
    {
        try { if (!child.HasExited) child.Kill(entireProcessTree: true); }
        catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
    }

    public static async Task<ProcessOutput> Run(ProcessStartInfo info, int timeout, int limit = 1024 * 1024,
        CancellationToken ct = default, string? input = null)
    {
        ct.ThrowIfCancellationRequested();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stop.CancelAfter(timeout);
        using var child = Process.Start(info) ?? throw new IOException("프로세스를 시작하지 못했어요.");
        using var registration = stop.Token.Register(() => Stop(child));
        var stdout = Read(child.StandardOutput.BaseStream, limit, stop);
        var stderr = Read(child.StandardError.BaseStream, limit, stop);
        try
        {
            if (input != null) await child.StandardInput.WriteAsync(input.AsMemory(), stop.Token);
            child.StandardInput.Close();
            await Task.WhenAll(stdout, stderr, child.WaitForExitAsync(stop.Token));
            return new(child.ExitCode, await stdout, await stderr);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new TimeoutException("실행 시간이 초과됐어요."); }
        finally { Stop(child); }
    }
}
