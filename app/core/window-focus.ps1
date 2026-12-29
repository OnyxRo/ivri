# Brings forward a window of an app that's already running.
# Usage: window-focus.ps1 -Exe <full path>. Prints "focused" or "none".
param([Parameter(Mandatory = $true)][string]$Exe)
$ErrorActionPreference = "Stop"
if (-not ("IvriFocus" -as [type])) {
# C# compiled once and kept as a DLL (cached-type.ps1), so this starts quickly
. (Join-Path $PSScriptRoot "cached-type.ps1")
Add-CachedType -Name focus -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class IvriFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
"@
}
$name = [IO.Path]::GetFileNameWithoutExtension($Exe)
$p = Get-Process -Name $name -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.Path -and ($_.Path -ieq $Exe) } |
  Sort-Object StartTime -Descending | Select-Object -First 1
if (-not $p) { "none"; exit 0 }
$h = $p.MainWindowHandle
if ([IvriFocus]::IsIconic($h)) { [void][IvriFocus]::ShowWindow($h, 9) }
# A quick Alt press lets this process hand focus to another window
[IvriFocus]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[IvriFocus]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[void][IvriFocus]::SetForegroundWindow($h)
"focused"
