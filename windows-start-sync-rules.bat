@echo off
setlocal
cd /d "%~dp0"

echo Starting Base rules sync...
call npm run sync-rules

pause
