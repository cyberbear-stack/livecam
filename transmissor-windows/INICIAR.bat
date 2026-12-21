@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if not exist ".venv\Scripts\pythonw.exe" (
  echo Rode primeiro o INSTALAR.bat.
  pause
  exit /b 1
)
rem Abre a janela do transmissor. Se ele fechar por erro, abre de novo sozinho.
start "" ".venv\Scripts\pythonw.exe" livecam_transmissor.py --vigia
