@echo off
rem BAGS Portable AI - one-time setup (Windows 10+). Double-click or run: setup.bat
rem No delayed expansion anywhere, so "!" in paths or arguments is kept.
setlocal EnableExtensions DisableDelayedExpansion
set "DBLCLICK="
for %%x in (%cmdcmdline%) do if /i "%%~x"=="/c" set "DBLCLICK=1"
set "NODE_VERSION=24.22.2"
set "BAGS_ROOT=%~dp0"
if "%BAGS_ROOT:~-1%"=="\" set "BAGS_ROOT=%BAGS_ROOT:~0,-1%"
if not defined BAGS_CACHE set "BAGS_CACHE=%LOCALAPPDATA%\bags-portable"
if /i "%PROCESSOR_ARCHITECTURE%"=="AMD64" goto :arch_ok
if /i "%PROCESSOR_ARCHITEW6432%"=="AMD64" goto :arch_ok
echo Only 64-bit Intel/AMD Windows is supported.
goto :fail
:arch_ok
set "NODE="
set "NMAJOR=0"
for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]" 2^>nul') do set "NMAJOR=%%v"
if %NMAJOR% GEQ 22 set "NODE=node"
if defined NODE goto :run
set "NDIR=%BAGS_CACHE%\node-%NODE_VERSION%-win32-x64"
set "NODE=%NDIR%\node.exe"
if exist "%NODE%" goto :run
if not exist "%BAGS_CACHE%" mkdir "%BAGS_CACHE%"
set "NAME=node-v%NODE_VERSION%-win-x64.zip"
echo Downloading Node.js %NODE_VERSION% for setup...
curl.exe -fL --retry 2 "https://nodejs.org/dist/v%NODE_VERSION%/%NAME%" -o "%BAGS_CACHE%\%NAME%"
if errorlevel 1 goto :dl_failed
curl.exe -fsL "https://nodejs.org/dist/v%NODE_VERSION%/SHASUMS256.txt" -o "%BAGS_CACHE%\SHASUMS256.txt"
if errorlevel 1 goto :dl_failed
set "EXPECTED="
for /f "tokens=1,2" %%a in ('type "%BAGS_CACHE%\SHASUMS256.txt"') do if "%%b"=="%NAME%" set "EXPECTED=%%a"
set "ACTUAL="
for /f "skip=1 delims=" %%h in ('certutil -hashfile "%BAGS_CACHE%\%NAME%" SHA256') do if not defined ACTUAL set "ACTUAL=%%h"
set "ACTUAL=%ACTUAL: =%"
if not defined EXPECTED goto :bad_sum
if /i not "%EXPECTED%"=="%ACTUAL%" goto :bad_sum
set "TMPX=%BAGS_CACHE%\node-extract-%RANDOM%%RANDOM%"
mkdir "%TMPX%"
tar.exe -xf "%BAGS_CACHE%\%NAME%" -C "%TMPX%" --strip-components=1
if errorlevel 1 goto :dl_failed
if exist "%NDIR%" rmdir /s /q "%NDIR%"
move "%TMPX%" "%NDIR%" >nul
del "%BAGS_CACHE%\%NAME%" "%BAGS_CACHE%\SHASUMS256.txt"
:run
"%NODE%" "%BAGS_ROOT%\app\setup.mjs" %*
set "RC=%ERRORLEVEL%"
if defined DBLCLICK pause
exit /b %RC%
:bad_sum
echo Node.js checksum verification failed.
goto :fail
:dl_failed
echo Setup could not download Node.js. Check the internet connection and try again.
:fail
if defined DBLCLICK pause
exit /b 1
