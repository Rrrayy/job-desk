@echo off
rem job-desk launcher (desktop shortcut points here).
rem
rem Why a .cmd instead of node.exe directly:
rem   spawning a browser from a hidden, program-launched process often creates
rem   the process but no visible window (MainWindowHandle = 0).
rem   `start "" <url>` executed by cmd itself goes through the normal shell
rem   association, which does show the window.
rem
rem Sequence: make sure the server is up (browser handled below), open the
rem default browser, exit immediately.

setlocal
cd /d "%~dp0"

set "NODE=%~dp0release\portable\node.exe"
set "APP=%~dp0release\portable\app.cjs"
set "URL=http://127.0.0.1:5178/"

if not exist "%NODE%" goto missing
if not exist "%APP%" goto missing

rem let `open` only start the server
set "JOBDESK_NO_BROWSER=1"
"%NODE%" "%APP%" open
if errorlevel 1 (
  pause
  exit /b 1
)

rem cmd opens the browser (reliable in an interactive session)
start "" "%URL%"
exit /b 0

:missing
echo.
echo   Portable build is incomplete: node.exe or app.cjs missing.
echo   Rebuild:  cd v2 ^&^& npm run build:portable
echo.
timeout /t 6 >nul
exit /b 1
