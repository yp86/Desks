param([int]$WindowProcessId = 0, [string]$Language = [Globalization.CultureInfo]::CurrentUICulture.Name)

$ErrorActionPreference = 'Stop'
try {
    if ($WindowProcessId) {
        $window = Get-Process -Id $WindowProcessId -ErrorAction SilentlyContinue
        if ($window) { $window.WaitForExit() }
    }
    $root = Split-Path -Parent $PSScriptRoot
    Set-Location -LiteralPath $root
    $exe = Join-Path $PSScriptRoot 'bin\Release\net10.0-windows\Desks.exe'
    # A second launch signals the current window. Never rebuild its locked binaries.
    $running = Get-Process -Name Desks -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
    if (!$running) {
        $dotnet = (Get-Command dotnet.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
        $output = & {
            $ErrorActionPreference = 'Continue'
            & $dotnet build desktop/Desks.csproj -c Release --nologo -v:q 2>&1
        }
        if ($LASTEXITCODE -ne 0) { throw ($output -join [Environment]::NewLine) }
    }
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.UseShellExecute = $false
    $info.WorkingDirectory = $root
    $app = [Diagnostics.Process]::Start($info)
    $app.Dispose()
} catch {
    if (!$WindowProcessId) { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
    Add-Type -AssemblyName System.Windows.Forms
    $title = if ($Language -match '^ko(?:-|$)') { 'Desks 재시작 실패' } else { 'Could not restart Desks' }
    [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, $title)
    exit 1
}
