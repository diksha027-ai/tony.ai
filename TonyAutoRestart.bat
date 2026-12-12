@echo off
cd /d "%~dp0"

:: Activate Python virtual environment if it exists (needed for XTTS voice & PDF reader)
if exist ".venv\Scripts\activate.bat" call ".venv\Scripts\activate.bat"
if exist "venv\Scripts\activate.bat" call "venv\Scripts\activate.bat"

:: Enable local XTTS voice
set TONY_LOCAL_XTTS=true

:loop
echo [%date% %time%] Starting Tony AI... >> tony-error.log
node server.js >> tony-error.log 2>&1
echo [%date% %time%] Tony AI crashed or stopped. Restarting in 3 seconds... >> tony-error.log
timeout /t 3 /nobreak >nul
goto loop
