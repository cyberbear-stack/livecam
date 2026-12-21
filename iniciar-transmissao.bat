@echo off
setlocal
rem ==================================================================
rem  Abre o transmissor da camera numa janela propria do Chrome/Edge,
rem  com opcoes que impedem o navegador de "adormecer" a pagina quando
rem  o Windows e bloqueado (Windows + L).
rem
rem  EDITE A LINHA ABAIXO com o endereco do seu GitHub Pages:
rem ==================================================================
set "URL=https://cyberbear-stack.github.io/livecam/transmitir.html"

rem Perfil separado: garante que as opcoes abaixo sejam aplicadas mesmo
rem que voce ja tenha o navegador aberto, e guarda a permissao da camera.
set "PERFIL=%LOCALAPPDATA%\TransmissorCamera"

set "NAV="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "NAV=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined NAV if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "NAV=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined NAV if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "NAV=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
if not defined NAV if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "NAV=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined NAV if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "NAV=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if not defined NAV (
  echo Nao encontrei o Google Chrome nem o Microsoft Edge.
  pause
  exit /b 1
)

start "" "%NAV%" ^
  --user-data-dir="%PERFIL%" ^
  --app="%URL%" ^
  --no-first-run ^
  --no-default-browser-check ^
  --disable-background-timer-throttling ^
  --disable-renderer-backgrounding ^
  --disable-backgrounding-occluded-windows ^
  --disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling

endlocal
