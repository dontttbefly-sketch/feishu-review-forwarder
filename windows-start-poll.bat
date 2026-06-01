@echo off
setlocal
cd /d "%~dp0"

echo Working directory:
echo %cd%
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js was not found in PATH.
  goto fail
)

where npm >nul 2>nul
if errorlevel 1 (
  echo ERROR: npm was not found in PATH.
  goto fail
)

if not exist ".env" (
  echo ERROR: .env was not found in this project folder.
  goto fail
)

if not exist "node_modules" (
  echo ERROR: node_modules was not found. Run npm install first.
  goto fail
)

echo Expected send records file:
echo %cd%\.state\send-records.jsonl
echo.

echo Starting Feishu polling forwarder...
call npm run poll

goto end

:fail
echo.
echo Startup checks failed. Fix the error above, then run this file again.
pause
exit /b 1

:end
pause
