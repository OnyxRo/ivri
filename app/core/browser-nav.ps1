# Sends a browser window's current tab to a new address, the way you would by
# hand: bring the window forward, put the address in the address bar, press
# Enter. Usage: browser-nav.ps1 -Hwnd <window handle> -Url <address>
param(
  [Parameter(Mandatory = $true)][int64]$Hwnd,
  [Parameter(Mandatory = $true)][string]$Url
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
if (-not ("IvriNav" -as [type])) {
# C# compiled once and kept as a DLL (cached-type.ps1), so this starts quickly
. (Join-Path $PSScriptRoot "cached-type.ps1")
Add-CachedType -Name nav -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class IvriNav {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
"@
}
try {
  $h = [IntPtr]$Hwnd
  if ([IvriNav]::IsIconic($h)) { [void][IvriNav]::ShowWindow($h, 9) }
  # Windows only lets the foreground app hand focus to another window; a
  # quick Alt press counts as input and lifts that lock.
  [IvriNav]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [IvriNav]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  [void][IvriNav]::SetForegroundWindow($h)
  Start-Sleep -Milliseconds 120

  $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
  $isEdit = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit)
  $box = $null
  foreach ($el in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $isEdit)) {
    if ($el.Current.Name -match "Address|address") { $box = $el; break }
    if (-not $box) { $box = $el }
  }
  if (-not $box) { throw "Couldn't find the address bar" }
  $box.SetFocus()
  $vp = $box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $vp.SetValue($Url)
  Start-Sleep -Milliseconds 60
  [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
  Write-Output "ok"
}
catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
