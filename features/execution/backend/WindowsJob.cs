using System.Text;
using System.Diagnostics;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace Desks;

// Start suspended so no user code can run before the job owns the child.
// Keep the permit open until all descendants are confirmed gone.
internal static class WindowsJob
{
    public static int Launch()
    {
        if (!OperatingSystem.IsWindows()) return 1;
        var launch = Environment.GetEnvironmentVariable("DESKS_OWNED_LAUNCH");
        Environment.SetEnvironmentVariable("DESKS_OWNED_LAUNCH", null);
        try
        {
            var spec = ParseObject(launch ?? "");
            string path = spec.Str("permit");
            using var permit = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.None);
            using var parent = Process.GetProcessById(spec.Int("parent"));
            if (parent.StartTime.ToUniversalTime() > File.GetCreationTimeUtc(path)) throw new IOException("Desks process changed.");
            return Run(spec.Str("file"), spec.Str("line"), parent, path + ".stop");
        }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits
    {
        public long processTime, jobTime; public uint flags; public UIntPtr min, max; public uint active; public UIntPtr affinity; public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public BasicLimits basic; public ulong io1, io2, io3, io4, io5, io6; public UIntPtr process, job, peakProcess, peakJob;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting
    {
        public long user, kernel, periodUser, periodKernel; public uint faults, processes, active, terminated;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct StartInfo
    {
        public int cb; public IntPtr reserved, desktop, title; public uint x, y, width, height, cols, rows, fill, flags; public ushort show, size;
        public IntPtr reserved2, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr sa, string? name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting acct, int size, IntPtr length);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcess(string file, StringBuilder args, IntPtr ps, IntPtr ts, bool inherit, uint flags, IntPtr env, string? dir, ref StartInfo startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool DuplicateHandle(IntPtr src, IntPtr handle, IntPtr dst, out IntPtr copy, uint access, bool inherit, uint flags);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    static void Must(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    static IntPtr Stdio(int id)
    {
        IntPtr copy, me = GetCurrentProcess();
        Must(DuplicateHandle(me, GetStdHandle(id), me, out copy, 0, true, 2)); return copy;
    }
    private static int Run(string file, string line, Process parent, string stop)
    {
        var job = CreateJobObject(IntPtr.Zero, null); Must(job != IntPtr.Zero);
        var info = new ProcessInfo(); var start = new StartInfo(); bool assigned = false;
        try
        {
            var limits = new ExtendedLimits(); limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
            Must(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)));
            start.cb = Marshal.SizeOf(start); start.flags = 0x100; start.input = Stdio(-10); start.output = Stdio(-11); start.error = Stdio(-12);
            Must(CreateProcess(file, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, null, ref start, out info));
            Must(AssignProcessToJobObject(job, info.process)); assigned = true;
            if (parent.HasExited || System.IO.File.Exists(stop)) throw new InvalidOperationException("Desks exited.");
            Must(ResumeThread(info.thread) != 0xffffffff);
            while (!parent.HasExited && !System.IO.File.Exists(stop))
            {
                uint wait = WaitForSingleObject(info.process, 200); if (wait == 0) break; Must(wait == 258);
            }
            uint exitCode; Must(GetExitCodeProcess(info.process, out exitCode)); return (int)exitCode;
        }
        finally
        {
            if (assigned)
            {
                Must(TerminateJobObject(job, 1));
                Accounting acct;
                do { Must(QueryInformationJobObject(job, 1, out acct, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero)); if (acct.active != 0) Thread.Sleep(10); } while (acct.active != 0);
            }
            else if (info.process != IntPtr.Zero) TerminateProcess(info.process, 1);
            foreach (var h in new[] { info.thread, info.process, start.input, start.output, start.error, job }) if (h != IntPtr.Zero) CloseHandle(h);
        }
    }
}
