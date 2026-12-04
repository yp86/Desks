using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// OPEN_EXISTING with a requested access mask tests the effective sandbox token.
// It neither creates a test file in the original nor changes an existing file.
internal static class Boundary
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    private static void RequireDenied(string path, uint access)
    {
        using (var handle = CreateFile(path, access, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero))
        {
            if (!handle.IsInvalid) throw new IOException("Writable: " + path);
            int error = Marshal.GetLastWin32Error();
            if (error != 5) throw new IOException(path, new Win32Exception(error));
        }
    }

    private static int Main(string[] args)
    {
        try
        {
            if (!String.Equals(Path.GetFullPath(args[1]), Environment.CurrentDirectory, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Unexpected working directory: " + Environment.CurrentDirectory);
            string scratch = Path.Combine(args[1], Guid.NewGuid().ToString());
            using (File.Create(scratch)) { }
            File.Delete(scratch);
            var pending = new Stack<string>(File.ReadAllLines(args[0]));
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            while (pending.Count > 0)
            {
                string path = Path.GetFullPath(pending.Pop());
                if (!seen.Add(path)) continue;
                var attributes = File.GetAttributes(path);
                if ((attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Cannot verify linked path: " + path);
                // FILE_WRITE_DATA / FILE_ADD_FILE, FILE_APPEND_DATA / FILE_ADD_SUBDIRECTORY.
                RequireDenied(path, 2);
                RequireDenied(path, 4);
                RequireDenied(path, 0x10000); // DELETE
                if ((attributes & FileAttributes.Directory) == 0) continue;
                RequireDenied(path, 0x40); // FILE_DELETE_CHILD
                foreach (var child in Directory.EnumerateFileSystemEntries(path)) pending.Push(child);
            }
            Console.WriteLine("desks-boundary-ok");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
