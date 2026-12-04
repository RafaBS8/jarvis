@echo off
rem ==================================================================
rem  J.A.R.V.I.S. one-click launcher for Windows
rem  Double-click this file to start Jarvis. Close the window to stop it.
rem ==================================================================
title J.A.R.V.I.S.

rem Always run from the folder this file lives in.
cd /d "%~dp0"

rem ---- Your settings (optional) ------------------------------------
rem Remove "rem " at the start of a line to turn that setting on.

rem Faster, cheaper model (default is Opus):
rem set JARVIS_MODEL=sonnet

rem How hard Claude thinks: low, medium or high (default high):
rem set JARVIS_EFFORT=medium

rem Extra logging when something goes wrong:
rem set JARVIS_DEBUG=1

rem Browser to open (chrome, msedge or firefox):
set BROWSER=chrome
rem ------------------------------------------------------------------

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed. Get the LTS version from https://nodejs.org
  echo  then double-click start.bat again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo.
  echo  First run: installing Jarvis. This takes a few minutes, only once.
  echo.
  call npm install
  if errorlevel 1 (
    echo.
    echo  npm install failed. Read the messages above.
    pause
    exit /b 1
  )
)

echo.
echo  Starting Jarvis. Chrome will open by itself in a few seconds.
echo  Close this window, or press Ctrl+C, to stop Jarvis.
echo.
call npm start -- --open

echo.
echo  Jarvis has stopped.
pause
