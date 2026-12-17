using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Desks;

// The grant remains locked across the entire batch. A lost process releases
// its handles, leaving the immutable intent for byte-by-byte reconciliation.
internal static class ExclusiveApply
{
    internal sealed record Edit(string Name, string? Expected, byte[]? Content);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr sa,
        uint mode, uint flags, IntPtr template);

    [StructLayout(LayoutKind.Sequential)]
    private struct HandleInfo
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, High, Low, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out HandleInfo info);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle handle, int kind, ref byte value, uint size);

    private static SafeFileHandle Open(string path, uint access, uint mode, bool directory)
    {
        const uint openReparsePoint = 0x00200000, backupSemantics = 0x02000000;
        var handle = CreateFile(path, access, directory ? 3u : 1u, IntPtr.Zero, mode,
            openReparsePoint | (directory ? backupSemantics : 0), IntPtr.Zero);
        if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
        if (!GetFileInformationByHandle(handle, out var info) || (info.Attributes & 0x400) != 0 ||
            ((info.Attributes & 16) != 0) != directory || !directory && info.Links != 1)
        {
            handle.Dispose();
            throw new IOException("Unsupported file or directory link.");
        }
        return handle;
    }

    private static void ApplyOne(string root, Edit edit)
    {
        var name = FileNames.RequireValid(edit.Name);
        string file = Path.GetFullPath(Path.Combine(root, name));
        if (!FileNames.Contains(root, file) || FileNames.IsPrivate(name)) throw new IOException("Invalid target.");
        bool remove = edit.Content == null;
        if (remove && edit.Expected == null) throw new IOException("Invalid deletion.");
        var held = new Stack<SafeFileHandle>();
        try
        {
            // Pin ancestors against rename. Never follow junctions or write through hard links.
            string dir = Path.GetPathRoot(file)!;
            foreach (string part in Path.GetDirectoryName(file)![dir.Length..].Split('\\', StringSplitOptions.RemoveEmptyEntries))
            {
                dir = Path.Combine(dir, part);
                if (!Directory.Exists(dir) && !remove && edit.Expected == null && FileNames.Contains(root, dir) &&
                    !FileNames.Comparer.Equals(root, dir)) Directory.CreateDirectory(dir);
                held.Push(Open(dir, 128, 3, true));
            }
            using var target = Open(file, 0x80000000u | (remove ? 0x10000u : 0x40000000u), edit.Expected == null ? 1u : 3u, false);
            using var stream = new FileStream(target, remove ? FileAccess.Read : FileAccess.ReadWrite);
            if (edit.Expected != null && Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(stream)) != edit.Expected)
                throw new IOException("Original bytes changed.");
            if (remove)
            {
                byte yes = 1;
                if (!SetFileInformationByHandle(target, 4, ref yes, 1)) throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            else
            {
                stream.Position = 0;
                stream.Write(edit.Content!);
                stream.SetLength(edit.Content!.Length);
                stream.Flush(true);
            }
        }
        finally { while (held.TryPop(out var h)) h.Dispose(); }
    }

    public static void Apply(string root, string grant, IEnumerable<Edit> edits, Func<bool> canWrite, CancellationToken ct)
    {
        if (!OperatingSystem.IsWindows()) throw new DeskError("원본 보호를 확인할 Windows 실행기가 필요해요.");
        using var permission = File.Open(grant, FileMode.Open, FileAccess.Read, FileShare.None);
        foreach (var edit in edits)
        {
            ct.ThrowIfCancellationRequested();
            if (!canWrite() || File.Exists(grant + ".stop")) throw new DeskError("배타 적용을 완료하지 못했어요. Application stopped.");
            try { ApplyOne(root, edit); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or Win32Exception)
            { throw new DeskError("배타 적용을 완료하지 못했어요. " + e.Message); }
        }
    }
}
