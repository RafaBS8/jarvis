@echo off
rem ==================================================================
rem  J.A.R.V.I.S. one-click launcher for Windows
rem  Double-click this file to start Jarvis. Close the window to stop it.
rem ==================================================================
rem A temporary title, so closing older Jarvis windows below does not close this one.
title Jarvis launcher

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

rem Jarvis speaks with Microsoft's free neural voice (Ryan, British), which
rem sounds like a person. Pick another one by name, for example
rem en-GB-ThomasNeural (the other British male voice):
rem set JARVIS_VOICE=en-GB-RyanNeural

rem Back to the old built-in browser voice:
rem set JARVIS_TTS=browser

rem How fast Jarvis talks. 1.15 (the default) is a natural pace, 1.0 is
rem calmer, 1.3 is brisk. Remove "rem " and change the number to adjust:
rem set JARVIS_VOICE_SPEED=1.15

rem Quick mode: short chit-chat ("how are you", "tell me a joke") is answered
rem with low effort so it comes back faster. Everything else keeps the effort
rem above. Remove "rem " to turn quick mode off:
rem set JARVIS_QUICK=0

rem Fewer tools means Claude reads less on every question, so it answers sooner.
rem "interface" is the voice control for recolouring and reshaping the orb
rem (a long block of tool instructions read on every question). Add camera or
rem browser to the list to drop those too, for example: interface,camera
set JARVIS_DISABLE=interface

rem Only hand Jarvis these MCP servers from your Claude Code setup (comma
rem separated names, as listed by "claude mcp list"). Unset means all of them.
rem Every server you leave out starts faster and answers sooner.
rem set JARVIS_MCP_SERVERS=playwright

rem Your city, for the weather in the daily briefing (the first time Jarvis
rem starts each day he gives you the date, the weather and today's reminders):
rem set JARVIS_CITY=Madrid

rem Turn the daily briefing off:
rem set JARVIS_BRIEFING=0

rem Instant commands ("turn it up", "pause", "open Spotify", "what time is it")
rem are done straight away without asking Claude. Turn them off with:
rem set JARVIS_INSTANT=0

rem If part of Jarvis crashes it restarts by itself. Turn that off with:
rem set JARVIS_RESTART=0

rem Before Jarvis does something that changes things (clicking or typing in
rem a page, sending, posting) he asks you on screen and waits for your yes.
rem Turn that off (he then just refuses those actions) with:
rem set JARVIS_ASK_FIRST=0

rem Small talk goes to Claude Haiku, the fastest model; real work stays on
rem the model above. Use one model for everything with:
rem set JARVIS_QUICK_MODEL=0

rem If Jarvis hears himself on laptop speakers and answers his own voice,
rem turn this on. He then ignores the mic while he talks (Space or Esc still
rem stop him):
rem set JARVIS_ECHO_GUARD=1

rem Jarvis downloads the latest version each time he starts. Turn off with:
rem set JARVIS_AUTO_UPDATE=0

rem Gmail, Calendar and Drive: link them in claude.ai first, then:
rem set JARVIS_ACCOUNT_CONNECTORS=1

rem Telegram (talk to Jarvis from your phone): your bot's token from
rem @BotFather, and your chat id (the bot tells you when you message it):
rem set JARVIS_TELEGRAM_TOKEN=
rem set JARVIS_TELEGRAM_CHAT=

rem A phone beside the PC (Jarvis by voice, and how the PC is doing). Lets
rem phones on your Wi-Fi pair with Jarvis, so only on a network you trust:
rem set JARVIS_PHONE=1

rem Most settings can also be changed inside Jarvis: press O.

rem How many steps Jarvis may take on one question (default 60):
rem set JARVIS_MAX_TURNS=60

rem Developer mode: live-reloads the page when you edit the code, but loads
rem slower. Leave it off for everyday use.
rem set JARVIS_DEV=1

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

rem Jarvis may already be running: stop it so this start is a clean restart.
rem 1) Close older Jarvis windows (their title starts with J.A.R.V.I.S.).
taskkill /FI "WINDOWTITLE eq J.A.R.V.I.S.*" /T /F >nul 2>nul
rem 2) Stop anything still holding the bridge (8787) or the page (5173) port.
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":8787 .*LISTENING" /c:":5173 .*LISTENING"') do (
  echo  Stopping the Jarvis that was already running, process %%p...
  taskkill /PID %%p /T /F >nul 2>nul
)
rem Give Windows a moment to free the ports.
timeout /t 2 /nobreak >nul

title J.A.R.V.I.S.

rem Open the browser by itself as soon as the page answers (up to 2 minutes),
rem in a new window. Falls back to the default browser if %BROWSER% is missing.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for ($i = 0; $i -lt 120; $i++) { try { (New-Object Net.Sockets.TcpClient('localhost', 5173)).Close(); break } catch { Start-Sleep -Seconds 1 } }; try { Start-Process $env:BROWSER '--new-window http://localhost:5173' -ErrorAction Stop } catch { Start-Process 'http://localhost:5173' }"

echo.
echo  Starting Jarvis. %BROWSER% will open by itself in a few seconds.
echo  Close this window, or press Ctrl+C, to stop Jarvis.
echo.
call npm start

set JARVIS_EXIT=%errorlevel%
echo.
echo  Jarvis has stopped (exit code %JARVIS_EXIT%). If that was not you, the
echo  reason is in the lines above, and everything is saved in:
echo    %CD%\jarvis-log.txt
echo  Send that file if you need help.
>>jarvis-log.txt echo.
>>jarvis-log.txt echo start.bat: npm start ended with exit code %JARVIS_EXIT% at %date% %time%
pause
