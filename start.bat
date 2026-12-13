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

rem Smarter but slower model (default is Sonnet, the quick one):
rem set JARVIS_MODEL=opus

rem How hard Claude thinks: low, medium or high (default medium):
rem set JARVIS_EFFORT=high

rem Language Jarvis listens and speaks in: en (English, default) or es (Spanish):
rem set JARVIS_LANG=es

rem Extra logging when something goes wrong:
rem set JARVIS_DEBUG=1

rem Browser to open (chrome, msedge or firefox):
set BROWSER=chrome

rem Everything Jarvis prints is also saved here, so if it stops you can
rem open this file and see why. It is replaced every time Jarvis starts.
set JARVIS_LOG_FILE=jarvis-log.txt
rem ------------------------------------------------------------------

rem start.bat has to live inside the Jarvis folder, next to package.json.
if not exist "package.json" (
  echo.
  echo  start.bat is not inside the Jarvis folder.
  echo  It is running from: %CD%
  echo  Move start.bat into your jarvis folder, the one that has package.json
  echo  and the src folder in it, and double-click it there.
  echo.
  pause
  exit /b 1
)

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

rem Jarvis may already be running in another window (port 8787 busy).
netstat -ano | findstr /r /c:":8787 .*LISTENING" >nul
if not errorlevel 1 (
  echo.
  echo  Jarvis already seems to be running in another window.
  echo  Close that window first, or just use it: http://localhost:5173
  echo.
  pause
  exit /b 1
)

echo.
echo  Starting Jarvis. Chrome will open by itself in a few seconds.
echo  Close this window, or press Ctrl+C, to stop Jarvis.
echo.
call npm start -- --open

set JARVIS_EXIT=%errorlevel%
echo.
echo  Jarvis has stopped (exit code %JARVIS_EXIT%). If that was not you, the
echo  reason is in the lines above, and everything is saved in:
echo    %CD%\jarvis-log.txt
echo  Send that file if you need help.
>>jarvis-log.txt echo.
>>jarvis-log.txt echo start.bat: npm start ended with exit code %JARVIS_EXIT% at %date% %time%
pause
