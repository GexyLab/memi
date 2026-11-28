@echo off
rem Memi command line, using the Node.js runtime bundled with the installer.
"%~dp0node\node.exe" --no-warnings "%~dp0app\bin\amem.js" %*
