@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [!] 没有检测到 Node.js
  echo   请先到 https://nodejs.org 下载安装 LTS 版本，装完再双击本文件。
  echo.
  pause
  exit /b
)

echo.
echo   正在启动「追号对奖」...
echo   浏览器会自动打开 http://localhost:8080
echo   手机要访问的话，看下面打印的"手机访问"地址（需同一 WiFi）
echo.

start "" cmd /c "ping -n 3 127.0.0.1 >nul & start http://localhost:8080"
node server.js

pause
