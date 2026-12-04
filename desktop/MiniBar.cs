using System.Drawing.Drawing2D;
using System.Text.Json;
using Microsoft.Win32;
using static Desks.DesktopLanguage;

namespace Desks;

internal sealed record MiniBarItem(Guid Desk, string Title, string Kind, string Label, string Project, string Provider, string? ProviderId = null,
    int ResultCount = 0, string? ResultId = null, string[]? Attention = null, string? ResultSound = null,
    string? QueuedRun = null, string? RunningRun = null, string? StatusIcon = null)
{
    internal bool Unread { get; init; }
    internal string ProjectAndProvider => string.IsNullOrEmpty(Provider) ? Project : $"{Project} · {Provider}";
    public override string ToString() => $"{Title} · {Label} · {ProjectAndProvider}" + (Unread ? " · " + Caption("Unread") : "");
}

internal sealed record MiniBarSettings(bool Enabled = false, bool AlwaysOnTop = true, int? X = null, int? Y = null,
    bool Sounds = true, bool StartSound = false)
{
    static readonly string FilePath = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA") ??
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Desks", "minibar.json");

    internal static MiniBarSettings Load()
    {
        try { return JsonSerializer.Deserialize<MiniBarSettings>(File.ReadAllText(FilePath)) ?? new(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) { return new(); }
    }

    internal void Save()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
            File.WriteAllText(FilePath + ".tmp", JsonSerializer.Serialize(this));
            File.Move(FilePath + ".tmp", FilePath, true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { System.Diagnostics.Trace.WriteLine(e); }
    }
}

// Owner-drawn ListBox repaints in place and flickers on hover unless it is double-buffered.
sealed class SmoothList : ListBox
{
    internal SmoothList()
    {
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
        DoubleBuffered = true;
    }
    // With UserPaint the native list no longer paints itself, so draw the rows through the owner-draw event.
    protected override void OnPaint(PaintEventArgs e)
    {
        using (var back = new SolidBrush(BackColor)) e.Graphics.FillRectangle(back, e.ClipRectangle);
        for (int i = TopIndex; i >= 0 && i < Items.Count; i++)
        {
            var bounds = GetItemRectangle(i);
            if (bounds.Top > ClientSize.Height) break;
            if (!bounds.IntersectsWith(e.ClipRectangle)) continue;
            var state = DrawItemState.None;
            if (SelectedIndices.Contains(i)) state |= DrawItemState.Selected;
            if (Focused && i == SelectedIndex) state |= DrawItemState.Focus;
            OnDrawItem(new DrawItemEventArgs(e.Graphics, Font, bounds, i, state, ForeColor, BackColor));
        }
    }
}

internal sealed class MiniBar : Form
{
    static readonly Color Paper = Color.FromArgb(255, 254, 251), Ink = Color.FromArgb(29, 28, 26),
        Muted = Color.FromArgb(99, 96, 88), Line = Color.FromArgb(210, 205, 194),
        Hover = Color.FromArgb(248, 245, 238), Pick = Color.FromArgb(239, 234, 222), Pill = Color.FromArgb(237, 233, 222);
    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    int hover = -1;
    bool chevronDown;
    const TextFormatFlags TextStyle = TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter |
        TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
    readonly Panel header = new();
    readonly Button toggle = new() { FlatStyle = FlatStyle.Flat, TabStop = true, UseVisualStyleBackColor = false };
    readonly ListBox list = new SmoothList() { DrawMode = DrawMode.OwnerDrawFixed, IntegralHeight = false, BorderStyle = BorderStyle.None };
    readonly Icon emblem;
    readonly Action<Guid> openDesk;
    Dictionary<Guid, MiniBarItem>? previousSnapshot;
    bool hasUnread;
    MiniBarSettings settings;
    Point anchor, press, startAnchor;
    bool expanded, opensUp, pressed, moved, received;
    internal MiniBar(Icon emblem, Action<Guid> openDesk)
    {
        this.emblem = emblem;
        this.openDesk = openDesk;
        settings = MiniBarSettings.Load();
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        TopMost = settings.AlwaysOnTop;
        AutoScaleMode = AutoScaleMode.None;
        BackColor = Line;
        ForeColor = Ink;
        header.BackColor = list.BackColor = toggle.BackColor = Paper;
        toggle.FlatAppearance.BorderSize = 0;
        toggle.FlatAppearance.MouseOverBackColor = Hover;
        toggle.FlatAppearance.MouseDownBackColor = Pick;
        toggle.Paint += DrawChevron;
        toggle.Cursor = list.Cursor = Cursors.Hand;
        list.MouseMove += (_, e) => SetHover(list.IndexFromPoint(e.Location));
        list.MouseLeave += (_, _) => SetHover(-1);
        header.Controls.Add(toggle);
        Controls.AddRange([header, list]);
        header.Paint += DrawHeader;
        header.MouseDown += BeginDrag;
        header.MouseMove += Drag;
        header.MouseUp += EndDrag;
        header.MouseCaptureChanged += (_, _) => { if (pressed && !header.Capture) FinishDrag(); };
        toggle.Click += (_, _) => ToggleList();
        list.DrawItem += DrawRow;
        list.MouseClick += (_, e) =>
        {
            int index = list.IndexFromPoint(e.Location);
            if (e.Button == MouseButtons.Left && index >= 0) OpenRow(index);
        };
        list.KeyDown += (_, e) => { if (e.KeyCode == Keys.Enter && list.SelectedIndex >= 0) { OpenRow(list.SelectedIndex); e.Handled = true; } };
        KeyPreview = true;
        KeyDown += (_, e) => { if (expanded && e.KeyCode == Keys.Escape) { ToggleList(); e.Handled = true; } };

        var area = Screen.PrimaryScreen!.WorkingArea;
        anchor = settings.X is int x && settings.Y is int y ? new Point(x, y) : new Point(area.Right - Px(326), area.Top + Px(16));
        ApplyLanguage();
        SystemEvents.DisplaySettingsChanged += ScreenChanged;
        SystemEvents.UserPreferenceChanged += PreferencesChanged;
    }

    internal bool EnabledInTray => settings.Enabled;
    internal void ApplyLanguage()
    {
        Text = Caption("BarTitle");
        list.AccessibleName = Caption("ProgressList");
        header.AccessibleName = Caption(hasUnread ? "BarUnread" : "Bar");
        Arrange();
        list.Invalidate();
    }
    internal bool SoundsEnabled => settings.Sounds;
    internal bool StartSoundEnabled => settings.StartSound;
    internal void SetSounds(bool sounds, bool startSound)
    {
        settings = settings with { Sounds = sounds, StartSound = startSound };
        settings.Save();
    }
    protected override bool ShowWithoutActivation => true;
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int round = 2; // DWMWCP_ROUND. Windows 10 ignores it and keeps square corners.
        DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
    }
    void SetHover(int index)
    {
        if (index == hover) return;
        int old = hover;
        hover = index;
        // Repaint only the two rows that changed so the others do not redraw.
        foreach (int row in new[] { old, index })
            if (row >= 0 && row < list.Items.Count) list.Invalidate(list.GetItemRectangle(row));
    }
    int Px(int logical) => LogicalToDeviceUnits(logical);
    internal void SetEnabledInTray(bool enabled)
    {
        settings = settings with { Enabled = enabled };
        settings.Save();
        if (enabled) { Arrange(); Show(); }
        else Hide();
    }
    internal void SetAlwaysOnTop(bool enabled)
    {
        TopMost = enabled;
        settings = settings with { AlwaysOnTop = enabled };
        settings.Save();
    }

    internal DeskSound ApplySnapshot(MiniBarItem[] rows, MiniBarItem[] otherDesks, Guid? readDesk)
    {
        DeskSound sound = DeskSound.None;
        var next = new Dictionary<Guid, MiniBarItem>();
        var visible = new List<MiniBarItem>();
        void Observe(MiniBarItem row, bool normallyVisible)
        {
            // Keep the comparison baseline so restoring a notebook does not replay its last notification.
            if (row.Kind == "deferred")
            {
                next[row.Desk] = row with { Unread = false };
                return;
            }
            MiniBarItem? old = null;
            previousSnapshot?.TryGetValue(row.Desk, out old);
            bool newResult = row.ResultCount > (old?.ResultCount ?? 0) ||
                (row.ResultId != null && row.ResultId != old?.ResultId);
            var requests = (row.Attention ?? []).Except(old?.Attention ?? []).ToArray();
            bool newRequest = requests.Length != 0;
            bool unread = previousSnapshot != null && row.Kind != "done" && row.Desk != readDesk &&
                (old?.Unread == true || newResult || newRequest);
            if (previousSnapshot != null && row.Kind != "done" && row.Desk != readDesk && settings.Sounds)
            {
                var cue = DeskSounds.ForChange(row, old, newResult, requests, settings.StartSound);
                if (cue > sound) sound = cue;
            }
            row = row with { Unread = unread };
            next[row.Desk] = row;
            // Step IDs belong to the tracker. The list only needs the resulting dot.
            if (normallyVisible || unread) visible.Add(row with { Attention = null });
        }
        foreach (var row in rows) Observe(row, true);
        foreach (var row in otherDesks) Observe(row, false);
        previousSnapshot = next;
        SetItems(visible.ToArray());
        return sound;
    }

    internal void SetItems(MiniBarItem[] items)
    {
        // A focus change with identical rows must not reset a selection or interrupt a click.
        if (received && items.SequenceEqual(list.Items.Cast<MiniBarItem>())) return;
        received = true;
        hasUnread = items.Any(item => item.Unread);
        header.AccessibleName = Caption(hasUnread ? "BarUnread" : "Bar");
        var top = list.TopIndex >= 0 && list.TopIndex < list.Items.Count ? (MiniBarItem)list.Items[list.TopIndex]! : null;
        var selected = list.SelectedItem as MiniBarItem;
        list.BeginUpdate();
        try
        {
            list.Items.Clear();
            list.Items.AddRange(items);
            if (selected != null) list.SelectedIndex = Array.FindIndex(items, x => x.Desk == selected.Desk);
            if (top != null && items.Length > 0) list.TopIndex = Math.Max(0, Array.FindIndex(items, x => x.Desk == top.Desk));
            if (items.Length == 0) expanded = false;
            Arrange();
        }
        finally { list.EndUpdate(); }
    }

    void Arrange()
    {
        int bar = Px(36), row = Px(46);
        var area = Screen.FromPoint(anchor).WorkingArea;
        int width = Math.Min(Px(340), area.Width);
        if (!pressed)
        {
            anchor.X = Math.Clamp(anchor.X, area.Left, area.Right - width);
            anchor.Y = Math.Clamp(anchor.Y, area.Top, Math.Max(area.Top, area.Bottom - bar));
            opensUp = anchor.Y - area.Top > area.Bottom - anchor.Y - bar;
        }
        int room = opensUp ? anchor.Y - area.Top : area.Bottom - anchor.Y - bar;
        int extra = expanded ? Math.Clamp(room, 0, Math.Min(3, list.Items.Count) * row + 1) : 0;
        // The saved point is always the header, including when the list is above it.
        SetBounds(anchor.X, anchor.Y - (opensUp ? extra : 0), width, bar + extra);
        header.SetBounds(1, (opensUp ? extra : 0) + 1, width - 2, bar - 2);
        toggle.SetBounds(header.Width - Px(34), 0, Px(34), header.Height);
        chevronDown = expanded == opensUp;
        toggle.Invalidate();
        toggle.AccessibleName = Caption(expanded ? "Collapse" : "Expand");
        toggle.Enabled = list.Items.Count != 0;
        list.ItemHeight = row;
        list.SetBounds(1, opensUp ? 1 : bar, width - 2, Math.Max(0, extra - 1));
        list.Visible = extra > 0;
        header.Invalidate();
    }

    void ToggleList()
    {
        if (list.Items.Count == 0) return;
        expanded = !expanded;
        Arrange();
    }
    void OpenRow(int index) => openDesk(((MiniBarItem)list.Items[index]!).Desk);
    void BeginDrag(object? sender, MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) return;
        press = header.PointToScreen(e.Location);
        startAnchor = anchor;
        pressed = true;
        moved = false;
        header.Capture = true;
    }
    void Drag(object? sender, MouseEventArgs e)
    {
        if (!pressed) return;
        var cursor = header.PointToScreen(e.Location);
        int dx = cursor.X - press.X, dy = cursor.Y - press.Y;
        if (!moved && Math.Abs(dx) < SystemInformation.DragSize.Width / 2 && Math.Abs(dy) < SystemInformation.DragSize.Height / 2) return;
        moved = true;
        anchor = new Point(startAnchor.X + dx, startAnchor.Y + dy);
        Location = new Point(anchor.X, anchor.Y - header.Top + 1);
    }
    void FinishDrag()
    {
        pressed = false;
        Arrange();
        if (!moved) return;
        settings = settings with { X = anchor.X, Y = anchor.Y };
        settings.Save();
    }
    void EndDrag(object? sender, MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left || !pressed) return;
        FinishDrag();
        header.Capture = false;
        if (!moved) ToggleList();
    }
    void ScreenChanged(object? sender, EventArgs e)
    {
        if (IsHandleCreated && !IsDisposed) BeginInvoke(() => { if (!IsDisposed && !pressed) Arrange(); });
    }
    void PreferencesChanged(object sender, UserPreferenceChangedEventArgs e) => ScreenChanged(sender, e);
    protected override void OnDpiChanged(DpiChangedEventArgs e)
    {
        base.OnDpiChanged(e);
        ScreenChanged(this, e);
    }

    void Write(Graphics g, string text, Color color, int x, int y, int w, int h, TextFormatFlags extra = 0, Font? font = null)
    {
        if (w > 0) TextRenderer.DrawText(g, text, font ?? Font, new Rectangle(x, y, w, h), color, TextStyle | extra);
    }
    int Measure(Graphics g, string text) => TextRenderer.MeasureText(g, text, Font, Size.Empty, TextStyle & ~TextFormatFlags.EndEllipsis).Width;
    void DrawUnread(Graphics g, int x, int y)
    {
        var state = g.Save();
        try
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var dot = new Rectangle(x, y, Px(8), Px(8));
            using var fill = new SolidBrush(Color.FromArgb(195, 47, 58));
            using var border = new Pen(Color.White, Px(1));
            g.FillEllipse(fill, dot);
            g.DrawEllipse(border, dot);
        }
        finally { g.Restore(state); }
    }
    // The text shade of Claude is darker than its key color so the label stays above 4.5:1 on its soft fill.
    static (Color Text, Color Soft)? ProviderColors(MiniBarItem item) => (item.ProviderId ?? item.Provider)?.ToLowerInvariant() switch
    {
        "codex" => (Color.FromArgb(47, 107, 82), Color.FromArgb(228, 238, 232)),
        "claude" => (Color.FromArgb(160, 70, 34), Color.FromArgb(247, 231, 221)),
        _ => null
    };
    int DrawProvider(Graphics g, MiniBarItem item, int right, int centerY)
    {
        if (ProviderColors(item) is not { } colors || string.IsNullOrEmpty(item.Provider)) return right;
        int w = Measure(g, item.Provider) + Px(14), h = Px(20);
        var pill = new Rectangle(right - w, centerY - h / 2, w, h);
        FillRound(g, pill, colors.Soft);
        Write(g, item.Provider, colors.Text, pill.X, pill.Y, w, h, TextFormatFlags.HorizontalCenter);
        return pill.X - Px(8);
    }
    void DrawHeader(object? sender, PaintEventArgs e)
    {
        var g = e.Graphics;
        int h = header.Height, x = Px(38), end = toggle.Left - Px(4), badge = Px(20);
        if (expanded && opensUp)
        {
            using var edge = new Pen(Line);
            g.DrawLine(edge, 0, 0, header.Width, 0);
        }
        g.DrawIcon(emblem, new Rectangle(Px(9), (h - badge) / 2, badge, badge));
        if (hasUnread) DrawUnread(g, Px(24), (h - badge) / 2 - Px(2));
        int count = list.Items.Count;
        if (expanded || count == 0)
        {
            string caption = expanded ? string.Format(Culture, Caption(count == 1 ? "TaskCountOne" : "TaskCountOther"), count)
                : Caption(received ? "NoOpenTasks" : "LoadingTasks");
            Write(g, caption, Ink, x, 0, end - x, h);
            return;
        }
        var first = (MiniBarItem)list.Items[0]!;
        end = DrawProvider(g, first, end, h / 2);
        if (count > 1)
        {
            string more = $"+{count - 1}";
            var pill = new Rectangle(0, (h - Px(20)) / 2, Measure(g, more) + Px(12), Px(20));
            pill.X = end - pill.Width;
            FillRound(g, pill, Pill);
            Write(g, more, Muted, pill.X, pill.Y, pill.Width, pill.Height, TextFormatFlags.HorizontalCenter);
            end = pill.X - Px(6);
        }
        int icon = Px(28);
        MiniBarStatusArt.DrawTile(g, first.StatusIcon ?? first.Kind, first.Kind, new Rectangle(x, (h - icon) / 2, icon, icon));
        x += icon + Px(6);
        Write(g, $"{first.Label} · {first.Title}", Ink, x, 0, end - x, h);
    }
    void DrawChevron(object? sender, PaintEventArgs e)
    {
        var g = e.Graphics;
        var r = toggle.ClientRectangle;
        if (!toggle.Enabled) return;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        float cx = r.Width / 2f, cy = r.Height / 2f, w = Px(4), s = chevronDown ? 1 : -1;
        using var pen = new Pen(Muted, Math.Max(1.5f, Px(2) * 0.8f)) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
        g.DrawLines(pen, [new PointF(cx - w, cy - s * w / 2), new PointF(cx, cy + s * w / 2), new PointF(cx + w, cy - s * w / 2)]);
        if (toggle.Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(g, Rectangle.Inflate(r, -Px(3), -Px(3)));
    }
    void DrawRow(object? sender, DrawItemEventArgs e)
    {
        if (e.Index < 0) return;
        var item = (MiniBarItem)list.Items[e.Index]!;
        var r = e.Bounds;
        var g = e.Graphics;
        bool selected = e.State.HasFlag(DrawItemState.Selected);
        string statusIcon = item.StatusIcon ?? item.Kind;
        var accent = MiniBarStatusArt.ToneOf(item.Kind, statusIcon).Text;
        using (var back = new SolidBrush(selected ? Pick : e.Index == hover ? Hover : Paper)) g.FillRectangle(back, r);
        if (selected)
        {
            using var bar = new SolidBrush(accent);
            g.FillRectangle(bar, r.X, r.Y + 1, Px(3), r.Height - 1);
        }
        if (e.Index > 0 || !opensUp)
        {
            using var divider = new Pen(e.Index == 0 ? Line : Pill);
            int inset = e.Index == 0 ? 0 : Px(12);
            g.DrawLine(divider, r.X + inset, r.Top, r.Right - inset, r.Top);
        }
        int icon = Px(32), x = Px(10) + icon + Px(8);
        var box = new Rectangle(Px(10), r.Top + (r.Height - icon) / 2, icon, icon);
        MiniBarStatusArt.DrawTile(g, statusIcon, item.Kind, box);
        if (item.Unread) DrawUnread(g, box.Right - Px(6), box.Top - Px(2));
        int end = DrawProvider(g, item, r.Right - Px(10), r.Top + r.Height / 2);
        using var bold = new Font(Font, FontStyle.Bold);
        Write(g, item.Title, Ink, x, r.Y + Px(4), end - x, Px(20), 0, item.Unread ? bold : Font);
        int label = Math.Min(Measure(g, item.Label), Math.Max(0, end - x));
        Write(g, item.Label, accent, x, r.Y + Px(24), label, Px(18));
        Write(g, $"· {item.Project}", Muted, x + label + Px(5), r.Y + Px(24), end - x - label - Px(5), Px(18));
        e.DrawFocusRectangle();
    }
    static GraphicsPath RoundRect(float x, float y, float w, float h, float r)
    {
        float d = r * 2;
        var path = new GraphicsPath();
        path.AddArc(x, y, d, d, 180, 90);
        path.AddArc(x + w - d, y, d, d, 270, 90);
        path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
        path.AddArc(x, y + h - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
    static void FillRound(Graphics g, Rectangle r, Color color)
    {
        var state = g.Save();
        try
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using var path = RoundRect(r.X, r.Y, r.Width, r.Height, r.Height / 2f);
            using var brush = new SolidBrush(color);
            g.FillPath(brush, path);
        }
        finally { g.Restore(state); }
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            SystemEvents.DisplaySettingsChanged -= ScreenChanged;
            SystemEvents.UserPreferenceChanged -= PreferencesChanged;
        }
        base.Dispose(disposing);
    }
}
