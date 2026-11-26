@echo off
chcp 65001 >nul
echo 正在结束 Agent Teams 进程（Electron 窗口 + 旧版 AgentTeams，需要管理员权限）...
taskkill /IM AgentTeams.exe /F >nul 2>&1
taskkill /IM electron.exe /F >nul 2>&1
echo.
echo 完成。按任意键关闭。
pause >nul
