@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if /i "%~1"=="admin" goto admin

title Desinstalar o LiveCam Transmissor
echo.
echo  Isto remove o inicio automatico, os atalhos e as protecoes do Windows Update.
echo  Feche a janela do LiveCam Transmissor antes de continuar.
echo.
pause

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "foreach ($dir in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('Desktop'))) {" ^
  "  Remove-Item -LiteralPath (Join-Path $dir 'LiveCam Transmissor.lnk') -ErrorAction SilentlyContinue }"

echo  O Windows vai pedir permissao de administrador. Clique em SIM.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -ArgumentList 'admin' -Verb RunAs -Wait"

if exist ".venv" rmdir /s /q ".venv"
if exist "config.json" del /q "config.json"

echo.
echo  Pronto. Agora voce pode apagar esta pasta.
echo  (A suspensao do computador continua desativada; mude em
echo   Configuracoes ^> Sistema ^> Energia se quiser.)
pause
exit /b 0

:admin
set "AU=HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU"
reg delete "%AU%" /v NoAutoRebootWithLoggedOnUsers /f >nul 2>&1
reg delete "%AU%" /v NoAutoUpdate /f >nul 2>&1
reg delete "%AU%" /v AUOptions /f >nul 2>&1
echo  Windows Update voltou ao normal.
timeout /t 2 /nobreak >nul
exit /b 0
