@echo off
REM jobdesk launcher - the desktop shortcut points here.
REM
REM What it does:
REM   1. if nothing is listening on the port, start `jobdesk serve` in a minimized window
REM   2. open http://127.0.0.1:5178 in the default browser
REM
REM Set JOBDESK_NO_BROWSER=1 to skip step 2 (used by the smoke test).
REM Keep this file ASCII-only: cmd.exe reads .cmd in the OEM code page, so UTF-8
REM comments get mis-decoded and fragments of them end up being executed.

setlocal
chcp 65001 >nul

set "PORT=5178"
if not "%JOBDESK_PORT%"=="" set "PORT=%JOBDESK_PORT%"

cd /d "%~dp0.."
if "%JOBDESK_DATA%"=="" set "JOBDESK_DATA=%~dp0..\data"

set "RUNNING="
for /f "delims=" %%L in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do set "RUNNING=1"

if "%RUNNING%"=="" (
  echo Starting jobdesk on port %PORT% ...
  REM The child writes to a log file instead of inheriting this console.
  REM If it inherited, the parent would keep its stdout pipe open and whoever
  REM launched this script from a runner/test would hang forever waiting for EOF.
  start "jobdesk" /min cmd /c "node bin\jobdesk.mjs serve --port %PORT% >> ""%JOBDESK_DATA%\serve.log"" 2>&1"
  REM Give it a moment to bind the port; without this the browser may hit a closed port.
  REM `ping` instead of `timeout`: timeout refuses to run when stdin is redirected
  REM ("Input redirection is not supported"), which is exactly what happens when this
  REM script is invoked from a task runner or a test.
  ping -n 4 127.0.0.1 >nul
)

if "%JOBDESK_NO_BROWSER%"=="1" (
  echo http://127.0.0.1:%PORT%
  endlocal
  exit /b 0
)

start "" "http://127.0.0.1:%PORT%"
endlocal
exit /b 0