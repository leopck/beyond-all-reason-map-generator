@echo off
rem Gets the newest version of this server and starts it. Your links, settings and maps stay.
rem
rem   update-server.bat          from the website
rem   update-server.bat URL      from another address
setlocal
title Beyond All Reason server update
set "INSTALL_DIR=C:\BAR-Server"
set "DOWNLOAD=%INSTALL_DIR%\update"
set "KIT_URL=https://leopck.github.io/beyond-all-reason-map-generator/bar-server.zip"
if not "%~1"=="" set "KIT_URL=%~1"

echo Downloading the newest version.
if exist "%DOWNLOAD%" rmdir /s /q "%DOWNLOAD%"
mkdir "%DOWNLOAD%" || goto failed
curl.exe -fsSL -o "%DOWNLOAD%\bar-server.zip" "%KIT_URL%" || goto failed
tar.exe -xf "%DOWNLOAD%\bar-server.zip" -C "%DOWNLOAD%" || goto failed

powershell -NoProfile -Command "function Test-Server { [bool](Get-Process | Where-Object Path -like '%INSTALL_DIR%\*') }; if (Test-Server) { 'Close the window of the server. The update then goes on by itself.' }; while (Test-Server) { Start-Sleep 1 }"
rem Without "call", because the new version replaces this file.
"%DOWNLOAD%\bar-server\start-server.bat"

:failed
echo.
echo The update could not be downloaded. The server is still the old version.
if not defined CI pause
exit /b 1
