# Run after Release builds of desktop and test/backend, with Desks closed.
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path "$PSScriptRoot/../desktop/bin/Release/net10.0-windows/Desks.exe").Path
if ((Get-Process Desks -ErrorAction SilentlyContinue) -or
    ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 43817)) {
    throw '기존 앱을 종료한 뒤 독립된 Windows 창 검증을 실행하세요.'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class DeskSmokeWindow {
    delegate bool WindowCallback(IntPtr hwnd, IntPtr data);
    [StructLayout(LayoutKind.Sequential)] struct IconId { public uint size; public IntPtr window; public uint id; public Guid guid; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [DllImport("user32")] static extern bool EnumThreadWindows(uint thread, WindowCallback callback, IntPtr data);
    [DllImport("shell32")] static extern int Shell_NotifyIconGetRect(ref IconId icon, out Rect rect);
    public static IntPtr FindTrayIcon(uint thread) {
        IntPtr owner = IntPtr.Zero;
        EnumThreadWindows(thread, (hwnd, data) => {
            var icon = new IconId { size=(uint)Marshal.SizeOf(typeof(IconId)), window=hwnd, id=1 };
            Rect rect;
            if (Shell_NotifyIconGetRect(ref icon, out rect) < 0) return true;
            owner=hwnd;
            return false;
        }, IntPtr.Zero);
        return owner;
    }
    [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
    [DllImport("user32")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string name);
}
'@
function Wait-For($description, [scriptblock]$condition, [int]$interval = 150) {
    $deadline = [DateTime]::UtcNow.AddSeconds(40)
    do {
        if (& $condition) { return }
        Start-Sleep -Milliseconds $interval
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "$description 시간 초과"
}

function Invoke-TrayCommand($app, $icon, $command = 'Quit Desks') {
    # The shell sends WM_CONTEXTMENU to DeskTray, which opens the real WinForms menu.
    [void][DeskSmokeWindow]::PostMessage($icon, 0x800, -1, 0x7b)
    $pidFilter = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $app.Id)
    $itemName = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $command)
    Wait-For "트레이 메뉴 · $command" {
        foreach ($top in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $pidFilter)) {
            if ($top.FindFirst('Descendants', $itemName)) {
                $menuHandle = [IntPtr]$top.Current.NativeWindowHandle
                $keys = if ($command -eq 'Restart app') { @(0x23, 0x26, 0x0d) } else { @(0x23, 0x0d) }
                foreach ($key in $keys) {
                    [void][DeskSmokeWindow]::PostMessage($menuHandle, 0x100, $key, 0)
                    [void][DeskSmokeWindow]::PostMessage($menuHandle, 0x101, $key, 0)
                }
                return $true
            }
        }
    }
    Wait-For "$command 확인" {
        $dialog = [DeskSmokeWindow]::FindWindow('#32770', $command)
        [uint32]$dialogPid = 0
        if (!$dialog -or [DeskSmokeWindow]::GetWindowThreadProcessId($dialog,[ref]$dialogPid) -eq 0 -or $dialogPid -ne $app.Id) { return $false }
        [DeskSmokeWindow]::PostMessage($dialog, 0x111, 6, 0) # WM_COMMAND, IDYES
    }
}

$tmp = [IO.Directory]::CreateTempSubdirectory('desks-window-').FullName
$process = $null
try {
    # The window test needs neither a signed-in provider nor a CLI update.
    $dotnet = (Get-Command dotnet.exe -CommandType Application | Select-Object -First 1).Source
    $probe = (Resolve-Path "$PSScriptRoot/backend/bin/Release/net10.0/Desks.Probe.dll").Path
    $start = [Diagnostics.ProcessStartInfo]::new($exe)
    $start.UseShellExecute = $false
    $start.Environment['PATH'] = (Split-Path -Parent $dotnet) + ';' + [Environment]::SystemDirectory
    $start.Environment['DESKS_NO_PROVIDERS'] = '1'
    if (!$env:NUGET_PACKAGES) { $start.Environment['NUGET_PACKAGES'] = Join-Path $env:USERPROFILE '.nuget\packages' }
    foreach ($name in 'USERPROFILE','HOME','APPDATA','LOCALAPPDATA','CODEX_HOME','CLAUDE_CONFIG_DIR') {
        $start.Environment[$name] = $tmp
    }
    $start.Environment['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $tmp 'WebView2'
    $process = [Diagnostics.Process]::Start($start)
    $firstTitle = if ([Globalization.CultureInfo]::CurrentUICulture.TwoLetterISOLanguageName -eq 'ko') { '사무실 · Desks' } else { 'Office · Desks' }
    Wait-For 'Windows 표시 언어로 사무실 표시' { $process.Refresh(); $process.MainWindowTitle -eq $firstTitle }
    foreach ($language in @('ko', 'en')) {
        $null = Invoke-RestMethod 'http://127.0.0.1:43817/api/language' -Method Post -ContentType 'application/json' -Body (@{language=$language} | ConvertTo-Json)
        $expectedTitle = if ($language -eq 'ko') { '사무실 · Desks' } else { 'Office · Desks' }
        Wait-For "사무실 언어 변경 $language" { $process.Refresh(); $process.MainWindowTitle -eq $expectedTitle }
    }
    $window = $process.MainWindowHandle
    $processId = [uint32]0
    $thread = [DeskSmokeWindow]::GetWindowThreadProcessId($window, [ref]$processId)
    if ($processId -ne $process.Id -or !(Test-Path "$tmp/Desks/desks.sqlite")) { throw '독립 실행 확인 실패' }
    $iconOwner = [DeskSmokeWindow]::FindTrayIcon($thread)
    if ($iconOwner -eq [IntPtr]::Zero) { throw 'Windows 알림 영역에 등록된 아이콘을 찾지 못했어요.' }
    Add-Type -AssemblyName UIAutomationClient
    $trayMessage = 0x800 # DeskTray.Callback
    foreach ($command in @(0xF020, 0xF060)) { # SC_MINIMIZE, SC_CLOSE
        [void][DeskSmokeWindow]::PostMessage($window, 0x112, $command, 0)
        Wait-For '트레이 최소화' { ![DeskSmokeWindow]::IsWindowVisible($window) }
        if ((Invoke-RestMethod 'http://127.0.0.1:43817/api/health').app -ne 'Desks') { throw '서버 연결 실패' }
        if ($command -eq 0xF020) {
            # Finish two notebooks before one state refresh, so both notices arrive together.
            $taskIds = @(& $dotnet $probe --seed-notices $tmp)
            if ($LASTEXITCODE -or $taskIds.Count -ne 2) { throw '알림 테스트 데이터 준비 실패' }
            $taskId = $taskIds[0]
            $null = Invoke-RestMethod 'http://127.0.0.1:43817/api/updateDesk' -Method Post -ContentType 'application/json' -Body (@{deskId=$taskId;name='First notice'} | ConvertTo-Json)
            # Windows can dismiss the first balloon before a normal polling interval.
            Wait-For '첫 알림 클릭으로 창 복원' -interval 1 -condition {
                if ([DeskSmokeWindow]::IsWindowVisible($window)) { return $true }
                [void][DeskSmokeWindow]::PostMessage($iconOwner,$trayMessage,1,0x405) # NIN_BALLOONUSERCLICK
                return $false
            }
            Wait-For '첫 알림에 연결된 공책' {
                $process.Refresh()
                $process.MainWindowTitle -eq 'First notice · Desks'
            }
            [void][DeskSmokeWindow]::PostMessage($iconOwner,$trayMessage,1,0x405)
            Wait-For '두 번째 알림에 연결된 공책' {
                $process.Refresh()
                $process.MainWindowTitle -eq 'Second notice · Desks'
            }
            [void][DeskSmokeWindow]::PostMessage($window,0x112,0xF020,0)
            Wait-For '알림 확인 후 다시 최소화' { ![DeskSmokeWindow]::IsWindowVisible($window) }
            [void][DeskSmokeWindow]::PostMessage($iconOwner,$trayMessage,1,0x203) # WM_LBUTTONDBLCLK
        } else {
            $second = [Diagnostics.Process]::Start($start)
            if (!$second.WaitForExit(5000)) { throw '두 번째 앱이 기존 창을 복원하지 못했어요.' }
        }
        Wait-For '같은 창 복원' { [DeskSmokeWindow]::IsWindowVisible($window) }
    }
    # Keep a read-only HTTP client mid-request beyond the old five-second wait.
    $slow = [Net.Sockets.TcpClient]::new('127.0.0.1', 43817)
    try {
        $data = [Text.Encoding]::ASCII.GetBytes("POST /api/smoke-test HTTP/1.1`r`nHost: 127.0.0.1:43817`r`nContent-Type: application/json`r`nContent-Length: 2`r`nConnection: close`r`n`r`n{")
        $slow.GetStream().Write($data)
        Invoke-TrayCommand $process $iconOwner
        Wait-For '종료 진행 표시' { $process.Refresh(); $process.MainWindowTitle -eq 'Closing · Desks' }
        if ($process.WaitForExit(5500)) { throw '서버 정리 전에 창이 종료됐어요.' }
    } finally { $slow.Dispose() }
    if (!$process.WaitForExit(15000)) { throw '트레이 종료 실패' }
    $process.Dispose()
    $process = [Diagnostics.Process]::Start($start)
    Wait-For '같은 공책 즉시 재실행' { $process.Refresh(); $process.MainWindowTitle -eq 'Office · Desks' }
    $saved = Invoke-RestMethod 'http://127.0.0.1:43817/api/state'
    if ($taskId -notin $saved.tasks.id) { throw '재실행한 공책에서 기존 일감을 찾지 못했어요.' }
    $thread = [DeskSmokeWindow]::GetWindowThreadProcessId($process.MainWindowHandle, [ref]$processId)
    Invoke-TrayCommand $process ([DeskSmokeWindow]::FindTrayIcon($thread)) 'Restart app'
    if (!$process.WaitForExit(15000)) { throw '재시작 전 창이 종료되지 않았어요.' }
    $oldId = $process.Id
    Wait-For '재시작한 사무실' {
        Get-Process Desks -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $oldId -and $_.Path -eq $exe -and $_.MainWindowTitle -eq 'Office · Desks' }
    }
    $process.Dispose()
    $process = Get-Process Desks | Where-Object { $_.Id -ne $oldId -and $_.Path -eq $exe }
    if ($taskId -notin (Invoke-RestMethod 'http://127.0.0.1:43817/api/state').tasks.id) { throw '앱 재시작 후 기존 공책을 찾지 못했어요.' }
    $thread = [DeskSmokeWindow]::GetWindowThreadProcessId($process.MainWindowHandle, [ref]$processId)
    Invoke-TrayCommand $process ([DeskSmokeWindow]::FindTrayIcon($thread))
    if (!$process.WaitForExit(15000)) { throw '재실행한 창의 트레이 종료 실패' }
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 43817) {
        throw '창 종료 후 서버가 남아 있어요.'
    }
    '사무실, 트레이 알림과 복원, 지연된 종료와 같은 공책 즉시 재실행, 재종료 통과'
} finally {
    if ($null -ne $process) {
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
    $target = (Resolve-Path -LiteralPath $tmp).Path
    if ([IO.Path]::GetDirectoryName($target) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and
        [IO.Path]::GetFileName($target).StartsWith('desks-window-')) {
        Wait-For '임시 프로필 정리' {
            try { Remove-Item -LiteralPath $target -Force -Recurse -ErrorAction Stop; return $true }
            catch { return !(Test-Path -LiteralPath $target) }
        }
    }
}
