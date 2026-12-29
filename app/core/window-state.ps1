# Describes the window you were last using (the highest real window in the
# z-order that isn't Ivri itself) and prints it as JSON:
#   { hwnd, title, cls, pid, exe, cmdline, folder?, doc?, aumid?, shells? }
#   folder  File Explorer: the folder of the tab you're on
#   doc     Word, Excel, PowerPoint: the open document
#   aumid   Store apps (and packaged ones like Windows Terminal): how to start them
#   shells  terminals: each shell under the window with its folder and the time
#           its prompt last appeared (the PowerShell hook in shell-hook.ps1
#           records that; other shells report their process folder)
# Prints nothing if no window qualifies. core/desktop.js turns this into a bookmark.
param([int]$SkipPid = 0)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
if (-not ("IvriState" -as [type])) {
# C# compiled once and kept as a DLL (cached-type.ps1), so this starts quickly
. (Join-Path $PSScriptRoot "cached-type.ps1")
Add-CachedType -Name state -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class IvriState {
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);

  public static string Text(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static string Cls(IntPtr h) { var s = new StringBuilder(128); GetClassName(h, s, 128); return s.ToString(); }
  public static bool Cloaked(IntPtr h) { int v; return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; }
  // Store apps draw in a child window owned by the real app process
  public static uint ChildPid(IntPtr h, uint not) {
    uint found = 0;
    EnumChildWindows(h, (c, l) => { uint p; GetWindowThreadProcessId(c, out p); if (p != not && p != 0) { found = p; return false; } return true; }, IntPtr.Zero);
    return found;
  }

  // A process's current folder, read from its process parameters (64-bit)
  [StructLayout(LayoutKind.Sequential)] struct PBI { public IntPtr r1; public IntPtr Peb; public IntPtr r2a; public IntPtr r2b; public IntPtr Pid; public IntPtr r3; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int c, ref PBI p, int l, out int r);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int a, bool i, int pid);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr a, byte[] b, int n, out IntPtr r);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static string Cwd(int pid) {
    IntPtr h = OpenProcess(0x0410, false, pid);
    if (h == IntPtr.Zero) return null;
    try {
      var p = new PBI(); int r; IntPtr n;
      if (NtQueryInformationProcess(h, 0, ref p, Marshal.SizeOf(p), out r) != 0) return null;
      var b = new byte[8];
      if (!ReadProcessMemory(h, p.Peb + 0x20, b, 8, out n)) return null;
      var pp = (IntPtr)BitConverter.ToInt64(b, 0);
      var us = new byte[16];
      if (!ReadProcessMemory(h, pp + 0x38, us, 16, out n)) return null;
      int len = BitConverter.ToUInt16(us, 0);
      var s = new byte[len];
      if (!ReadProcessMemory(h, (IntPtr)BitConverter.ToInt64(us, 8), s, len, out n)) return null;
      return Encoding.Unicode.GetString(s);
    } catch { return null; } finally { CloseHandle(h); }
  }
}
"@
}

$SKIP_CLASSES = @("Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow", "TopLevelWindowForOverflowXamlIsland")
$found = $null
$h = [IvriState]::GetTopWindow([IntPtr]::Zero)
while ($h -ne [IntPtr]::Zero) {
  if ([IvriState]::IsWindowVisible($h) -and -not [IvriState]::Cloaked($h) -and [IvriState]::GetWindow($h, 4) -eq [IntPtr]::Zero) {
    $ex = [IvriState]::GetWindowLong($h, -20)
    $title = [IvriState]::Text($h)
    $cls = [IvriState]::Cls($h)
    # Skip tool windows (0x80) and windows that never take focus (0x08000000)
    if ($title -and -not ($ex -band 0x80) -and -not ($ex -band 0x08000000) -and $SKIP_CLASSES -notcontains $cls) {
      $wpid = [uint32]0
      [void][IvriState]::GetWindowThreadProcessId($h, [ref]$wpid)
      if ($wpid -ne $SkipPid) { $found = @{ hwnd = [int64]$h; title = $title; cls = $cls; pid = [int]$wpid; minimized = [IvriState]::IsIconic($h) }; break }
    }
  }
  $h = [IvriState]::GetWindow($h, 2)  # GW_HWNDNEXT
}
if (-not $found) { exit 0 }

$apid = $found.pid
if ($found.cls -eq "ApplicationFrameWindow") {
  $c = [IvriState]::ChildPid([IntPtr]$found.hwnd, [uint32]$found.pid)
  if ($c) { $apid = [int]$c }
}
$proc = Get-CimInstance Win32_Process -Filter "ProcessId=$apid" -ErrorAction SilentlyContinue
$found.exe = if ($proc) { $proc.ExecutablePath } else { $null }
$found.cmdline = if ($proc) { $proc.CommandLine } else { $null }
$name = if ($found.exe) { [IO.Path]::GetFileNameWithoutExtension($found.exe).ToLower() } else { "" }
# The app's own name ("Notepad", "Spotify"), when its exe says
try { if ($found.exe) { $d = (Get-Item $found.exe).VersionInfo.FileDescription; if ($d) { $found.appName = $d.Trim() } } } catch {}

