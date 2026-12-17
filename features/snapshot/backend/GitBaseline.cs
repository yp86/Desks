using System.Diagnostics;
using System.Text;

namespace Desks.Snapshot;

// Missing, unreadable and empty have different meanings in a review.
internal abstract record Baseline
{
    internal sealed record Missing : Baseline;
    internal sealed record Omitted : Baseline;
    internal sealed record Blob(byte[] Bytes) : Baseline;
}

internal sealed class GitBaseline : IAsyncDisposable
{
    private const int MaxBlob = 1024 * 1024;
    private const int MaxHeader = 128 * 1024;
    private readonly Process git;
    private readonly Stream input;
    private readonly BufferedStream output;
    private readonly byte[] header = new byte[MaxHeader];

    internal GitBaseline(string folder, string executable = "git")
    {
        var info = new ProcessStartInfo(executable)
        {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true,
            ArgumentList = { "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", folder,
                "cat-file", "--batch-command", "-Z" }
        };
        foreach (var name in new[] { "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES" }) info.Environment.Remove(name);
        info.Environment["GIT_TERMINAL_PROMPT"] = "0";
        info.Environment["LC_ALL"] = "C";
        git = Process.Start(info) ?? throw new IOException("Git did not start");
        input = git.StandardInput.BaseStream;
        output = new BufferedStream(git.StandardOutput.BaseStream, 16384);
    }

    private static bool IsObjectId(string id) =>
        id.Length is 40 or 64 && id.All(char.IsAsciiHexDigit);

    private async Task<string> Query(string command, CancellationToken ct)
    {
        await input.WriteAsync(Encoding.UTF8.GetBytes(command + "\0"), ct);
        await input.FlushAsync(ct);
        for (int i = 0; i < header.Length; i++)
        {
            await output.ReadExactlyAsync(header.AsMemory(i, 1), ct);
            if (header[i] == 0) return Encoding.UTF8.GetString(header, 0, i);
        }
        throw new InvalidDataException("Oversized Git header");
    }

    internal async Task<Baseline> Read(string spec, CancellationToken ct)
    {
        int colon = spec.IndexOf(':');
        if (colon < 0 || !IsObjectId(spec[..colon]) || spec.Contains('\0') ||
            Encoding.UTF8.GetByteCount(spec) > MaxHeader - 16)
            throw new InvalidDataException("Invalid object request");

        var meta = await Query("info " + spec, ct);
        if (meta == spec + " missing") return new Baseline.Missing();
        var fields = meta.Split(' ');
        if (fields.Length != 3 || !IsObjectId(fields[0]) || !ulong.TryParse(fields[2], out var size))
            throw new InvalidDataException("Invalid Git object header");
        if (fields[1] != "blob" || size > MaxBlob) return new Baseline.Omitted();

        // Read by the verified object id. Check length and delimiter before publishing.
        if (await Query("contents " + fields[0], ct) != meta)
            throw new InvalidDataException("Git object changed");
        var bytes = new byte[(int)size];
        await output.ReadExactlyAsync(bytes, ct);
        await output.ReadExactlyAsync(header.AsMemory(0, 1), ct);
        if (header[0] != 0) throw new InvalidDataException("Incomplete Git response");
        return new Baseline.Blob(bytes);
    }

    public async ValueTask DisposeAsync()
    {
        input.Dispose();
        output.Dispose();
        using (git)
        {
            if (!git.WaitForExit(500))
            {
                if (!git.HasExited) git.Kill(entireProcessTree: true);
                await git.WaitForExitAsync();
            }
        }
    }
}
