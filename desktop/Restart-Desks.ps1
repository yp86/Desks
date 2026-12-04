param([Parameter(Mandatory)][int]$WindowProcessId, [string]$Language = [Globalization.CultureInfo]::CurrentUICulture.Name)

$ErrorActionPreference = 'Stop'
try {
    # The old window holds the single-instance event and the Release binaries.
    $window = Get-Process -Id $WindowProcessId -ErrorAction SilentlyContinue
    if ($window) { $window.WaitForExit() }
    Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
    $node = (Get-Command node -CommandType Application -ErrorAction Stop).Source
    $output = & {
        # Windows PowerShell treats redirected native stderr (including Node warnings) as errors.
        $ErrorActionPreference = 'Continue'
        & $node server.mjs --desktop 2>&1
    }
    if ($LASTEXITCODE -ne 0) { throw ($output -join [Environment]::NewLine) }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    $title = if ($Language -match '^ko(?:-|$)') { 'Desks 재시작 실패' } else { 'Could not restart Desks' }
    [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, $title)
    exit 1
}
