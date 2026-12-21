@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if /i "%~1"=="admin" goto admin

title Instalador do LiveCam Transmissor
echo.
echo  ==============================================
echo    Instalador do LiveCam Transmissor
echo  ==============================================
echo.

rem ---------------------------------------------------------------
echo  [1/5] Procurando o Python...
call :acharpython
if defined PY goto python_ok
echo        Python nao encontrado. Instalando (pode levar alguns minutos)...
winget install -e --id Python.Python.3.13 --scope user --silent --accept-source-agreements --accept-package-agreements
call :acharpython
if defined PY goto python_ok
echo.
echo  Nao foi possivel instalar o Python automaticamente.
echo  Instale o Python 3.13 pelo site https://www.python.org/downloads/
echo  e depois rode este instalador de novo.
echo.
pause
exit /b 1

:python_ok
echo        Usando: %PY%

rem ---------------------------------------------------------------
echo.
echo  [2/5] Instalando os componentes (pode levar alguns minutos)...
if not exist ".venv\Scripts\python.exe" "%PY%" -m venv .venv
if not exist ".venv\Scripts\python.exe" goto erro_componentes
".venv\Scripts\python.exe" -m pip install --upgrade pip --quiet --disable-pip-version-check
".venv\Scripts\python.exe" -m pip install -r requirements.txt --quiet --disable-pip-version-check
if errorlevel 1 goto erro_componentes
echo        Componentes instalados.

rem ---------------------------------------------------------------
echo.
echo  [3/5] Configuracao
".venv\Scripts\python.exe" livecam_transmissor.py --configurar
if not exist "config.json" (
  echo  A configuracao nao foi concluida. Rode o instalador de novo.
  pause
  exit /b 1
)

rem ---------------------------------------------------------------
echo.
echo  [4/5] Protecoes do Windows
echo        O Windows vai pedir permissao de administrador. Clique em SIM.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -ArgumentList 'admin' -Verb RunAs -Wait"
if errorlevel 1 echo        Aviso: as protecoes nao foram aplicadas (permissao negada).

rem ---------------------------------------------------------------
echo.
echo  [5/5] Criando atalhos e configurando para iniciar junto com o Windows...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$w = New-Object -ComObject WScript.Shell;" ^
  "foreach ($dir in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('Desktop'))) {" ^
  "  $s = $w.CreateShortcut((Join-Path $dir 'LiveCam Transmissor.lnk'));" ^
  "  $s.TargetPath = '%~dp0INICIAR.bat'; $s.WorkingDirectory = '%~dp0'; $s.WindowStyle = 7; $s.Save() }"

echo.
echo  ==============================================
echo    Pronto! O LiveCam Transmissor vai abrir agora.
echo    Ele tambem abre sozinho sempre que o Windows iniciar.
echo  ==============================================
echo.
start "" "%~dp0INICIAR.bat"
pause
exit /b 0

:erro_componentes
echo.
echo  Erro ao instalar os componentes. Verifique a internet e rode de novo.
pause
exit /b 1

rem ===============================================================
rem  Procura um Python 3.12 ou mais novo
rem ===============================================================
:acharpython
set "PY="
for %%V in (313 312 314) do if not defined PY if exist "%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe" set "PY=%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe"
for %%V in (313 312 314) do if not defined PY if exist "%ProgramFiles%\Python%%V\python.exe" set "PY=%ProgramFiles%\Python%%V\python.exe"
if not defined PY for /f "usebackq delims=" %%i in (`py -3 -c "import sys; sys.version_info >= (3, 12) and print(sys.executable)" 2^>nul`) do set "PY=%%i"
exit /b 0

rem ===============================================================
rem  Parte executada como administrador
rem ===============================================================
:admin
title Protecoes do Windows para o LiveCam
echo.
echo  Aplicando protecoes do Windows para o LiveCam...
echo.

echo  - Impedindo o Windows Update de reiniciar o computador sozinho
set "AU=HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU"
reg add "%AU%" /v NoAutoRebootWithLoggedOnUsers /t REG_DWORD /d 1 /f >nul
reg add "%AU%" /v NoAutoUpdate /t REG_DWORD /d 0 /f >nul
reg add "%AU%" /v AUOptions /t REG_DWORD /d 3 /f >nul
reg add "HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings" /v ActiveHoursStart /t REG_DWORD /d 6 /f >nul
reg add "HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings" /v ActiveHoursEnd /t REG_DWORD /d 0 /f >nul

echo  - Desativando suspensao e hibernacao (ligado na tomada)
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

echo  - Fechar a tampa do notebook nao desliga nada (ligado na tomada)
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
powercfg /setactive SCHEME_CURRENT

echo  - Mantendo a placa de rede sempre ligada
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetAdapter -Physical | ForEach-Object { try { Disable-NetAdapterPowerManagement -Name $_.Name -NoRestart -ErrorAction Stop } catch {} }" >nul 2>&1

echo.
echo  Protecoes aplicadas.
timeout /t 3 /nobreak >nul
exit /b 0
