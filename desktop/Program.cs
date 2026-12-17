using System.Diagnostics;
using System.Globalization;
using System.Net.Http.Json;
using System.Reflection;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using static Desks.DesktopLanguage;

namespace Desks;

internal static class Program
{
    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        using var activation = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\Desks.ShowOffice", out bool first);
        if (!first) { activation.Set(); return; }
        using var window = new DeskWindow();
        _ = window.Handle;
        var registration = ThreadPool.RegisterWaitForSingleObject(activation, (_, _) =>
        {
            if (!window.IsDisposed && window.IsHandleCreated)
                window.BeginInvoke(window.RestoreWindow);
        }, null, Timeout.Infinite, false);
        try { Application.Run(window); }
        finally { registration.Unregister(null); }
    }
}

internal sealed class DeskWindow : Form
{
    const string Origin = "http://127.0.0.1:43817";
    readonly WebView2 view = new() { Dock = DockStyle.Fill };
    readonly Panel startup = new() { Dock = DockStyle.Fill, BackColor = Color.FromArgb(243, 241, 236) };
    readonly PictureBox illustration = new() { SizeMode = PictureBoxSizeMode.Zoom, TabStop = false };
    readonly Label status = new() { Text = "Desks", AutoSize = true };
    readonly ContextMenuStrip menu = new();
    readonly ToolStripMenuItem restart = new() { Name = "Restart", Enabled = false };
    readonly DeskTray tray;
    readonly DeskSounds sounds = new();
    readonly MiniBar miniBar;
    Guid? openingDesk;
    Process? server;
    string? projectFolder;
    bool exiting, readyToClose, ownsServer;
    FormWindowState restoreState = FormWindowState.Normal;

    internal DeskWindow()
    {
        Text = "Desks";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1280, 860);
        MinimumSize = new Size(540, 420);
        Controls.Add(view);
        startup.Controls.Add(illustration);
        startup.Controls.Add(status);
        startup.Layout += (_, _) =>
        {
            int width = Math.Min(LogicalToDeviceUnits(480), Math.Min(startup.ClientSize.Width * 9 / 10, startup.ClientSize.Height * 4 / 5));
            int height = width * 5 / 8;
            int gap = LogicalToDeviceUnits(16);
            int top = (startup.ClientSize.Height - height - gap - status.Height) / 2;
            illustration.SetBounds((startup.ClientSize.Width - width) / 2, top, width, height);
            int labelTop = exiting ? (startup.ClientSize.Height - status.Height) / 2 : top + height + gap;
            status.Location = new Point((startup.ClientSize.Width - status.Width) / 2, labelTop);
        };
        Controls.Add(startup);
        startup.BringToFront();
        menu.Items.Add(null, null, (_, _) => RestoreWindow()).Name = "OpenDesks";
        menu.Items.Add(null, null, (_, _) => ShowOffice()).Name = "Office";
        menu.Items.Add(new ToolStripSeparator());
        miniBar = new MiniBar(Icon ?? SystemIcons.Application, desk => OpenNotebook(desk));
        var showBar = new ToolStripMenuItem { Name = "ShowBar", CheckOnClick = true, Checked = miniBar.EnabledInTray };
        miniBar.FormClosing += (_, e) =>
        {
            if (e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            showBar.Checked = false;
        };
        var pinBar = new ToolStripMenuItem { Name = "PinBar", CheckOnClick = true, Checked = miniBar.TopMost };
        pinBar.CheckedChanged += (_, _) => miniBar.SetAlwaysOnTop(pinBar.Checked);
        var sound = new ToolStripMenuItem { Name = "Sound", CheckOnClick = true, Checked = miniBar.SoundsEnabled };
        var startSound = new ToolStripMenuItem { Name = "StartSound", CheckOnClick = true, Checked = miniBar.StartSoundEnabled, Enabled = sound.Checked };
        sound.CheckedChanged += (_, _) =>
        {
            startSound.Enabled = sound.Checked;
            miniBar.SetSounds(sound.Checked, startSound.Checked);
        };
        startSound.CheckedChanged += (_, _) => miniBar.SetSounds(sound.Checked, startSound.Checked);
        menu.Items.AddRange(new ToolStripItem[] { showBar, pinBar, new ToolStripSeparator(), sound, startSound, new ToolStripSeparator() });
        restart.Click += async (_, _) => await Restart();
        menu.Items.Add(restart);
        menu.Items.Add(null, null, async (_, _) => await Quit()).Name = "Quit";
        SetMenuCaptions();
        tray = new DeskTray(Icon ?? SystemIcons.Application, menu, RestoreWindow);
        showBar.CheckedChanged += (_, _) =>
        {
            if (showBar.Checked) tray.ClearPendingNotices();
            miniBar.SetEnabledInTray(showBar.Checked);
        };
        Shown += async (_, _) =>
        {
            if (miniBar.EnabledInTray) miniBar.Show();
            await LoadOffice();
        };
        Resize += (_, _) =>
        {
            if (WindowState == FormWindowState.Minimized) Hide();
            else restoreState = WindowState;
        };
    }

