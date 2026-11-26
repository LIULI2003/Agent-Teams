@echo off
chcp 65001 >nul
setlocal
rem 前端热部署：改 ui-react\src → 自动构建 → 同步 electron/ui → Electron 自动刷新（不用重启 app）
rem 监听逻辑在 electron\dev-ui.js；这里只负责选 node 和 vite。
set "ELECTRON_RUN_AS_NODE="
set "ROOT=%~dp0.."
set "NODE=%ROOT%\vendor\node\node.exe"
if not exist "%NODE%" set "NODE=node"
set "VITE=%ROOT%\ui-react\node_modules\vite\bin\vite.js"

if not exist "%VITE%" (
  echo [热部署] 缺少 ui-react\node_modules，请先在 ui-react 目录跑 npm install
  pause
  exit /b 1
)

echo [热部署] 前端改动会自动构建并刷新 Electron 窗口（不用重启 app）
echo           改 ui-react\src 里的文件，保存即可
"%NODE%" "%ROOT%\electron\dev-ui.js" "%VITE%"
if errorlevel 1 pause
