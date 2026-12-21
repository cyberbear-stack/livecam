@echo off
rem ==================================================================
rem  Impede o computador de entrar em suspensao/hibernacao quando
rem  estiver na tomada. A tela pode apagar normalmente; isso nao afeta
rem  a transmissao. Execute uma vez (de preferencia como administrador).
rem ==================================================================
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
echo.
echo Pronto: suspensao e hibernacao desativadas quando ligado na tomada.
echo (Se for notebook, deixe-o sempre na tomada.)
pause
