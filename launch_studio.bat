@echo off
cd /d "%~dp0"
echo Starting Local Voice Cloning Studio at http://127.0.0.1:7860 ...
start "" http://127.0.0.1:7860
".venv\Scripts\python.exe" app.py
pause
