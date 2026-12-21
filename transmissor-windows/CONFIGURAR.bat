@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Configurar o LiveCam Transmissor
if not exist ".venv\Scripts\python.exe" (
  echo Rode primeiro o INSTALAR.bat.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" livecam_transmissor.py --configurar
pause
