@echo off
chcp 65001 >nul
echo [热部署] 前端改动会自动构建并刷新 Electron 窗口（不用重启 app）
echo           改 ui-react\src 里的文件，保存即可
set ELECTRON_RUN_AS_NODE=
"C:\Users\LIU\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" "%~dp0electron\dev-ui.js" "D:\AAAA------workspace\DeepSeek--space\Agent teams\ui-react\node_modules\vite\bin\vite.js"