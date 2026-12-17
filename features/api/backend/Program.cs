using System.Globalization;
using System.Text;

namespace Desks;

internal static class Program
{
    public static async Task<int> Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        // Credentials for the optional internal connector must not leak to model processes.
        ProcessOutput.ClearConnectorEnvironment();
        if (args is ["--review-guard"]) return await ReviewGuard.Hook();
        if (args is ["--owned-child"]) return WindowsJob.Launch();
        bool hosted = args.Contains("--native-host");
        bool offline = args.Contains("--no-providers") || Environment.GetEnvironmentVariable("DESKS_NO_PROVIDERS") == "1";
        if (offline) Installed.DisableDiscovery();
        var locale = Environment.GetEnvironmentVariable("DESKS_WINDOWS_UI_LANGUAGE") ?? CultureInfo.CurrentUICulture.Name;
        string? Option(string name) => Array.IndexOf(args, name) is >= 0 and var i ?
            args.ElementAtOrDefault(i + 1) ?? throw new DeskError(name) : null;
        using var shutdown = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; shutdown.Cancel(); };
        try
        {
            var root = FindRoot();
            var local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrWhiteSpace(local) || !Path.IsPathFullyQualified(local))
                local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var path = Option("--db") ?? Path.Combine(local, "Desks", "desks.sqlite");
            int port = int.Parse(Option("--port") ?? Server.DefaultPort.ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);
            if (hosted)
            {
                NativeHost.WatchParent(shutdown);
                if (port != 0 && await NativeHost.Shared(port, shutdown.Token))
                {
                    shutdown.Token.ThrowIfCancellationRequested();
                    Console.WriteLine($"SHARED http://127.0.0.1:{port}");
                    return 0;
                }
                shutdown.Token.ThrowIfCancellationRequested();
            }
            await using var app = new Server(root, path, locale, Services.Local(offline));
            if (!hosted && OperatingSystem.IsWindows() && !offline)
                Console.WriteLine(Messages.Format(Messages.Default(locale), "CLI 업데이트를 확인하는 중…"));
            await app.Run(port, url =>
            {
                if (hosted) Console.WriteLine("OWNED " + url);
                else Console.WriteLine(app.Language == "ko" ? $"Desks 실행 중 {url}\n종료하려면 Ctrl+C를 누르세요."
                    : $"Desks is running at {url}\nPress Ctrl+C to stop.");
            }, shutdown.Token);
            return 0;
        }
        catch (OperationCanceledException) when (shutdown.IsCancellationRequested) { return 0; }
        catch (Exception e)
        {
            var language = Messages.Default(locale);
            Console.Error.WriteLine(Messages.Format(language, "Desks를 시작할 수 없어요.") + " " + Messages.Format(language, e.Message));
            return 1;
        }
    }

    internal static string FindRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "public", "index.html")) &&
                File.Exists(Path.Combine(dir.FullName, "generated", "screen", "app.js")) &&
                File.Exists(Path.Combine(dir.FullName, "generated", "snapshot", "view.js"))) return dir.FullName;
        throw new DeskError("Desks의 화면 파일을 찾을 수 없어요.");
    }
}
