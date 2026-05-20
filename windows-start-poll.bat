@echo off
setlocal
cd /d "%~dp0"

echo Starting Feishu polling forwarder...
call npm run poll

pause
