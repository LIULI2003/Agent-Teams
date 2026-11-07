@echo off
chcp 65001 >nul
echo 正在结束所有 AgentTeams 进程（需要管理员权限）...
taskkill /IM AgentTeams.exe /F
echo.
echo 完成。按任意键关闭。
pause >nul
