@echo off
rem Autostart for the board PC: installs the latest release of the extension and starts Chrome.
rem Adjust INSTALL_DIR (Chrome loads the unpacked extension from %INSTALL_DIR%\extension) and
rem GITHUB_REPO (owner/name of the repository whose releases are installed),
rem then put a shortcut to this file into the Startup folder (Win+R -> shell:startup).
rem For a private repository set the environment variable ODMP_GITHUB_TOKEN (read access to releases).

set INSTALL_DIR=C:\Dart\odmp-dart-bridge
set GITHUB_REPO=owner/odmp.scolly

powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0update-and-start.ps1" -InstallDir "%INSTALL_DIR%" -Repo "%GITHUB_REPO%"
