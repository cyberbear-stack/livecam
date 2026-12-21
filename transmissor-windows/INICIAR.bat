@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title LiveCam Transmissor
if not exist ".venv\Scripts\python.exe" (
  echo Rode primeiro o INSTALAR.bat.
  pause
  exit /b 1
)

:loop
".venv\Scripts\python.exe" livecam_transmissor.py
if "%errorlevel%"=="3" exit /b 0
echo.
echo O transmissor parou. Reiniciando em 5 segundos...
echo (para encerrar de vez, feche esta janela)
timeout /t 5 /nobreak >nul
goto loop
