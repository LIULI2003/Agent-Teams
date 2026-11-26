@echo off
chcp 65001 >nul
setlocal
set "ELECTRON_RUN_AS_NODE="
set "ROOT=%~dp0"
set "EXE=%ROOT%electron\node_modules\electron\dist\electron.exe"
set "APPDIR=%ROOT%electron"

if not exist "%EXE%" (
  echo [Agent Teams] 找不到 Electron：%EXE%
  echo                请先在 electron 目录执行 npm install
  pause
  exit /b 1
)

echo [Agent Teams] 正在启动（Electron / Chromium 窗口）...
start "AgentTeams" /wait "%EXE%" "%APPDIR%" --no-sandbox --enable-gpu-rasterization --ignore-gpu-blocklist
if not errorlevel 1 goto :done

echo [1/2] 带 GPU 启动失败，改用软件渲染重试...
start "AgentTeams" /wait "%EXE%" "%APPDIR%" --no-sandbox --disable-gpu --disable-dev-shm-usage
if not errorlevel 1 goto :done

echo [2/2] Electron 启动失败。
echo        - 确认 electron\node_modules 已安装
echo        - 或跑 scripts\start-admin.cmd 以管理员身份启动
echo        - 前端/后端日志：Release\electron-boot.err.log
pause
exit /b 1

:done
exit /b 0
