@echo off
rem BAGS Portable AI launcher (Windows 10+). Run from the folder you want to work in:  E:\BAGS\start.bat
rem No delayed expansion anywhere, so "!" in paths or arguments is kept.
setlocal EnableExtensions DisableDelayedExpansion
set "DBLCLICK="
for %%x in (%cmdcmdline%) do if /i "%%~x"=="/c" set "DBLCLICK=1"
set "BAGS_ROOT=%~dp0"
if "%BAGS_ROOT:~-1%"=="\" set "BAGS_ROOT=%BAGS_ROOT:~0,-1%"
if not defined BAGS_CACHE set "BAGS_CACHE=%LOCALAPPDATA%\bags-portable"
if /i "%PROCESSOR_ARCHITECTURE%"=="AMD64" goto :arch_ok
if /i "%PROCESSOR_ARCHITEW6432%"=="AMD64" goto :arch_ok
echo Unsupported computer: only 64-bit Intel/AMD Windows is supported.
goto :fail
:arch_ok
set "ARCHIVE=%BAGS_ROOT%\runtime\node\win32-x64.zip"
if not exist "%BAGS_ROOT%\runtime\node\VERSION" goto :missing
if not exist "%ARCHIVE%" goto :missing
set /p NODE_VERSION=<"%BAGS_ROOT%\runtime\node\VERSION"
set "NODE_VERSION=%NODE_VERSION: =%"
set "NDIR=%BAGS_CACHE%\node-%NODE_VERSION%-win32-x64"
if exist "%NDIR%\node.exe" goto :run
if not exist "%BAGS_CACHE%" mkdir "%BAGS_CACHE%"
set "TMPX=%BAGS_CACHE%\node-extract-%RANDOM%%RANDOM%"
mkdir "%TMPX%"
echo Preparing Node.js %NODE_VERSION% for this computer (first time only)...
tar.exe -xf "%ARCHIVE%" -C "%TMPX%" --strip-components=1
if errorlevel 1 goto :extract_failed
if exist "%NDIR%" rmdir /s /q "%NDIR%"
move "%TMPX%" "%NDIR%" >nul
:run
"%NDIR%\node.exe" "%BAGS_ROOT%\app\main.mjs" %*
set "RC=%ERRORLEVEL%"
if defined DBLCLICK pause
exit /b %RC%
:extract_failed
rmdir /s /q "%TMPX%"
echo Could not unpack Node.js. Re-run setup.bat.
goto :fail
:missing
echo Runtime for node on win32-x64 is missing. Run "sh setup.sh" (or setup.bat on Windows) on a computer with internet.
:fail
if defined DBLCLICK pause
exit /b 1
