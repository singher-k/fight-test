@echo off
rem ==========================================================================
rem  ENCODING: this file is GBK (cp936). Do NOT re-save it as UTF-8.
rem  See the note in 导入打击点.bat for why (cmd line-offset desync).
rem ==========================================================================
setlocal
cd /d "%~dp0.."
title Import Hit Points - WRITE hit.xlsx

rem  Writes the merged result into config-templates\hit.xlsx.
rem
rem  What it does NOT do:
rem    - never touches rows of skills whose skeleton has no hit event
rem    - never touches skills that are still on millisecond timing (at filled)
rem      unless you pass --to-event
rem    - never clears an effect column that already has a value
rem
rem  What it DOES do:
rem    - rebuilds the rows of imported skills from skeleton events
rem    - appends new segments (effects empty, waiting for you to fill)
rem    - drops segments the skeleton no longer has, keeping a copy in
rem      config-templates\spine-hit-state.json  (pass --keep-orphan to keep them)
rem
rem  A backup of hit.xlsx is made under config-templates\.backup\ before writing.

call "%~dp0_find-python.bat"
if errorlevel 1 goto :no_python

echo.
echo  即将把骨架里的打击点合并进 config-templates\hit.xlsx
echo.
echo    · 已配好的效果会保留，不会清空
echo    · 段数 / 时刻有变化会逐行打印，务必看完
echo    · 骨架段数变少时，多余的行会被丢掉（原文备份在 spine-hit-state.json）
echo.
choice /c YN /n /m "  确认写入? [Y=写入 / N=取消] "
if errorlevel 2 goto :cancel
echo.

"%PYEXE%" %PYARG% "%~dp0spine-hit-import.py" --write %*
set "RC=%errorlevel%"

echo.
if not "%RC%"=="0" echo [FAILED] 见上面的错误。hit.xlsx 未被修改或只改了一部分，请检查。
echo.
pause
exit /b %RC%

:cancel
echo.
echo 已取消，没有写入。
echo.
pause
exit /b 0

:no_python
echo.
echo [ERROR] No Python 3 found (python / py -3 / python3 all failed).
echo.
pause
exit /b 1
