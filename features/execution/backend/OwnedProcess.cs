using System.Diagnostics;
using System.Text.RegularExpressions;

namespace Desks;

internal sealed class OwnedProcess : IAsyncDisposable
{
    public Process Child { get; }
    private readonly string? permit;
    private int stopped;
    private readonly SemaphoreSlim send = new(1);

    internal static string Quote(string value) => "\"" + Regex.Replace(
        Regex.Replace(value, "(\\\\*)\"", "$1$1\\\""), @"(\\+)$", "$1$1") + "\"";

    public OwnedProcess(ProcessStartInfo info, string? group)
    {
        if (!string.IsNullOrEmpty(group) && OperatingSystem.IsWindows())
        {
            Directory.CreateDirectory(group);
            if (!FileIdentity.Get(group).At(group)) throw new DeskError("실행 프로세스를 확인해 주세요.", "holdsLease");
            permit = Path.Join(group, Uid() + ".permit");
            File.Open(permit, FileMode.CreateNew, FileAccess.Write, FileShare.None).Dispose();
            var spec = new { file = info.FileName, line = string.Join(' ', info.ArgumentList.Prepend(info.FileName).Select(Quote)),
                permit, parent = Environment.ProcessId };
            info.FileName = Path.Join(AppContext.BaseDirectory, "Desks.Server.exe");
            info.ArgumentList.Clear();
            info.ArgumentList.Add("--owned-child");
            info.Environment["DESKS_OWNED_LAUNCH"] = Json(spec);
        }
        try { Child = Process.Start(info) ?? throw new DeskError("프로세스를 시작하지 못했어요.", "startFailure"); }
        catch { Release(); throw; }
    }

    public async Task Send(object value, CancellationToken ct = default)
    {
        await send.WaitAsync(ct);
        try
        {
            await Child.StandardInput.WriteLineAsync(Json(value).AsMemory(), ct);
            await Child.StandardInput.FlushAsync(ct);
        }
        finally { send.Release(); }
    }

    public void Stop()
    {
        if (Interlocked.Exchange(ref stopped, 1) != 0 || Child.HasExited) return;
        if (permit == null) { ProcessOutput.Stop(Child); return; }
        try { File.Open(permit + ".stop", FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read).Dispose(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    private void Release()
    {
        if (permit == null) return;
        foreach (var file in new[] { permit, permit + ".stop" })
            try { File.Delete(file); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            Stop();
            try { Child.StandardInput.Close(); } catch (IOException) { }
            using var wait = new CancellationTokenSource(10000);
            try { await Child.WaitForExitAsync(wait.Token); }
            catch (OperationCanceledException)
            {
                throw new DeskError("이전 실행과 자식 프로세스의 종료를 확인하고 있어요. 잠시 후 다시 확인해 주세요.", "holdsLease");
            }
            Release();
        }
        finally { Child.Dispose(); send.Dispose(); }
    }
}
