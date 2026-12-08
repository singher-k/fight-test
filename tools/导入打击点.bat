@echo off
rem ==========================================================================
rem  ENCODING: this file is GBK (cp936). Do NOT re-save it as UTF-8.
rem  Why: cmd reads the .bat in the console codepage. A UTF-8 bat with
rem  Chinese text plus "chcp 65001" desyncs cmd's line offsets and it starts
rem  executing half of an echo line as a command ("'??写入.bat' is not
rem  recognized"). ASCII-only bats (导出配置.bat / 导入客户端.bat) are immune
rem  and stay UTF-8. Keep the rem blocks ASCII and the echo lines GBK.
rem ==========================================================================
setlocal
cd /d "%~dp0.."
title Import Hit Points - preview

rem  Preview only. Reads the hit events out of every readable spine skeleton
rem  and shows what WOULD change in config-templates\hit.xlsx.
rem
rem  Nothing is written here. Run the WRITE bat when the diff looks right.
rem
rem  Extra args pass through, e.g.  --only lvbu   --to-event   --keep-orphan

call "%~dp0_find-python.bat"
if errorlevel 1 goto :no_python

"%PYEXE%" %PYARG% -c "import openpyxl" >nul 2>&1
if not errorlevel 1 goto :run

echo [Setup] Installing openpyxl ...
"%PYEXE%" %PYARG% -m pip install openpyxl
if not errorlevel 1 goto :pip_ok
echo.
echo [ERROR] Failed to install openpyxl. Run it manually:
echo             "%PYEXE%" %PYARG% -m pip install openpyxl
echo.
pause
exit /b 1
:pip_ok

:run
"%PYEXE%" %PYARG% "%~dp0spine-hit-import.py" %*
echo.
echo 以上是预览，没有写入任何文件。
echo 确认无误后运行 导入打击点-写入.bat
echo.
pause
exit /b 0

:no_python
echo.
echo [ERROR] No Python 3 found (python / py -3 / python3 all failed).
echo         Install Python 3.8+ and tick "Add python.exe to PATH".
echo.
pause
exit /b 1
