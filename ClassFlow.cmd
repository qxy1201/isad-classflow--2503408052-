@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if not errorlevel 1 goto run

echo [ClassFlow LAN] 未检测到 Node.js（需要 18 或更高版本）。
echo 请安装 Node.js 18+ 后重新双击本脚本；或直接用 index.html 的本地演示模式。
echo.
pause
exit /b 1

:run
echo [ClassFlow LAN] 正在启动局域网课堂服务器...
echo 保持本窗口开启；下课后按 Ctrl+C 停止。
node "%~dp0server\lan-server.js"
echo.
pause
