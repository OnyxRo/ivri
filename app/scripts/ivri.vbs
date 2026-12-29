' Starts Ivri and keeps it running, with no console window.
'
'   wscript.exe ivri.vbs [--home]
'
' Exit codes from Ivri:
'   0       quit from the tray, or handed off to a copy that's already running: stop
'   75      restart after an update
'   76      restart after an update and reopen Ivri Home
'   other   crash: start again, unless it crashed 5 times in 3 minutes
Option Explicit
Dim fso, sh, appDir, exe, args, i, code, crashes(), n
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
exe = appDir & "\node_modules\electron\dist\electron.exe"

args = ""
For i = 0 To WScript.Arguments.Count - 1
  args = args & " """ & WScript.Arguments(i) & """"
Next

sh.Environment("Process")("IVRI_SUPERVISED") = "1"
ReDim crashes(4)
n = 0
Do
  code = sh.Run("""" & exe & """ """ & appDir & """" & args, 1, True)
  If code = 0 Then Exit Do
  ' Later runs are restarts, so Ivri skips what it opens on a fresh start
  sh.Environment("Process")("IVRI_RESTARTED") = "1"
  If code = 75 Then
    args = Replace(args, " ""--home""", "")
  ElseIf code = 76 Then
    If InStr(args, """--home""") = 0 Then args = args & " ""--home"""
  Else
    ' A crash: give up if this keeps happening
    crashes(n Mod 5) = Now
    n = n + 1
    If n >= 5 Then
      If DateDiff("s", crashes(n Mod 5), Now) < 180 Then Exit Do
    End If
    WScript.Sleep 3000
  End If
Loop
