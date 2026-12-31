@echo off
rem Doble clic para arrancar las camaras. Busca el grabador en la red de la oficina y arranca Frigate y el agente.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0arrancar.ps1"
