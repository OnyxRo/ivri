# The separate Chrome that Browser Harness and OpenCLI drive. Its own profile folder, so it
# holds only the sign-ins made in it; the everyday Chrome is never touched.
#   chrome.ps1          start it out of sight (does nothing if it's running)
#   chrome.ps1 -Show    bring it on screen, for signing in to a site
#   chrome.ps1 -Hide    put it back out of sight
#   chrome.ps1 -Stop    close it
param([switch]$Show, [switch]$Hide, [switch]$Stop, [string]$Url = "about:blank")
$port = 9377
$data = "$env:LOCALAPPDATA\fast-web\chrome"
$exe = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
Add-Type @"
using System; using System.Runtime.InteropServices;
public class FW {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static void Move(uint pid, int x, int y, bool front) {
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h) && GetWindowTextLength(h) > 0) {
        ShowWindow(h, 4); SetWindowPos(h, IntPtr.Zero, x, y, 1280, 720, front ? 0x0004u : 0x0014u);
        if (front) SetForegroundWindow(h); }
      return true; }, IntPtr.Zero); }
}
"@
function Get-FastChrome {
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" |
    Where-Object { $_.CommandLine -like "*$data*" -and $_.CommandLine -notlike "*--type=*" } | Select-Object -First 1
}
$p = Get-FastChrome
if ($Stop) { if ($p) { Stop-Process -Id $p.ProcessId -Confirm:$false; "stopped" } else { "not running" }; return }
if (-not $p) {
  $front = [FW]::GetForegroundWindow()
  New-Item -ItemType Directory -Force $data | Out-Null
  $opts = @("--user-data-dir=`"$data`"", "--remote-debugging-port=$port", "--remote-debugging-address=127.0.0.1",
    "--no-first-run", "--no-default-browser-check", "--mute-audio", "--window-position=-3000,0", "--window-size=1280,720",
    # keep pages painting and running at full speed while the window is out of sight
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
    "--disable-features=CalculateNativeWinOcclusion", $Url)
  Start-Process $exe -ArgumentList $opts -WindowStyle Minimized
  $up = $false
  foreach ($i in 1..60) {
    try { Invoke-RestMethod "http://127.0.0.1:$port/json/version" -TimeoutSec 1 | Out-Null; $up = $true; break } catch { Start-Sleep -Milliseconds 200 }
  }
  if (-not $up) { throw "Chrome didn't open port $port" }
  $p = Get-FastChrome
  [FW]::Move($p.ProcessId, -3000, 0, $false)
  [void][FW]::SetForegroundWindow($front)
}
if ($Show) { [FW]::Move($p.ProcessId, 40, 20, $true) }
if ($Hide) { [FW]::Move($p.ProcessId, -3000, 0, $false) }
"ready on http://127.0.0.1:$port"