# Packaged apps can't be started from their exe; find their app id instead
if ($found.exe -and $found.exe -match "\\WindowsApps\\([^\\]+)\\") {
  $full = $Matches[1]
  try {
    $pkg = Get-AppxPackage | Where-Object { $_.PackageFullName -eq $full } | Select-Object -First 1
    if ($pkg) {
      $apps = @((Get-AppxPackageManifest $pkg).Package.Applications.Application)
      $app = $apps | Where-Object { $_.Executable -and $found.exe.EndsWith($_.Executable.Replace("/", "\"), [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
      if (-not $app) { $app = $apps[0] }
      if ($app) { $found.aumid = "$($pkg.PackageFamilyName)!$($app.Id)" }
    }
  } catch {}
}

# File Explorer: the folder of the tab whose name is in the title
if ($found.cls -eq "CabinetWClass") {
  try {
    $tabs = @((New-Object -ComObject Shell.Application).Windows() | Where-Object { [int64]$_.HWND -eq $found.hwnd })
    $tab = $tabs | Where-Object { $found.title -like "$($_.LocationName)*" } | Select-Object -First 1
    if (-not $tab) { $tab = $tabs | Select-Object -First 1 }
    if ($tab) { $found.folder = $tab.Document.Folder.Self.Path }
  } catch {}
}

# Office: the document that's open
try {
  switch ($name) {
    "winword" { $found.doc = [Runtime.InteropServices.Marshal]::GetActiveObject("Word.Application").ActiveDocument.FullName }
    "excel" { $found.doc = [Runtime.InteropServices.Marshal]::GetActiveObject("Excel.Application").ActiveWorkbook.FullName }
    "powerpnt" { $found.doc = [Runtime.InteropServices.Marshal]::GetActiveObject("PowerPoint.Application").ActivePresentation.FullName }
  }
} catch {}

# Terminals: the shells inside, with their folders
$SHELL_EXES = @("powershell", "pwsh", "cmd", "bash", "wsl", "nu")
if (@("windowsterminal", "openconsole", "conhost") -contains $name -or $SHELL_EXES -contains $name) {
  $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  $kids = @{}
  foreach ($p in $all) { if (-not $kids[[int]$p.ParentProcessId]) { $kids[[int]$p.ParentProcessId] = @() }; $kids[[int]$p.ParentProcessId] += $p }
  # Walk down from the window's process (Windows Terminal starts shells
  # through OpenConsole), keeping the first shell on each branch
  $shells = @()
  $todo = New-Object System.Collections.Queue
  $todo.Enqueue([int]$apid)
  $seen = @{}
  while ($todo.Count) {
    $id = $todo.Dequeue()
    if ($seen[$id]) { continue }; $seen[$id] = $true
    $self = $all | Where-Object { $_.ProcessId -eq $id } | Select-Object -First 1
    $n = if ($self -and $self.Name) { [IO.Path]::GetFileNameWithoutExtension($self.Name).ToLower() } else { "" }
    if ($SHELL_EXES -contains $n) { $shells += $self; continue }
    foreach ($k in @($kids[$id])) { if ($k) { $todo.Enqueue([int]$k.ProcessId) } }
  }
  $hook = Join-Path $env:LOCALAPPDATA "ivri\shells"
  $found.shells = @($shells | ForEach-Object {
    $f = Join-Path $hook "$($_.ProcessId).txt"
    $dir = $null; $at = 0
    if (Test-Path $f) {
      $dir = (Get-Content $f -Raw -Encoding UTF8).Trim()
      $at = [int64]((Get-Item $f).LastWriteTimeUtc - [datetime]'1970-01-01').TotalMilliseconds
    }
    if (-not $dir) { $dir = [IvriState]::Cwd([int]$_.ProcessId) }
    if (-not $at) { $at = [int64]($_.CreationDate.ToUniversalTime() - [datetime]'1970-01-01').TotalMilliseconds }
    @{ pid = [int]$_.ProcessId; exe = $_.ExecutablePath; name =[IO.Path]::GetFileNameWithoutExtension($_.Name).ToLower(); dir = $dir; at = $at; hooked = (Test-Path $f) }
  })
  # Forget folders of shells that have closed
  if (Test-Path $hook) {
    Get-ChildItem $hook -Filter *.txt | Where-Object { -not ($all | Where-Object ProcessId -eq ([int]$_.BaseName)) } | Remove-Item -ErrorAction SilentlyContinue
  }
}

$found | ConvertTo-Json -Compress -Depth 4
