@echo off
setlocal
cd /d "%~dp0"

where npm >nul 2>nul
if %errorlevel%==0 (
  pushd frontend
  if not exist "node_modules" (
    echo Installing frontend dependencies...
    call npm install
    if errorlevel 1 (
      popd
      echo Frontend dependency installation failed.
      pause
      exit /b 1
    )
  )
  echo Building React + TypeScript + Tailwind frontend...
  call npm run build
  if errorlevel 1 (
    popd
    echo Frontend build failed.
    pause
    exit /b 1
  )
  popd
) else (
  if not exist "frontend\dist\index.html" (
    echo Node.js / npm not found and frontend\dist\index.html is missing.
    pause
    exit /b 1
  )
  echo npm not found; using existing frontend\dist build.
)

echo Starting SonicLab Studio at http://127.0.0.1:7860 ...
start "" http://127.0.0.1:7860
".venv\Scripts\python.exe" app.py
pause
