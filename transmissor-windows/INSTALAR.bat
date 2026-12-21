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
echo  Se o LiveCam Transmissor estiver aberto, feche a janela dele agora.
echo.

rem ---------------------------------------------------------------
echo  [1/4] Procurando o Python...
call :acharpython
if defined PY goto python_ok
echo        Python nao encontrado. Instalando (pode levar alguns minutos)...
winget install -e --id Python.Python.3.13 --scope user --silent --accept-source-agreements --accept-package-agreements
call :acharpython
if defined PY goto python_ok
echo.
echo  Nao foi possivel instalar o Python automaticamente.
echo  Instale o Python 3.13 pelo site https://www.python.org/downloads/
echo  (marque a opcao "tcl/tk and IDLE", que ja vem marcada)
echo  e depois rode este instalador de novo.
echo.
pause
exit /b 1

:python_ok
echo        Usando: %PY%

rem ---------------------------------------------------------------
echo.
echo  [2/4] Instalando os componentes (pode levar alguns minutos)...
if not exist ".venv\Scripts\python.exe" "%PY%" -m venv .venv
if not exist ".venv\Scripts\python.exe" goto erro_componentes
".venv\Scripts\python.exe" -m pip install --upgrade pip --quiet --disable-pip-version-check
".venv\Scripts\python.exe" -m pip install -r requirements.txt --quiet --disable-pip-version-check
if errorlevel 1 goto erro_componentes
".venv\Scripts\python.exe" -c "import tkinter, aiortc, cv2, sounddevice, PIL, pygrabber" 2>nul
if errorlevel 1 goto erro_tk
echo        Componentes instalados.

rem ---------------------------------------------------------------
echo.
echo  [3/4] Protecoes do Windows
echo        O Windows vai pedir permissao de administrador. Clique em SIM.
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Start-Process -FilePath '%~f0' -ArgumentList 'admin' -Verb RunAs -Wait -ErrorAction Stop } catch { exit 1 }"
if errorlevel 1 echo        Aviso: as protecoes NAO foram aplicadas (permissao negada).

rem ---------------------------------------------------------------
echo.
echo  [4/4] Criando atalhos e configurando para abrir junto com o Windows...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$w = New-Object -ComObject WScript.Shell;" ^
  "foreach ($dir in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('Desktop'))) {" ^
  "  $s = $w.CreateShortcut((Join-Path $dir 'LiveCam Transmissor.lnk'));" ^
  "  $s.TargetPath = '%~dp0.venv\Scripts\pythonw.exe';" ^
  "  $s.Arguments = 'livecam_transmissor.py --vigia';" ^
  "  $s.WorkingDirectory = '%~dp0';" ^
  "  $s.Description = 'LiveCam Transmissor'; $s.Save() }"

echo.
echo  ==============================================
echo    Pronto! A janela do LiveCam Transmissor vai abrir agora.
echo    Nela voce escolhe a camera, o microfone e a senha.
echo    Ele tambem abre sozinho sempre que o Windows iniciar.
echo  ==============================================
echo.
start "" ".venv\Scripts\pythonw.exe" livecam_transmissor.py --vigia
timeout /t 8 >nul
exit /b 0

:erro_componentes
echo.
echo  Erro ao instalar os componentes. Verifique a internet e rode de novo.
pause
exit /b 1

:erro_tk
echo.
echo  Faltou uma parte do Python (tkinter, usada para a janela) ou um componente.
echo  Reinstale o Python 3.13 pelo site https://www.python.org/downloads/
echo  deixando marcada a opcao "tcl/tk and IDLE", apague a pasta .venv
echo  aqui dentro e rode este instalador de novo.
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
set "WU=HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate"
reg add "%WU%" /v SetActiveHours /t REG_DWORD /d 1 /f >nul
reg add "%WU%" /v ActiveHoursStart /t REG_DWORD /d 6 /f >nul
reg add "%WU%" /v ActiveHoursEnd /t REG_DWORD /d 0 /f >nul
reg add "%WU%" /v SetAutoRestartNotificationDisable /t REG_DWORD /d 1 /f >nul
reg add "HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings" /v ActiveHoursStart /t REG_DWORD /d 6 /f >nul
reg add "HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings" /v ActiveHoursEnd /t REG_DWORD /d 0 /f >nul

echo  - Desativando suspensao e hibernacao (ligado na tomada)
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

echo  - Fechar a tampa do notebook nao desliga nada (ligado na tomada)
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0 >nul 2>&1

echo  - Mantendo a webcam (USB) sempre ligada
powercfg /setacvalueindex SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0 >nul 2>&1

echo  - Mantendo a internet ligada com a tela apagada
powercfg /setacvalueindex SCHEME_CURRENT SUB_NONE F15576E8-98B7-4186-B944-EAFA664402D9 1 >nul 2>&1
powercfg /setactive SCHEME_CURRENT

echo  - Mantendo a placa de rede sempre ligada
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetAdapter -Physical | ForEach-Object { try { Disable-NetAdapterPowerManagement -Name $_.Name -NoRestart -ErrorAction Stop } catch {} }" >nul 2>&1

echo  - Liberando o LiveCam no Firewall do Windows
netsh advfirewall firewall delete rule name="LiveCam Transmissor" >nul 2>&1
set "PYDIR="
for /f "usebackq delims=" %%i in (`call ".venv\Scripts\python.exe" -c "import sys, os; print(os.path.dirname(sys._base_executable))"`) do set "PYDIR=%%i"
for %%E in ("%~dp0.venv\Scripts\python.exe" "%~dp0.venv\Scripts\pythonw.exe" "%PYDIR%\python.exe" "%PYDIR%\pythonw.exe") do (
  if exist "%%~E" netsh advfirewall firewall add rule name="LiveCam Transmissor" dir=in action=allow program="%%~E" enable=yes profile=any >nul
)

echo.
echo  Protecoes aplicadas.
timeout /t 3 /nobreak >nul
exit /b 0
