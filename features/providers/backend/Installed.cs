using System.ComponentModel;
using System.Text.RegularExpressions;

namespace Desks;

internal static class Installed
{
    private static string? registered;

    // Set once before starting any workers. Offline hosts must not discover a
    // real CLI indirectly through a build recheck or merge verification.
    private static bool discoveryDisabled;
    internal static void DisableDiscovery() => discoveryDisabled = true;

    // A source checkout can contain project-specific CLI settings. Run user-level probes outside it.
    public static readonly string RuntimeDirectory = Path.TrimEndingDirectorySeparator(
        System.Runtime.InteropServices.RuntimeEnvironment.GetRuntimeDirectory());
    public static readonly string Windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
    public static string Powershell => Path.Combine(Windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    public static IEnumerable<string> PathDirs() =>
        (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator).Select(s => s.Trim('"')).Where(Path.IsPathFullyQualified);

    public static string[] NpmEntry(string provider) => provider == "codex" ? ["@openai", "codex", "bin", "codex.js"] :
        ["@anthropic-ai", "claude-code", "cli.js"];

    private static bool IsFile(string? file) => file != null && Path.IsPathFullyQualified(file) && File.Exists(file);

    private static async Task<string?> Desktop(bool refresh, CancellationToken ct)
    {
        string? path = registered ?? Environment.GetEnvironmentVariable("CODEX_APP_RUNTIME_CLI_PATH");
        if (refresh || !IsFile(path))
        {
            try
            {
                var info = ProcessOutput.Start(Powershell, ["-NoProfile", "-NonInteractive", "-Command",
                    "(Get-AppxPackage -Name OpenAI.Codex).InstallLocation"]);
                var result = await ProcessOutput.Run(info, 5000, ct: ct);
                var dir = result.Stdout.Trim();
                if (dir.Length > 0)
                {
                    var app = Path.Combine(dir, "app", "resources", "codex.exe");
                    if (IsFile(app)) path = registered = app;
                }
            }
            catch (Exception e) when (e is Win32Exception or TimeoutException or IOException) { }
        }
        return path;
    }

    public static async Task<string[]> Find(string provider, string language = "ko", bool refresh = false, CancellationToken ct = default)
    {
        if (!Provider(provider)) throw new DeskError(Messages.Format(language, "지원하지 않는 AI입니다."));
        if (discoveryDisabled)
            throw new DeskError(Messages.Format(language, "AI의 CLI 연결을 확인해 주세요."), "DESKS_PROVIDERS_DISABLED");
        var dirs = PathDirs().ToList();
        string? node = null;
        if (OperatingSystem.IsWindows())
        {
            node = dirs.Select(dir => Path.Join(dir, "node.exe")).FirstOrDefault(IsFile);
            if (provider == "codex")
            {
                string? desktop = await Desktop(refresh, ct);
                if (registered != null && registered == desktop)
                {
                    for (int i = 0; i < dirs.Count; i++)
                        if (Regex.IsMatch(dirs[i], @"[\\/]OpenAI\.Codex_[^\\/]+_2p2nqsd0c76g0[\\/]app[\\/]resources$", RegexOptions.IgnoreCase))
                            dirs[i] = Path.GetDirectoryName(registered)!;
                }
                if (desktop != null && Path.GetFileName(desktop).Equals("codex.exe", StringComparison.OrdinalIgnoreCase) && IsFile(desktop))
                    dirs.Add(Path.GetDirectoryName(desktop)!);
                if (Environment.GetEnvironmentVariable("APPDATA") is { } appData) dirs.Insert(0, Path.Join(appData, "npm"));
            }
            dirs.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".local", "bin"));
            if (Environment.GetEnvironmentVariable("LOCALAPPDATA") is { } local)
            {
                var winget = Path.Combine(local, "Microsoft", "WinGet");
                dirs.Add(Path.Join(winget, "Links"));
                if (provider == "claude") dirs.Add(Path.Combine(winget, "Packages", "Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe"));
            }
        }
        foreach (var dir in dirs.Distinct(FileNames.Comparer))
        {
            var native = Path.Join(dir, provider + (OperatingSystem.IsWindows() ? ".exe" : ""));
            if (IsFile(native) && (OperatingSystem.IsWindows() ||
                (File.GetUnixFileMode(native) & (UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute)) != 0)) return [native];
            if (!OperatingSystem.IsWindows()) continue;
            var entry = NpmEntry(provider);
            var exe = Path.Combine(dir, "node_modules", entry[0], entry[1], "bin", provider + ".exe");
            if (IsFile(exe)) return [exe];
            var js = Path.Combine([dir, "node_modules", .. entry]);
            if (node != null && IsFile(js)) return [node, js];
        }
        throw new DeskError(Messages.Format(language, "{provider} 실행 파일을 찾지 못했습니다. 설치 및 PATH를 확인해 주세요.",
            new { provider = ProviderLabel(provider) }), "DESKS_CLI_NOT_FOUND");
    }
}
