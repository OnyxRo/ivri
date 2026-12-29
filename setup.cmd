@echo off
rem First run: downloads what Ivri needs, then starts it.
where npm >nul 2>nul
if errorlevel 1 (
  echo Ivri needs Node.js 22 or newer. Get it from https://nodejs.org, then run this again.
  pause
  exit /b 1
)
cd /d "%~dp0app"
call npm install
if errorlevel 1 (
  echo The download didn't finish. Check your internet connection and run this again.
  pause
  exit /b 1
)
rem Newer npm versions skip this download
if not exist node_modules\electron\dist\electron.exe node node_modules\electron\install.js
if errorlevel 1 (
  echo Electron didn't download. Check your internet connection and run this again.
  pause
  exit /b 1
)
call start-ivri.cmd --home
