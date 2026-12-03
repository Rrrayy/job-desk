@echo off
REM jobdesk 每日任务（给 Windows 计划任务调）
REM
REM 为什么要有这个包装脚本，而不是让计划任务直接调 node：
REM   计划任务的默认工作目录是 C:\Windows\System32，而 jobdesk 的数据目录默认是「当前目录/data」。
REM   直接调 node 会把数据写到系统目录里，而且失败得无声无息。
REM   这里显式 cd 到脚本所在目录的上一级，并固定 JOBDESK_DATA。

setlocal
cd /d "%~dp0.."

if "%JOBDESK_DATA%"=="" set "JOBDESK_DATA=%~dp0..\data"

echo [%date% %time%] jobdesk daily >> "%JOBDESK_DATA%\daily.log"
node bin\jobdesk.mjs daily >> "%JOBDESK_DATA%\daily.log" 2>&1
echo [%date% %time%] exit=%ERRORLEVEL% >> "%JOBDESK_DATA%\daily.log"

endlocal
exit /b 0