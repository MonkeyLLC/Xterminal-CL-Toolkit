@echo off
setlocal
set "LIMIT_ARG="
if not "%~1"=="" set "LIMIT_ARG=-Limit %~1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\prepare.ps1" %LIMIT_ARG%
if errorlevel 1 pause
endlocal
