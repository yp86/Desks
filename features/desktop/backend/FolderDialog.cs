using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace Desks;

[SupportedOSPlatform("windows")]
internal static class FolderDialog
{
    private static readonly Guid OpenDialog = new("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7");
    private const uint PickFolders = 0x20, FileSystem = 0x40, PathMustExist = 0x800;
    private const uint FileSystemPath = 0x80058000;
    private const int Cancelled = unchecked((int)0x800704C7);

    public static string? Open(string title, string? initial)
    {
        var dialog = (IFileDialog)Activator.CreateInstance(Type.GetTypeFromCLSID(OpenDialog, true)!)!;
        try
        {
            dialog.GetOptions(out uint options);
            dialog.SetOptions(options | PickFolders | FileSystem | PathMustExist);
            dialog.SetTitle(title);
            if (Directory.Exists(initial))
            {
                Guid iid = typeof(IShellItem).GUID;
                if (SHCreateItemFromParsingName(initial, 0, in iid, out var start) == 0)
                {
                    try { dialog.SetFolder(start); }
                    finally { Marshal.ReleaseComObject(start); }
                }
            }
            int status = dialog.Show(0);
            if (status == Cancelled) return null;
            Marshal.ThrowExceptionForHR(status);
            dialog.GetResult(out var selected);
            try
            {
                selected.GetDisplayName(FileSystemPath, out nint path);
                try { return Marshal.PtrToStringUni(path); }
                finally { Marshal.FreeCoTaskMem(path); }
            }
            finally { Marshal.ReleaseComObject(selected); }
        }
        finally { Marshal.ReleaseComObject(dialog); }
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHCreateItemFromParsingName(string path, nint context, in Guid iid, out IShellItem item);

    // Preserve the vtable order up to the last method used.
    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler();
        void GetParent();
        void GetDisplayName(uint type, out nint name);
    }

    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(nint parent);
        void SetFileTypes();
        void SetFileTypeIndex();
        void GetFileTypeIndex();
        void Advise();
        void Unadvise();
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder();
        void SetFolder(IShellItem folder);
        void GetFolder();
        void GetCurrentSelection();
        void SetFileName();
        void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel();
        void SetFileNameLabel();
        void GetResult(out IShellItem item);
    }
}
