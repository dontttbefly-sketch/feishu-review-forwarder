@echo off
setlocal
cd /d "%~dp0"

for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (
  if not "%%A"=="" set "%%A=%%B"
)

echo Starting Base rules sync and Feishu polling forwarder...
echo.

start "Feishu rules sync" cmd /k "cd /d %~dp0 && call windows-start-sync-rules.bat"
start "Feishu message poll" cmd /k "cd /d %~dp0 && call windows-start-poll.bat"

echo Started two worker windows:
echo - Feishu rules sync
echo - Feishu message poll
echo.
echo Keep both worker windows open. You can close this launcher window.
pause
