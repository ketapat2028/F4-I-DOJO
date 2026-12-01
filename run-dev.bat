@echo off
title I-DOJO dev server (close this window to stop)
cd /d "%~dp0backend"
if not exist node_modules (
  echo Installing backend packages for the first time...
  call npm install
)
if exist .env goto start_backend

rem No backend\.env yet: ask which DB this machine uses (never overwrite an existing .env)
echo.
echo backend\.env not found. Which database does this machine use?
echo   [P] PGlite  - built-in test DB, no MariaDB needed
echo   [M] MariaDB - real DB, you will enter DB_HOST / DB_USER / DB_PASS / DB_NAME
choice /c PM /n /m "Press P or M: "
if errorlevel 2 goto env_mariadb

echo Creating backend\.env for PGlite...
> .env echo DB_DRIVER=pglite
>> .env echo PORT=5000
goto start_backend

:env_mariadb
copy /y .env.example .env > nul
echo Created backend\.env from .env.example
echo Fill in DB_HOST / DB_USER / DB_PASS / DB_NAME in Notepad, save, then close Notepad to continue.
start /wait notepad .env

:start_backend
findstr /b /c:"DB_DRIVER=pglite" .env > nul && (echo Backend DB: PGlite) || (echo Backend DB: MariaDB)
echo Starting backend at http://localhost:5000 in a new window...
start "I-DOJO backend (close to stop)" cmd /k "npm start"

cd /d "%~dp0frontend"
if not exist node_modules (
  echo Installing frontend packages for the first time...
  call npm install
)
echo.
echo Starting I-DOJO at http://localhost:5173/I-DOJO/
echo Keep this window open. Edits to the code refresh the browser automatically.
echo.
call npm run dev
echo.
echo The server stopped. If port 5173 is busy, close the other I-DOJO window and run this file again.
pause
