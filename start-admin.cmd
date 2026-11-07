@echo off
rem Launch Agent Teams as administrator, after closing every running instance.
rem
rem Why kill first: an elevated instance cannot be terminated by a non-elevated
rem tool, and it keeps Release\at-server.exe and the dsh worker processes locked,
rem so later deployments fail with "file in use". One UAC prompt covers both the
rem cleanup and the restart.
rem
rem Packaged builds do not need this script: electron-builder's
rem requestedExecutionLevel=requireAdministrator already forces UAC on double-click.
rem
rem Dry run (no UAC, no process changes):  set AT_DRYRUN=1 && start-admin.cmd
setlocal
set "HERE=%~dp0"
set "EXE=%HERE%electron\node_modules\electron\dist\electron.exe"
set "APPDIR=%HERE%electron"

if not exist "%EXE%" (
  echo Electron not found: %EXE%
  echo Run "npm install" inside the electron folder first.
  pause
  exit /b 1
)

if "%AT_DRYRUN%"=="1" (
  echo [dry-run] would close: electron.exe, at-server.exe, dsh workers under deepseek-harness
  echo [dry-run] would launch as admin: "%EXE%" "%APPDIR%" --no-sandbox
  exit /b 0
)

echo Closing running instances, then starting Agent Teams as administrator...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='SilentlyContinue'; Get-Process electron,at-server | Stop-Process -Force; Get-CimInstance Win32_Process -Filter \"Name='node.exe' OR Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*deepseek-harness*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Start-Sleep -Milliseconds 900; Start-Process -FilePath '%EXE%' -ArgumentList '\"%APPDIR%\"','--no-sandbox' -WorkingDirectory '%APPDIR%' -Verb RunAs"
if errorlevel 1 (
  echo Launch failed: UAC was probably declined, or cleanup needed admin rights.
  pause
  exit /b 1
)
exit /b 0
