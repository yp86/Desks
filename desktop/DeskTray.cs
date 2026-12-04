using System.Runtime.InteropServices;

namespace Desks;

// WinForms NotifyIcon does not expose NIIF_NOSOUND. The shell still owns the balloon and its click target.
internal sealed class DeskTray : NativeWindow, IDisposable
{
    const int Callback = 0x800, MouseDoubleClick = 0x203, ContextMenu = 0x7b, KeySelect = 0x401;
    const int BalloonHide = 0x403, BalloonTimeout = 0x404, BalloonClick = 0x405;
    const uint Add = 0, Modify = 1, Delete = 2, SetFocus = 3, SetVersion = 4;
    const uint MessageFlag = 1, IconFlag = 2, TipFlag = 4, InfoFlag = 16, ShowTipFlag = 128;
    const uint InfoIcon = 1, NoSound = 16;
    readonly uint taskbarCreated = RegisterWindowMessage("TaskbarCreated");
    readonly Icon icon;
    readonly ContextMenuStrip menu;
    readonly Action open;
    sealed record Notice(string Title, string Body, Action Open);
    readonly Queue<Notice> notices = new();
    Notice? current;

    internal DeskTray(Icon icon, ContextMenuStrip menu, Action open)
    {
        this.icon = icon;
        this.menu = menu;
        this.open = open;
        CreateHandle(new CreateParams());
        Register();
        menu.Closed += MenuClosed;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct IconData
    {
        public uint Size;
        public IntPtr Window;
        public uint Id, Flags, CallbackMessage;
        public IntPtr Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string? Tip;
        public uint State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string? Info;
        public uint Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string? Title;
        public uint InfoFlags;
        public Guid Guid;
        public IntPtr BalloonIcon;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern bool Shell_NotifyIcon(uint command, ref IconData data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern uint RegisterWindowMessage(string name);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr window);

    IconData Data(uint flags = 0) => new() { Size = (uint)Marshal.SizeOf<IconData>(), Window = Handle, Id = 1, Flags = flags };

    void Register()
    {
        var data = Data(MessageFlag | IconFlag | TipFlag | ShowTipFlag);
        data.CallbackMessage = Callback;
        data.Icon = icon.Handle;
        data.Tip = DesktopLanguage.Caption("OfficeTitle");
        if (Shell_NotifyIcon(Add, ref data))
        {
            data.Version = 4;
            Shell_NotifyIcon(SetVersion, ref data);
        }
    }

    internal void UpdateTip()
    {
        var data = Data(TipFlag | ShowTipFlag);
        data.Tip = DesktopLanguage.Caption("OfficeTitle");
        Shell_NotifyIcon(Modify, ref data);
    }

    internal void ShowNotice(string title, string body, Action openNotebook)
    {
        notices.Enqueue(new Notice(title, body, openNotebook));
        ShowNext();
    }

    internal void ClearPendingNotices() => notices.Clear();

    // Shell callbacks identify the icon. Keep its click target until that balloon finishes.
    void ShowNext()
    {
        while (current == null && notices.TryDequeue(out var notice))
        {
            current = notice;
            if (!DisplayNotice(notice)) current = null;
        }
    }

    bool DisplayNotice(Notice notice)
    {
        var data = Data(InfoFlag);
        data.Title = notice.Title[..Math.Min(notice.Title.Length, 63)];
        data.Info = notice.Body[..Math.Min(notice.Body.Length, 255)];
        data.InfoFlags = InfoIcon | NoSound;
        return Shell_NotifyIcon(Modify, ref data);
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == taskbarCreated)
        {
            Register();
            if (current != null && !DisplayNotice(current)) current = null;
            ShowNext();
        }
        if (m.Msg == Callback)
        {
            switch ((int)m.LParam & 0xffff)
            {
                case ContextMenu:
                    var point = new Point(unchecked((short)(long)m.WParam), unchecked((short)((long)m.WParam >> 16)));
                    SetForegroundWindow(Handle);
                    menu.Show(point == new Point(-1, -1) ? Cursor.Position : point);
                    break;
                case MouseDoubleClick:
                case KeySelect:
                    open();
                    break;
                case BalloonClick:
                case BalloonHide:
                case BalloonTimeout:
                    var finished = current;
                    current = null;
                    if (((int)m.LParam & 0xffff) == BalloonClick) finished?.Open();
                    ShowNext();
                    break;
            }
        }
        base.WndProc(ref m);
    }

    void MenuClosed(object? sender, ToolStripDropDownClosedEventArgs e)
    {
        var data = Data();
        Shell_NotifyIcon(SetFocus, ref data);
    }

    public void Dispose()
    {
        if (Handle == IntPtr.Zero) return;
        menu.Closed -= MenuClosed;
        current = null;
        notices.Clear();
        var data = Data();
        Shell_NotifyIcon(Delete, ref data);
        DestroyHandle();
    }
}
