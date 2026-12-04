using System.Media;

namespace Desks;

internal enum DeskSound { None, Pencil, Page, Intake, Knock, Problem }

internal sealed class DeskSounds : IDisposable
{
    readonly Dictionary<DeskSound, SoundPlayer> players = new();
    internal static DeskSound ForChange(MiniBarItem row, MiniBarItem? old, bool newResult,
        string[] requests, bool startEnabled)
    {
        if (requests.Any(id => id.StartsWith("problem/", StringComparison.Ordinal)) || newResult && row.ResultSound == "problem")
            return DeskSound.Problem;
        if (requests.Any(id => id.StartsWith("knock/", StringComparison.Ordinal)) || newResult && row.ResultSound == "knock")
            return DeskSound.Knock;
        if (requests.Any(id => id.StartsWith("intake/", StringComparison.Ordinal)))
            return DeskSound.Intake;
        if (newResult) return DeskSound.Page;
        return startEnabled && row.RunningRun != null && row.RunningRun == old?.QueuedRun ? DeskSound.Pencil : DeskSound.None;
    }

    internal void Play(DeskSound sound)
    {
        if (sound == DeskSound.None) return;
        var name = sound.ToString().ToLowerInvariant();
        try
        {
            if (!players.TryGetValue(sound, out var player))
            {
                var stream = sound == DeskSound.Intake ? CreateIntakeChime()
                    : typeof(DeskSounds).Assembly.GetManifestResourceStream($"Desks.Sounds.{name}.wav");
                if (stream == null) return;
                players[sound] = player = new SoundPlayer(stream);
            }
            player.Play();
        }
        catch (Exception e) when (e is IOException or InvalidOperationException or TimeoutException)
        {
            System.Diagnostics.Trace.WriteLine(e);
        }
    }

    static Stream CreateIntakeChime()
    {
        const int sampleRate = 16000, samples = 5440;
        var stream = new MemoryStream();
        using var writer = new BinaryWriter(stream, System.Text.Encoding.ASCII, leaveOpen: true);
        writer.Write("RIFF"u8);
        writer.Write(36 + samples * 2);
        writer.Write("WAVEfmt "u8);
        writer.Write(16);
        writer.Write((short)1);
        writer.Write((short)1);
        writer.Write(sampleRate);
        writer.Write(sampleRate * 2);
        writer.Write((short)2);
        writer.Write((short)16);
        writer.Write("data"u8);
        writer.Write(samples * 2);
        for (var i = 0; i < samples; i++)
        {
            double time = (double)i / sampleRate;
            double sample = Tone(time, 660) + Tone(time - .095, 880) + Tone(time - .175, 1100);
            writer.Write((short)Math.Round(sample));
        }
        writer.Flush();
        stream.Position = 0;
        return stream;

        static double Tone(double time, double frequency)
        {
            if (time < 0 || time >= .16) return 0;
            double envelope = Math.Min(time / .006, 1) * Math.Pow(1 - time / .16, 2);
            double phase = 2 * Math.PI * frequency * time;
            return 7600 * envelope * (Math.Sin(phase) + .16 * Math.Sin(2 * phase));
        }
    }

    public void Dispose()
    {
        foreach (var player in players.Values)
        {
            player.Stream?.Dispose();
            player.Dispose();
        }
    }
}
