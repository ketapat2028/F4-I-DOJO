@echo off
title I-DOJO dev server (close this window to stop)
rem Dev only: backend uses PGlite (DB_DRIVER=pglite) when backend\.env is created here
cd /d "%~dp0backend"
if not exist node_modules (
  echo Installing backend packages for the first time...
  call npm install
)
if not exist .env (
  echo Creating backend\.env for dev ^(PGlite, no MariaDB needed^)...
  > .env (
    echo DB_DRIVER=pglite
    echo PORT=5000
  )
)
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
