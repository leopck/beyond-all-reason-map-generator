@echo off
rem Installs and starts a private Beyond All Reason server on Windows. Close the window to stop it.
rem Run it again to start the server. update-server.bat gets a newer version.
rem
rem   start-server.bat                    asks for your player name the first time
rem   start-server.bat --owner NAME       does not ask
setlocal
title Beyond All Reason server
rem A short path without spaces or accents, which the game server's tools need.
set "INSTALL_DIR=C:\BAR-Server"
set "PERL_URL=https://github.com/StrawberryPerl/Perl-Dist-Strawberry/releases/download/SP_54232_64bit/strawberry-perl-5.42.3.2-64bit-portable.zip"
set "PERL_ZIP=%INSTALL_DIR%\strawberry-perl.zip"

if /i not "%~dp0"=="%INSTALL_DIR%\" (
  robocopy "%~dp0." "%INSTALL_DIR%" bar-server.pl start-server.bat update-server.bat /njh /njs /ndl /nfl > nul
  for %%d in (lib plugins maps) do robocopy "%~dp0%%d" "%INSTALL_DIR%\%%d" /e /njh /njs /ndl /nfl > nul
)
cd /d "%INSTALL_DIR%" || goto failed

if not exist perl\portable.perl (
  echo Downloading Perl, which the game server is written in ^(300 MB^).
  if exist perl rmdir /s /q perl
  curl.exe -fL --progress-bar -o "%PERL_ZIP%" "%PERL_URL%" || goto failed
  mkdir perl
  echo Unpacking it. This takes a few minutes.
  tar.exe -xf "%PERL_ZIP%" -C perl || goto failed
  del "%PERL_ZIP%"
)
set "PATH=%INSTALL_DIR%\perl\perl\site\bin;%INSTALL_DIR%\perl\perl\bin;%INSTALL_DIR%\perl\c\bin;%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\WindowsPowerShell\v1.0"
rem Settings of another Perl on this computer would get in the way.
set PERL5LIB=
set PERL5OPT=
set PERL_MM_OPT=
set PERL_MB_OPT=
set PERL_LOCAL_LIB_ROOT=
set TERM=
perl -MAnyEvent -e 1 2> nul || call cpanm --notest --quiet AnyEvent || goto failed

netsh advfirewall firewall show rule name="Beyond All Reason server" > nul || (
  echo Windows asks once whether the server may open its ports in the firewall.
  powershell -NoProfile -Command "Start-Process cmd -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '/c netsh advfirewall firewall add rule name=\"Beyond All Reason server\" dir=in action=allow protocol=TCP localport=8200-8201 & netsh advfirewall firewall add rule name=\"Beyond All Reason server\" dir=in action=allow protocol=UDP localport=8452'"
)

perl bar-server.pl %*
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo The server could not start. The messages above say why.
if not defined CI pause
exit /b 1
