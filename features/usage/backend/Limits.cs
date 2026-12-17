using System.Globalization;
using System.Text.RegularExpressions;

namespace Desks;

internal static class Limits
{
    public static JObject? Codex(JToken? result)
    {
        var limits = result.Child("rateLimitsByLimitId").Child("codex") ?? result.Child("rateLimits");
        if (limits.Flag("limitId") && limits.Text("limitId") != "codex") return null;
        var week = new[] { limits.Child("primary"), limits.Child("secondary") }.FirstOrDefault(w => w.Int("windowDurationMins") == 10080);
        double percent = week.Number("usedPercent", -1);
        if (percent is not (>= 0 and <= 100)) return null;
        long reset = week.Long("resetsAt", long.MinValue);
        string? resetsAt = reset is >= -62135596800 and <= 253402300799 ? Iso(DateTimeOffset.FromUnixTimeSeconds(reset)) : null;
        return Obj(new { percent, resetsAt });
    }

    public static JObject? Claude(string? result)
    {
        var match = Regex.Match(result ?? "", @"^Current week \(all models\):\s*([\d.]+)% used\b([^\r\n]*)",
            RegexOptions.IgnoreCase | RegexOptions.Multiline | RegexOptions.CultureInvariant);
        if (!match.Success || !double.TryParse(match.Groups[1].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture,
            out var percent) || percent is < 0 or > 100) return null;
        var reset = Regex.Match(match.Groups[2].Value, @"resets\s+([A-Za-z]{3}) (\d{1,2}), (\d{1,2}):(\d{2})(am|pm)\s*\(([^()]+)\)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        JObject? resetTime = null;
        if (reset.Success)
        {
            string Field(int i) => reset.Groups[i].Value;
            int Number(int i) => int.Parse(Field(i), CultureInfo.InvariantCulture);
            int month = Array.IndexOf("jan feb mar apr may jun jul aug sep oct nov dec".Split(' '), Field(1).ToLowerInvariant()) + 1;
            int hour = Number(3) % 12 + (Field(5).Equals("pm", StringComparison.OrdinalIgnoreCase) ? 12 : 0);
            if (month != 0) resetTime = Obj(new { month, day = Number(2), hour, minute = Number(4), zone = Field(6) });
        }
        return Obj(new { percent, resetTime });
    }

    // Request account metadata only. Do not create a thread or a model turn.
    private static async Task<JObject?> ReadCodex(string[] command, CancellationToken signal)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(signal);
        stop.CancelAfter(12000);
        var ct = stop.Token;
        var info = ProcessOutput.Start(command[0], [.. command.Skip(1), "app-server", "--listen", "stdio://"], Path.GetTempPath());
        await using var child = new OwnedProcess(info, null);
        using var registration = ct.Register(child.Stop);
        var errors = child.Child.StandardError.BaseStream.CopyToAsync(Stream.Null, ct);
        try
        {
            await child.Send(new { id = 1, method = "initialize",
                @params = new { clientInfo = new { name = "desks", version = "1.0" }, capabilities = new { } } }, ct);
            while (await child.Child.StandardOutput.ReadLineAsync(ct) is string line)
            {
                if (TryParse(line) is not JObject message) continue;
                if (message.Int("id") == 1 && message.Flag("result"))
                {
                    await child.Send(new { method = "initialized" }, ct);
                    await child.Send(new { id = 2, method = "account/rateLimits/read", @params = new { } }, ct);
                }
                else if (message.Int("id") is 1 or 2) return Codex(message["result"]);
            }
            return null;
        }
        finally
        {
            child.Stop();
            await stop.CancelAsync();
            try { await errors; } catch (Exception e) when (e is IOException or OperationCanceledException) { }
        }
    }

    internal static async Task<JToken?> Read(string provider, CancellationToken ct) =>
        await ForCommand(provider, await Installed.Find(provider, ct: ct), ct);

    internal static async Task<JObject?> ForCommand(string provider, string[] command, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (provider == "codex") return await ReadCodex(command, ct);
        if (provider != "claude") return null;
        var info = ProcessOutput.Start(command[0], [.. command.Skip(1), "-p", "/usage", "--output-format", "json",
            "--no-session-persistence", "--model", "haiku", "--effort", "low", "--tools", "", "--strict-mcp-config",
            "--mcp-config", """{"mcpServers":{}}""", "--settings", """{"disableAllHooks":true}"""], Path.GetTempPath());
        var result = await ProcessOutput.Run(info, 12000, ct: ct);
        var row = TryParse(result.Stdout);
        return result.ExitCode == 0 && row.Int("num_turns", -1) == 0 && !row.Flag("is_error") ? Claude(row.Text("result")) : null;
    }
}
