@echo off
title MASFATRADE server
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is needed to run the server. Install it from https://nodejs.org then run this again.
  pause
  exit /b 1
)
start "" "http://localhost:3000"
node server.js
pause
