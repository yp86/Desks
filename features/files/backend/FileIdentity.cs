using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Desks.Files;

// Keep the volume, inode and birth-time units used by the original persisted
// repository and build fingerprints. Do not infer link count from a path.
public sealed record FileIdentity(string Actual, ulong Device, ulong Inode, uint Links,
    long Length, long CreatedNs, long ModifiedNs, long ChangedNs, bool Directory, bool Regular)
{
    public string Id => $"{Device}/{Inode}";
    public string RepositoryId => $"{Id}/{CreatedNs}";
    public string Stamp => $"{Id}/{Length}/{ModifiedNs}/{ChangedNs}";
    public bool At(string file) => FileNames.Comparer.Equals(
        Path.TrimEndingDirectorySeparator(Path.GetFullPath(file)), Actual);

    public static FileIdentity Get(string file)
    {
        if (!OperatingSystem.IsWindows()) return Unix(file, -100);
        const int BackupSemantics = 0x02000000;
        using var handle = CreateFileW(file, 0, 7, 0, 3, BackupSemantics, 0);
        if (handle.IsInvalid) throw LastError();
        return Get(handle);
    }

    public static FileIdentity Get(SafeFileHandle handle)
    {
        if (!OperatingSystem.IsWindows()) return Unix("", handle.DangerousGetHandle().ToInt32());
        if (!GetFileInformationByHandle(handle, out var data) ||
            !GetFileInformationByHandleEx(handle, 0, out var basic, Marshal.SizeOf<BasicInfo>()))
            throw LastError();
        var name = new StringBuilder(512);
        uint count = GetFinalPathNameByHandleW(handle, name, name.Capacity, 0);
        if (count >= name.Capacity)
        {
            name.EnsureCapacity(checked((int)count + 1));
            count = GetFinalPathNameByHandleW(handle, name, name.Capacity, 0);
        }
        if (count == 0 || count >= name.Capacity) throw LastError();
        string final = name.ToString();
        if (final.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) final = @"\\" + final[8..];
        else if (final.StartsWith(@"\\?\", StringComparison.Ordinal)) final = final[4..];
        static long Ns(long fileTime) => (fileTime - 116444736000000000L) * 100;
        bool directory = (data.Attributes & 16) != 0;
        return new(Path.TrimEndingDirectorySeparator(final), data.Volume, ((ulong)data.IndexHigh << 32) | data.IndexLow,
            data.Links, ((long)data.SizeHigh << 32) | data.SizeLow, Ns(basic.Creation), Ns(basic.Write),
            Ns(basic.Change), directory, !directory && (data.Attributes & 64) == 0);
    }

    private static IOException LastError()
    {
        int e = Marshal.GetLastPInvokeError();
        return e switch
        {
            2 => new FileNotFoundException(),
            3 => new DirectoryNotFoundException(),
            _ => new IOException(new Win32Exception(e).Message, new Win32Exception(e))
        };
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HandleInfo
    {
        public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh,
            Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicInfo { public long Creation, Access, Write, Change; public uint Attributes; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string path, int access, int share, nint security,
        int disposition, int flags, nint template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out HandleInfo data);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int type, out BasicInfo data, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, int size, uint flags);

    // statx has a stable layout across Linux architectures. AT_EMPTY_PATH reads the open descriptor.
    [StructLayout(LayoutKind.Explicit, Size = 256)]
    private struct Stat
    {
        [FieldOffset(16)] public uint Links;
        [FieldOffset(28)] public ushort Mode;
        [FieldOffset(32)] public ulong Inode;
        [FieldOffset(40)] public long Size;
        [FieldOffset(80)] public long Birth;
        [FieldOffset(88)] public uint BirthNs;
        [FieldOffset(96)] public long Change;
        [FieldOffset(104)] public uint ChangeNs;
        [FieldOffset(112)] public long Write;
        [FieldOffset(120)] public uint WriteNs;
        [FieldOffset(136)] public uint Major;
        [FieldOffset(140)] public uint Minor;
    }
    [DllImport("libc", SetLastError = true)]
    private static extern int statx(int dir, string path, int flags, uint mask, out Stat data);
    [DllImport("libc", SetLastError = true)]
    private static extern nint realpath(string file, nint buffer);
    [DllImport("libc")]
    private static extern void free(nint buffer);

    private static FileIdentity Unix(string file, int fd)
    {
        if (!OperatingSystem.IsLinux()) throw new PlatformNotSupportedException("Windows 또는 Linux 파일 시스템이 필요해요.");
        if (statx(fd, file, file.Length == 0 ? 0x1000 : 0, 0xfff, out var data) != 0) throw LastError();
        nint result = realpath(file.Length == 0 ? $"/proc/self/fd/{fd}" : file, 0);
        if (result == 0) throw LastError();
        try
        {
            ulong device = ((ulong)(data.Major & 0xfff) << 8) | (data.Minor & 0xff)
                | ((ulong)(data.Minor & ~0xffu) << 12) | ((ulong)(data.Major & ~0xfffu) << 32);
            return new(Marshal.PtrToStringUTF8(result)!, device, data.Inode, data.Links, data.Size,
                data.Birth * 1_000_000_000 + data.BirthNs, data.Write * 1_000_000_000 + data.WriteNs,
                data.Change * 1_000_000_000 + data.ChangeNs, (data.Mode & 0xf000) == 0x4000, (data.Mode & 0xf000) == 0x8000);
        }
        finally { free(result); }
    }
}
