# Opens a page or file in a new Chrome window and moves that window onto one
# screen (scripts/open.js runs this when Ask sits on a screen other than the
# main one). Screens are numbered left to right, like main.js numbers them.
param([Parameter(Mandatory = $true)][string]$Target, [int]$Index = -1, [int]$Count = 0)
$ErrorActionPreference = "Stop"
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text; using System.Collections.Generic;
public class IvriWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint f);
  public static List<long> Chrome() {
    var l = new List<long>();
    EnumWindows((h, x) => {
      var s = new StringBuilder(64); GetClassName(h, s, 64);
      if (s.ToString() == "Chrome_WidgetWin_1" && IsWindowVisible(h) && GetWindowTextLength(h) > 0) l.Add(h.ToInt64());
      return true;
    }, IntPtr.Zero);
    return l;
  }
}
"@
[void][IvriWin]::SetProcessDpiAwarenessContext([IntPtr]-4)  # physical pixels on every screen
Add-Type -AssemblyName System.Windows.Forms
$screens = @([System.Windows.Forms.Screen]::AllScreens | Sort-Object { $_.Bounds.X }, { $_.Bounds.Y })
if ($Index -ge 0 -and $Index -lt $screens.Count -and $screens.Count -eq $Count) { $s = $screens[$Index] }
else { $s = $screens | Where-Object { -not $_.Primary } | Select-Object -First 1 }
$chrome = $null
foreach ($k in "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe", "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe") {
  try { $chrome = (Get-ItemProperty $k -ErrorAction Stop).'(default)'; if ($chrome) { break } } catch {}
}
if (-not $chrome) { throw "Chrome not found" }
$before = [IvriWin]::Chrome()
Start-Process $chrome -ArgumentList "--new-window", ('"' + $Target + '"')
if (-not $s) { "opened (one screen)"; exit 0 }
$new = $null
for ($i = 0; $i -lt 200 -and -not $new; $i++) {
  Start-Sleep -Milliseconds 50
  $new = [IvriWin]::Chrome() | Where-Object { $before -notcontains $_ } | Select-Object -First 1
}
if (-not $new) { "opened, but the new window wasn't found to move"; exit 0 }
$h = [IntPtr]$new; $a = $s.WorkingArea
[void][IvriWin]::ShowWindow($h, 9)   # restore, so a maximized window can move
[void][IvriWin]::SetWindowPos($h, [IntPtr]::Zero, $a.X + 10, $a.Y + 10, $a.Width - 20, $a.Height - 20, 0x0014)
"opened on screen $($screens.IndexOf($s) + 1) of $($screens.Count)"
