namespace Desks;

internal static class NativeHost
{
    // A parent that disappears during discovery or recovery must never leave
    // a server running without its owning window.
    public static void WatchParent(CancellationTokenSource shutdown) => _ = Task.Run(async () =>
    {
        try { await Console.OpenStandardInput().CopyToAsync(Stream.Null, shutdown.Token); }
        catch (Exception e) when (e is IOException or OperationCanceledException or ObjectDisposedException) { }
        try { await shutdown.CancelAsync(); } catch (ObjectDisposedException) { }
    });

    public static async Task<bool> Shared(int port, CancellationToken ct)
    {
        using var http = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
            { Timeout = TimeSpan.FromSeconds(2), MaxResponseContentBufferSize = 4096 };
        try
        {
            var data = TryParse(await http.GetStringAsync($"http://127.0.0.1:{port}/api/health", ct));
            if (data.Text("app") != "Desks") return false;
            if (data.Int("protocol") != Server.Protocol)
                throw new DeskError("이전 버전이 실행 중이에요. 작업이 끝나면 트레이에서 Desks를 종료하고 다시 열어 주세요. 서버를 따로 실행했다면 해당 콘솔에서 Ctrl+C로 종료해 주세요.");
            return true;
        }
        catch (Exception e) when (!ct.IsCancellationRequested && e is HttpRequestException or OperationCanceledException or IOException) { return false; }
    }
}