    void SetMenuCaptions()
    {
        foreach (var item in menu.Items.OfType<ToolStripMenuItem>()) item.Text = Caption(item.Name!);
    }

    void ApplyLanguage(string? language)
    {
        if (!DesktopLanguage.Set(language)) return;
        SetMenuCaptions();
        miniBar.ApplyLanguage();
        tray.UpdateTip();
    }

    internal void RestoreWindow()
    {
        Show();
        WindowState = restoreState;
        Activate();
    }

    void ShowOffice()
    {
        RestoreWindow();
        view.CoreWebView2?.PostWebMessageAsString("office");
    }

    void OpenNotebook(Guid desk, Guid? run = null)
    {
        // Restoring focus can briefly expose the previous notebook before navigation.
        openingDesk = desk;
        RestoreWindow();
        view.Focus();
        view.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = run.HasValue ? "openNotice" : "openMiniBarDesk", desk, run }));
    }

    async Task LoadOffice()
    {
        try
        {
            var folder = new DirectoryInfo(AppContext.BaseDirectory);
            while (folder != null && !File.Exists(Path.Combine(folder.FullName, "features", "api", "backend", "Desks.Server.csproj"))) folder = folder.Parent;
            if (folder == null) throw new InvalidOperationException(Caption("MissingFolder"));
            projectFolder = folder.FullName;
            var artwork = Path.Combine(projectFolder, "public", "brand", "startup.png");
            if (File.Exists(artwork))
            {
                using var image = Image.FromFile(artwork);
                illustration.Image = new Bitmap(image);
            }
            status.Text = Caption("CheckingCliUpdates");
            var configuration = typeof(DeskWindow).Assembly.GetCustomAttribute<AssemblyConfigurationAttribute>()!.Configuration;
            var host = Path.Combine(projectFolder, "features", "api", "backend", "bin", configuration, "net10.0", "Desks.Server.exe");
            if (!File.Exists(host)) throw new InvalidOperationException(Caption("NoServer"));
            var start = new ProcessStartInfo(host, "--native-host") {
                WorkingDirectory = folder.FullName, CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            start.Environment["DESKS_WINDOWS_UI_LANGUAGE"] = CultureInfo.CurrentUICulture.Name;
            server = Process.Start(start) ?? throw new InvalidOperationException(Caption("NoServer"));
            var errors = server.StandardError.ReadToEndAsync();
            var line = await server.StandardOutput.ReadLineAsync();
            if (exiting) return;
            ownsServer = line == "OWNED " + Origin;
            if (!ownsServer && line != "SHARED " + Origin)
                throw new InvalidOperationException(await errors);
            restart.Enabled = true;

            using var http = new HttpClient();
            var health = await http.GetFromJsonAsync<JsonElement>(Origin + "/api/health");
            if (exiting) return;
            if (health.TryGetProperty("language", out var saved) && saved.ValueKind == JsonValueKind.String)
                ApplyLanguage(saved.GetString());
            Text = Caption("OfficeTitle");
            status.Text = Caption("OpeningOffice");
            string profile = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA") ??
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Desks", "WebView2");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile, new CoreWebView2EnvironmentOptions { Language = Culture.Name });
            if (exiting) return;
            await view.EnsureCoreWebView2Async(environment);
            if (exiting) return;
            var core = view.CoreWebView2;
            core.NavigationStarting += (_, e) => e.Cancel = !e.Uri.StartsWith(Origin + "/", StringComparison.Ordinal);
            await core.AddScriptToExecuteOnDocumentCreatedAsync("window.desksTrayNotifications = true;");
            if (exiting) return;
            core.WebMessageReceived += OnWebMessage;
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (e.IsUserInitiated && Uri.TryCreate(e.Uri, UriKind.Absolute, out var link) && link.Scheme is "https" or "http")
                    Process.Start(new ProcessStartInfo(link.AbsoluteUri) { UseShellExecute = true });
            };
            core.DocumentTitleChanged += (_, _) => Text = core.DocumentTitle;
            core.ContextMenuRequested += (_, e) =>
            {
                if (e.ContextMenuTarget.HasLinkUri && Uri.TryCreate(e.ContextMenuTarget.LinkUri, UriKind.Absolute, out var link) &&
                    link.GetLeftPart(UriPartial.Authority) == Origin && link.AbsolutePath == "/api/project-file" && link.Query.Length > 1)
                {
                    var openFolder = environment.CreateContextMenuItem(Caption("OpenFileFolder"), null, CoreWebView2ContextMenuItemKind.Command);
                    openFolder.CustomItemSelected += (_, _) => BeginInvoke(async () => await OpenFileFolder(link));
                    e.MenuItems.Insert(0, openFolder);
                }
                var home = environment.CreateContextMenuItem(Caption("Office"), null, CoreWebView2ContextMenuItemKind.Command);
                home.CustomItemSelected += (_, _) => ShowOffice();
                var hide = environment.CreateContextMenuItem(Caption("HideToTray"), null, CoreWebView2ContextMenuItemKind.Command);
                hide.CustomItemSelected += (_, _) => Hide();
                e.MenuItems.Add(home);
                e.MenuItems.Add(hide);
                var defaultReload = e.MenuItems.FirstOrDefault(item => item.Name == "reload");
                if (defaultReload != null) e.MenuItems.Remove(defaultReload);
                var reload = environment.CreateContextMenuItem(Caption("ReloadScreen"), null, CoreWebView2ContextMenuItemKind.Command);
                reload.CustomItemSelected += (_, _) => BeginInvoke(async () =>
                {
                    if (exiting) return;
                    try
                    {
                        await core.ExecuteScriptAsync("typeof window.desksReloadScreen === 'function' ? window.desksReloadScreen() : location.reload()");
                    }
                    catch (Exception error)
                    {
                        if (!exiting) MessageBox.Show(this, error.Message, Caption("ReloadScreen"), MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }
                });
                e.MenuItems.Add(reload);
                var restartApp = environment.CreateContextMenuItem(Caption("Restart"), null, CoreWebView2ContextMenuItemKind.Command);
                restartApp.CustomItemSelected += (_, _) => BeginInvoke(async () => await Restart());
                e.MenuItems.Add(restartApp);
            };
            core.NavigationCompleted += (_, _) => { if (!exiting) startup.Hide(); };
            core.Navigate(Origin + "/");
        }
        catch (Exception error)
        {
            if (exiting) return;
            MessageBox.Show(this, error.Message, Caption("OpenError"), MessageBoxButtons.OK, MessageBoxIcon.Error);
            await CloseOffice();
        }
    }

    async Task OpenFileFolder(Uri link)
    {
        if (exiting) return;
        try
        {
            using var http = new HttpClient();
            http.DefaultRequestHeaders.Add("Origin", Origin);
            using var response = await http.PostAsJsonAsync(Origin + "/api/openFileFolder" + link.Query, new { });
            if (!response.IsSuccessStatusCode)
            {
                var result = await response.Content.ReadFromJsonAsync<JsonElement>();
                throw new InvalidOperationException(result.GetProperty("error").GetString());
            }
        }
        catch (Exception error)
        {
            if (!exiting) MessageBox.Show(this, error.Message, Caption("OpenFileFolder"), MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!e.Source.StartsWith(Origin + "/", StringComparison.Ordinal)) return;
        using var doc = JsonDocument.Parse(e.WebMessageAsJson);
        var msg = doc.RootElement;
        if (msg.ValueKind == JsonValueKind.String && msg.GetString() == "restore") { RestoreWindow(); view.Focus(); return; }
        if (msg.ValueKind != JsonValueKind.Object) return;
        string? Field(string name) => msg.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        if (Field("type") == "notebookOpened")
        {
            if (Guid.TryParse(Field("desk"), out var opened) && opened == openingDesk) openingDesk = null;
            return;
        }
        if (Field("type") == "miniBar" && msg.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
        {
            ApplyLanguage(Field("language"));
            try
            {
                var rows = items.Deserialize<MiniBarItem[]>(JsonSerializerOptions.Web);
                var other = msg.TryGetProperty("otherDesks", out var hidden) ? hidden.Deserialize<MiniBarItem[]>(JsonSerializerOptions.Web) : [];
                if (rows != null && other != null && rows.Concat(other).All(row => row is { Desk: var id, Title: not null, Label: not null, Kind: not null } && id != Guid.Empty))
                {
                    var cue = miniBar.ApplySnapshot(rows, other, Guid.TryParse(Field("readDesk"), out var readDesk) &&
                        (openingDesk == null || openingDesk == readDesk) ? readDesk : null);
                    if (msg.TryGetProperty("notificationsOn", out var enabled) && enabled.ValueKind == JsonValueKind.True)
                        sounds.Play(cue);
                }
            }
            catch (JsonException) { return; }
            return;
        }
        if (Field("type") != "runNotice" || miniBar.EnabledInTray || Field("title") is not string title || Field("body") is not string body ||
            !Guid.TryParse(Field("desk"), out var desk) || !Guid.TryParse(Field("run"), out var run)) return;
        tray.ShowNotice(title, body, () => OpenNotebook(desk, run));
    }

    async Task Restart()
    {
        if (exiting || projectFolder == null) return;
        if (!ownsServer)
        {
            MessageBox.Show(this, Caption("ManualRestart"), Caption("Restart"), MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        if (MessageBox.Show(this, Caption("ConfirmRestart"), Caption("Restart"), MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        try
        {
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe")) {
                WorkingDirectory = projectFolder, UseShellExecute = false, CreateNoWindow = true
            };
            foreach (var arg in new[] { "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
                Path.Combine(projectFolder, "desktop", "Restart-Desks.ps1"), Environment.ProcessId.ToString(), Culture.Name })
                start.ArgumentList.Add(arg);
            using var helper = Process.Start(start);
        }
        catch (Exception error)
        {
            MessageBox.Show(this, error.Message, Caption("RestartError"), MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }
        await CloseOffice();
    }

    async Task Quit()
    {
        if (exiting) return;
        if (ownsServer && MessageBox.Show(this, Caption("ConfirmQuit"), Caption("Quit"), MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        await CloseOffice();
    }

    async Task CloseOffice()
    {
        if (exiting) return;
        exiting = true;
        tray.Dispose();
        miniBar.Hide();
        view.Dispose();
        Text = Caption("Closing");
        illustration.Hide();
        status.Text = Caption("ClosingNotebooks");
        startup.Show();
        RestoreWindow();
        if (server != null)
        {
            // Even before OWNED/SHARED arrives, this is our launcher child.
            // In shared mode the child exits without stopping the independent server.
            server.StandardInput.Close();
            await server.WaitForExitAsync();
        }
        readyToClose = true;
        if (!IsDisposed) Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!readyToClose && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            if (!exiting) Hide();
        }
        else
        {
            exiting = true;
            tray.Dispose();
            server?.StandardInput.Close();
        }
        base.OnFormClosing(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { illustration.Image?.Dispose(); miniBar.Dispose(); tray.Dispose(); sounds.Dispose(); menu.Dispose(); server?.Dispose(); }
        base.Dispose(disposing);
    }
}
