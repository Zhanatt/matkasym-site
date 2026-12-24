@if (@X)==(@Y) @end /* This line is valid for both cmd and JScript: the file is run by cmd first
@echo off
rem Sends stock from 1C to the site. Only reads 1C. Readable source: server/1c/ostatki.js in the site repository.
rem 1C may be registered for 64-bit or 32-bit programs only, exit codes 32 and 41-44 mean "try the 32-bit one".
set "MODE=%~1"
set "AGAIN="
cscript //nologo //E:JScript "%~f0" %1
set RC=%ERRORLEVEL%
if "%RC%"=="32" set "AGAIN=/last"
if "%RC%"=="41" set "AGAIN=check /last /retry"
if "%RC%"=="42" set "AGAIN=try /last /retry"
if "%RC%"=="43" set "AGAIN=send /last /retry"
if "%RC%"=="44" set "AGAIN=auto /last /retry"
if not defined AGAIN goto done
if "%RC%"=="32" if defined MODE set "AGAIN=%MODE% /last"
set "CS=%WINDIR%\SysWOW64\cscript.exe"
if not exist "%CS%" set "CS=cscript"
"%CS%" //nologo //E:JScript "%~f0" %AGAIN%
set RC=%ERRORLEVEL%
:done
if not defined MODE pause
exit /b %RC%
*/
