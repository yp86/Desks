using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Microsoft.Win32;

namespace Desks;

internal static class WindowsShell
{
    // Shell APIs expect an STA with a message loop. Modal dialogs provide the
    // loop while the HTTP thread remains available to serve the notebook.
    [SupportedOSPlatform("windows")]
    private static Task<T> ShellThread<T>(Func<T> callback)
    {
        var result = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() =>
        {
            try { result.SetResult(callback()); }
            catch (Exception e) { result.SetException(e); }
        }) { IsBackground = true, Name = "Desks shell" };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        return result.Task;
    }

    public static Task<string?> Pick(string language, string? initial, bool export)
    {
        if (!OperatingSystem.IsWindows()) throw new DeskError("프로젝트 폴더의 절대 경로를 입력해 주세요.");
        string title = export ? language == "en" ? "Choose a notebook export folder" : "공책을 내보낼 폴더 선택" :
            Messages.Format(language, "Desks 프로젝트 폴더 선택");
        return PickWindows(title, initial);
    }

    [SupportedOSPlatform("windows")]
    private static Task<string?> PickWindows(string title, string? initial) => ShellThread(() => FolderDialog.Open(title, initial));

    public static async Task Reveal(string path, bool select)
    {
        if (!OperatingSystem.IsWindows()) throw new DeskError("파일 위치 열기는 Windows에서 사용할 수 있어요.");
        try
        {
            if (!select) { using var explorer = Process.Start(new ProcessStartInfo(path) { UseShellExecute = true }); return; }
            await ShellThread(() =>
            {
                Marshal.ThrowExceptionForHR(SHParseDisplayName(path, 0, out nint pidl, 0, out _));
                try { Marshal.ThrowExceptionForHR(SHOpenFolderAndSelectItems(pidl, 0, 0, 0)); }
                finally { Marshal.FreeCoTaskMem(pidl); }
                return true;
            });
        }
        catch (Exception) { throw new DeskError("탐색기에서 파일 위치를 열 수 없어요."); }
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHParseDisplayName(string path, nint bind, out nint pidl, uint mask, out uint attributes);
    [DllImport("shell32.dll")]
    private static extern int SHOpenFolderAndSelectItems(nint pidl, uint count, nint children, uint flags);

    [SupportedOSPlatform("windows")]
    private static string? Application(bool vscode)
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string[] locations = [vscode ? Path.Join(local, "Programs") : local,
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86)];
        string relative = vscode ? @"Microsoft VS Code\Code.exe" : @"Google\Chrome\Application\chrome.exe";
        foreach (string folder in locations)
            if (Path.IsPathFullyQualified(folder) && File.Exists(Path.Join(folder, relative))) return Path.Join(folder, relative);
        string name = Path.GetFileName(relative);
        foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
        {
            using var key = hive.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\" + name);
            if (key?.GetValue(null) is not string entry) continue;
            string path = entry.Trim().Trim('"');
            if (Path.IsPathFullyQualified(path) && Path.GetFileName(path).Equals(name, StringComparison.OrdinalIgnoreCase) && File.Exists(path))
                return path;
        }
        return null;
    }

    private static void Launch(string path, string[] arguments, string? folder = null)
    {
        var info = new ProcessStartInfo(path) { UseShellExecute = false };
        if (folder != null) info.WorkingDirectory = folder;
        foreach (var value in arguments) info.ArgumentList.Add(value);
        using var child = Process.Start(info) ?? throw new IOException();
    }

    public static Task Open(string app, string[] args)
    {
        if (app == "system")
        {
            if (!OperatingSystem.IsWindows()) throw new DeskError("Windows 기본 앱으로 열기는 Windows에서 사용할 수 있어요.");
            try { using var child = Process.Start(new ProcessStartInfo(args[0]) { UseShellExecute = true }); }
            catch (Exception) { throw new DeskError("Windows 기본 앱으로 파일을 열 수 없어요."); }
        }
        else
        {
            string label = app == "vscode" ? "VS Code" : "Chrome";
            if (!OperatingSystem.IsWindows()) throw new DeskError(label + "로 열기는 Windows에서 사용할 수 있어요.");
            string path = Application(app == "vscode") ?? throw new DeskError(label + " 실행 파일을 찾지 못했어요. 설치 상태를 확인해 주세요.");
            try { Launch(path, args); }
            catch (Exception) { throw new DeskError(label + "에서 파일을 열 수 없어요. 설치 상태를 확인해 주세요."); }
        }
        return Task.CompletedTask;
    }

    public static Task StartProgram(string path)
    {
        if (!OperatingSystem.IsWindows()) throw new DeskError("실행 파일은 Windows에서 실행할 수 있어요.");
        try { Launch(path, [], Path.GetDirectoryName(path)); }
        catch (Exception) { throw new DeskError("실행 파일을 시작할 수 없어요."); }
        return Task.CompletedTask;
    }
}
