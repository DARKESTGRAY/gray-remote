@echo off
REM Run on target Windows PC. No install required.
set RSB_SERVER=ws://YOUR_RELAY_HOST:8787/ws
set RSB_NAME=%COMPUTERNAME%
"%~dp0rsb-agent.exe" --server %RSB_SERVER%
pause
