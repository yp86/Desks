using System.Text.RegularExpressions;

namespace Desks;

internal delegate Task<string[]> FindProvider(string id, bool refresh, CancellationToken ct);
internal delegate Task<ProcessOutput> UpdateCommand(string[] command, int timeout, CancellationToken ct);

internal static class Updates
{
    private static string? VersionOf(string output)
    {
        var match = Regex.Match(output.Trim(), @"^(?:codex-cli\s+)?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)(?:\s|$)");
        return match.Success ? match.Groups[1].Value : null;
    }

    private static bool Older(string current, string release)
    {
        int order = Version.Parse(current.Split('-')[0]).CompareTo(Version.Parse(release));
        return order < 0 || order == 0 && current.Contains('-');
    }

    private static string[] Npm(string[] provider)
    {
        var dirs = Installed.PathDirs().ToList();
        if (provider.Length == 2 && Path.GetDirectoryName(provider[0]) is string dir) dirs.Insert(0, dir);
        var node = dirs.Select(dir => Path.Combine(dir, "node.exe")).FirstOrDefault(File.Exists);
        var entry = dirs.Select(dir => Path.Combine(dir, "node_modules", "npm", "bin", "npm-cli.js")).FirstOrDefault(File.Exists);
        if (node == null || entry == null) throw new DeskError("npm 실행 파일을 찾지 못했어요.");
        return [node, entry];
    }

    internal static Task<JArray> Prepare(CancellationToken ct) => Check(ct,
        (id, refresh, signal) => Installed.Find(id, refresh: refresh, ct: signal),
        (command, timeout, signal) => ProcessOutput.Run(ProcessOutput.Start(command[0], command.Skip(1), Installed.RuntimeDirectory),
            timeout, ct: signal));

    internal static async Task<JArray> Check(CancellationToken ct, FindProvider find, UpdateCommand execute)
    {
        var failures = new JArray();
        if (!OperatingSystem.IsWindows()) return failures;
        async Task<string> Run(string[] command, string[] args, int timeout = 7000, bool winget = false)
        {
            var result = await execute([.. command, .. args], timeout, ct);
            if (result.ExitCode == 0 || (winget && (uint)result.ExitCode == 0x8A15002B)) return result.Stdout.Trim();
            var reason = string.IsNullOrWhiteSpace(result.Stderr) ? result.Stdout : result.Stderr;
            throw new DeskError(string.IsNullOrWhiteSpace(reason) ? "CLI " + result.ExitCode : reason.Trim());
        }

        foreach (string provider in Providers)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                string[] command;
                try { command = await find(provider, false, ct); }
                catch (DeskError e) when (e.Code == "DESKS_CLI_NOT_FOUND") { continue; }
                var entry = Installed.NpmEntry(provider);
                string file = command[^1], real;
                try { real = FileIdentity.Get(file).Actual; }
                catch (IOException) { real = file; }
                var marker = @"\node_modules\" + entry[0] + "\\" + entry[1] + "\\";
                var npmFile = new[] { file, real }.FirstOrDefault(name => name.Contains(marker, StringComparison.OrdinalIgnoreCase));
                string wingetId = provider == "codex" ? "OpenAI.Codex" : "Anthropic.ClaudeCode";
                bool fromStore = provider == "codex" && Regex.IsMatch(real,
                    @"[\\/]OpenAI\.Codex_[^\\/]+_2p2nqsd0c76g0[\\/]app[\\/]resources[\\/]codex\.exe$", RegexOptions.IgnoreCase);
                string? parent = Path.GetDirectoryName(real);
                bool fromWinget = parent != null && Path.GetFileName(parent).StartsWith(wingetId + "_", StringComparison.OrdinalIgnoreCase)
                    && string.Equals(Path.GetFileName(Path.GetDirectoryName(parent)), "packages", StringComparison.OrdinalIgnoreCase);
                string? expected = null;
                if (npmFile != null)
                {
                    var current = VersionOf(await Run(command, ["--version"]));
                    string[] npm = Npm(command), flags = ["--fetch-retries=0", "--loglevel=error"];
                    string name = entry[0] + "/" + entry[1];
                    string? latest = TryParse(await Run(npm, ["view", name + "@latest", "version", "--json", .. flags], 15000)).StringValue();
                    if (current == null || latest == null || !Regex.IsMatch(latest, @"^[0-9]+\.[0-9]+\.[0-9]+\z"))
                        throw new DeskError("CLI 버전을 확인할 수 없어요.");
                    if (!Older(current, latest)) continue;
                    var prefix = Path.TrimEndingDirectorySeparator(Path.GetFullPath(
                        npmFile[..(npmFile.LastIndexOf(marker, StringComparison.OrdinalIgnoreCase) + 1)]));
                    await Run(npm, ["install", "--global", "--prefix", prefix, name + "@" + latest,
                        "--no-audit", "--no-fund", .. flags], 120000);
                    expected = latest;
                }
                else if (fromStore || fromWinget)
                {
                    string winget = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                        "Microsoft", "WindowsApps", "winget.exe");
                    await Run([winget], ["upgrade", "--id", fromStore ? "9PLM9XGG6VKS" : wingetId, "--exact",
                        "--source", fromStore ? "msstore" : "winget", "--silent", "--disable-interactivity"], 120000, true);
                }
                else await Run(command, ["update"], 120000);
                var version = VersionOf(await Run(await find(provider, fromStore, ct), ["--version"]));
                if (version == null || expected != null && Older(version, expected)) throw new DeskError("업데이트 후 CLI 버전을 확인할 수 없어요.");
            }
            catch (Exception e) when (!ct.IsCancellationRequested)
            {
                var reason = e is TimeoutException ? "시간 제한을 초과했어요." : CliOutput.Sanitize(e.Message).Clip(500);
                failures.Add(Obj(new { label = ProviderLabel(provider), detail = Regex.Replace(reason, @"\s*\r?\n\s*", " ") }));
            }
        }
        return failures;
    }
}
