@echo off
rem Starts Ivri with no console window, and starts it again if it crashes.
start "" wscript.exe "%~dp0scripts\ivri.vbs" %*
