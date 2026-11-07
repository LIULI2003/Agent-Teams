@echo off
set ELECTRON_RUN_AS_NODE=
cd /d "%~dp0electron"
echo [Agent Teams] 正在启动（Electron / Chromium 窗口）...
start "AgentTeams" /wait "%~dp0electron\node_modules\electron\dist\electron.exe" "%~dp0electron" --no-sandbox --enable-gpu-rasterization --ignore-gpu-blocklist
if not errorlevel 1 goto :eof
echo [1/3] 带 GPU 启动失败，改用软件渲染重试...
start "AgentTeams" /wait "%~dp0electron\node_modules\electron\dist\electron.exe" "%~dp0electron" --no-sandbox --disable-gpu --disable-dev-shm-usage
if not errorlevel 1 goto :eof
echo [2/3] Electron 不可用，改用浏览器模式（后端无窗口 + Edge）...
start "" /min "%~dp0Release\AgentTeams.exe" --serve
timeout /t 5 >nul
start "" msedge "http://127.0.0.1:47821/"
:echo done