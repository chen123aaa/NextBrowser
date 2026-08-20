@echo off
rem NextBrowser 桌面端启动器
rem 本机全局设置了 ELECTRON_RUN_AS_NODE=1，会让 Electron 以纯 Node 运行，
rem 必须在这里清掉才能以真正的桌面程序启动。
set "ELECTRON_RUN_AS_NODE="
cd /d "%~dp0"
start "" "%~dp0node_modules\electron\dist\electron.exe" .
