' Starts the Memi (Agentic Memory) HTTP service (127.0.0.1:4777) without a window.
' To run it at Windows sign-in, copy this file into shell:startup (only with the user's consent).
Set sh = CreateObject("WScript.Shell")
home = sh.ExpandEnvironmentStrings("%USERPROFILE%")
sh.Run "cmd /c node --no-warnings """ & home & "\Desktop\agent-memory\bin\amem.js"" serve >> """ & home & "\.agent-memory\service.log"" 2>&1", 0, False
