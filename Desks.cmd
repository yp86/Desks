@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "desktop\Restart-Desks.ps1"
if errorlevel 1 pause
