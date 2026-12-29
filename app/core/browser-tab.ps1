# Finds the browser window you used last (Chrome or Edge, whichever is higher
# in the window stack) and prints its address bar text as JSON:
#   {"raw": "...", "title": "...", "browser": "chrome|msedge", "hwnd": 12345}
# Prints nothing if no browser window is open. The address bar text is raw
# (Chrome hides "https://", shows files as C:/...); core/browser.js cleans it.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
if (-not ("IvriWin" -as [type])) {
# C# compiled once and kept as a DLL (cached-type.ps1), so this starts quickly
. (Join-Path $PSScriptRoot "cached-type.ps1")
Add-CachedType -Name tab -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class IvriWin {
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
}
"@
}

# Walk top-level windows from the top of the z-order down
$names = @{}
Get-Process chrome, msedge -ErrorAction SilentlyContinue | ForEach-Object { $names[[uint32]$_.Id] = $_.ProcessName }
if ($names.Count -eq 0) { exit 0 }
$h = [IvriWin]::GetTopWindow([IntPtr]::Zero)
$found = $null
while ($h -ne [IntPtr]::Zero) {
  if ([IvriWin]::IsWindowVisible($h)) {
    $pid2 = [uint32]0
    [void][IvriWin]::GetWindowThreadProcessId($h, [ref]$pid2)
    if ($names.ContainsKey($pid2)) {
      $cls = New-Object System.Text.StringBuilder 64
      [void][IvriWin]::GetClassName($h, $cls, 64)
      $tt = New-Object System.Text.StringBuilder 512
      [void][IvriWin]::GetWindowText($h, $tt, 512)
      if ($cls.ToString() -eq "Chrome_WidgetWin_1" -and $tt.Length -gt 0) {
        $found = @{ hwnd = $h; title = $tt.ToString(); browser = $names[$pid2] }
        break
      }
    }
  }
  $h = [IvriWin]::GetWindow($h, 2)  # GW_HWNDNEXT
}
if (-not $found) { exit 0 }

$root = [System.Windows.Automation.AutomationElement]::FromHandle($found.hwnd)
$isEdit = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Edit)
$raw = $null
foreach ($el in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $isEdit)) {
  $vp = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
    $v = $vp.Current.Value
    # The address bar is the first edit control ("Address and search bar" in English)
    if ($el.Current.Name -match "Address|address") { $raw = $v; break }
    if (-not $raw -and $v) { $raw = $v }
  }
}
if (-not $raw) { exit 0 }
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
@{ raw = $raw; title = $found.title; browser = $found.browser; hwnd = [int64]$found.hwnd } | ConvertTo-Json -Compress
