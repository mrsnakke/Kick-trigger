@echo off
set PYTHONUNBUFFERED=1
if exist venv\Scripts\activate.bat call venv\Scripts\activate.bat
uvicorn server:app --host 127.0.0.1 --port 8000
pause
