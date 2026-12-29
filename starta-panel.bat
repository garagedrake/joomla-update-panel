@echo off
chcp 65001 >nul
title Joomla Update Panel
cd /d "%~dp0"
if not exist "plg_ajax_updatepanel.zip" (
    python scripts\build_plugin.py --copy-to-root >nul 2>&1
)
python server.py
if errorlevel 1 (
    echo.
    echo Kunde inte starta servern. Kontrollera att Python 3 ar installerat.
    pause
)
