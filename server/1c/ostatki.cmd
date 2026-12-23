@echo off
rem 1C may be registered for 64-bit or for 32-bit programs only: exit code 32 means "try the other one"
cscript //nologo "%~dp0ostatki.js" %*
set RC=%ERRORLEVEL%
if not "%RC%"=="32" goto done
if exist "%WINDIR%\SysWOW64\cscript.exe" (
  "%WINDIR%\SysWOW64\cscript.exe" //nologo "%~dp0ostatki.js" %* /last
) else (
  cscript //nologo "%~dp0ostatki.js" %* /last
)
set RC=%ERRORLEVEL%
:done
if "%~1"=="" pause
exit /b %RC%
