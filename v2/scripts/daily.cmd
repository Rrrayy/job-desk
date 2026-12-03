@echo off
REM jobdesk daily task (called by Windows Task Scheduler)
REM
REM Why this wrapper exists instead of pointing the task at node directly:
REM   Task Scheduler starts with cwd = C:\Windows\System32, while jobdesk defaults
REM   its data dir to "<cwd>/data". Calling node directly would write data into
REM   the system directory, and it would fail silently.
REM
REM Keep this file ASCII-only. cmd.exe reads .cmd in the OEM code page, so UTF-8
REM comments get mis-decoded and fragments of them end up being executed.

setlocal
chcp 65001 >nul
cd /d "%~dp0.."

if "%JOBDESK_DATA%"=="" set "JOBDESK_DATA=%~dp0..\data"

REM NO_COLOR: a redirected log should not contain ANSI escape codes.
set "NO_COLOR=1"

echo [%date% %time%] jobdesk daily >> "%JOBDESK_DATA%\daily.log"
node bin\jobdesk.mjs daily >> "%JOBDESK_DATA%\daily.log" 2>&1
echo [%date% %time%] exit=%ERRORLEVEL% >> "%JOBDESK_DATA%\daily.log"

endlocal
exit /b 0