# Watches for fullscreen apps (video, slideshows, games) so the rail can step
# aside. Started by Ivri (core/fullscreen.js) and kept running while the
# setting overlay.hideInFullscreen is on.
#
# About once a second it takes a sample of the screen and prints it as one
# line of JSON, only when it differs from the last one:
#
#   {"quns":2,"fg":<hwnd>,"monitors":[[l,t,r,b],...],"wins":[{"h":..,"p":..,"c":"class","r":[l,t,r,b],"f":"tz"},...]}
#
# quns is SHQueryUserNotificationState (2 busy, 3 Direct3D fullscreen, 4
# presentation mode). wins are the visible top-level windows, top of the
# z-order first, minimized and cloaked ones left out. f holds flags: t
# topmost, w tool window, x click-through, z maximized, c has a title bar.
# Rects are physical pixels. What counts as fullscreen is decided in
# core/fullscreen.js, where it can be tested. Exits when stdin closes or the
# parent process (Ivri) is gone.
param(
  [Parameter(Mandatory = $true)][int]$ParentPid,
  [int]$IntervalMs = 1000
)
$ErrorActionPreference = "Stop"

# C# compiled once and kept as a DLL (cached-type.ps1), so this starts quickly
. (Join-Path $PSScriptRoot "cached-type.ps1")
Add-CachedType -Name fullscreen -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class IvriFullscreen {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  delegate bool MonProc(IntPtr m, IntPtr dc, ref RECT r, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetFrame(IntPtr h, int attr, out RECT v, int size);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);

  const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
  const int WS_CAPTION = 0x00C00000;
  const int WS_EX_TOPMOST = 0x8, WS_EX_TRANSPARENT = 0x20, WS_EX_TOOLWINDOW = 0x80;
  const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;

  static void Rect(StringBuilder sb, RECT r) {
    sb.Append('[').Append(r.left).Append(',').Append(r.top).Append(',').Append(r.right).Append(',').Append(r.bottom).Append(']');
  }
  static void Str(StringBuilder sb, string s) {
    sb.Append('"');
    foreach (char ch in s) {
      if (ch == '"' || ch == '\\') sb.Append('\\').Append(ch);
      else if (ch < 32 || ch > 126) sb.Append("\\u").Append(((int)ch).ToString("x4"));
      else sb.Append(ch);
    }
    sb.Append('"');
  }

  public static string Sample() {
    var sb = new StringBuilder(4096);
    int q = 0;
    try { if (SHQueryUserNotificationState(out q) != 0) q = 0; } catch { q = 0; }
    sb.Append("{\"quns\":").Append(q);
    sb.Append(",\"fg\":").Append(GetForegroundWindow().ToInt64());
    sb.Append(",\"monitors\":[");
    bool first = true;
    MonProc mp = (IntPtr m, IntPtr dc, ref RECT r, IntPtr l) => {
      var mi = new MONITORINFO();
      mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
      if (GetMonitorInfo(m, ref mi)) { if (!first) sb.Append(','); first = false; Rect(sb, mi.rcMonitor); }
      return true;
    };
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, mp, IntPtr.Zero);
    sb.Append("],\"wins\":[");
    first = true;
    var cls = new StringBuilder(256);
    EnumProc ep = (h, l) => {
      if (!IsWindowVisible(h) || IsIconic(h)) return true;
      int cloaked = 0;
      if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return true;
      RECT r;
      if (DwmGetFrame(h, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) != 0 && !GetWindowRect(h, out r)) return true;
      if (r.right - r.left <= 0 || r.bottom - r.top <= 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      cls.Length = 0; GetClassName(h, cls, cls.Capacity);
      int st = GetWindowLong(h, GWL_STYLE), ex = GetWindowLong(h, GWL_EXSTYLE);
      if (!first) sb.Append(','); first = false;
      sb.Append("{\"h\":").Append(h.ToInt64()).Append(",\"p\":").Append(pid).Append(",\"c\":");
      Str(sb, cls.ToString());
      sb.Append(",\"r\":"); Rect(sb, r);
      sb.Append(",\"f\":\"");
      if ((ex & WS_EX_TOPMOST) != 0) sb.Append('t');
      if ((ex & WS_EX_TOOLWINDOW) != 0) sb.Append('w');
      if ((ex & WS_EX_TRANSPARENT) != 0) sb.Append('x');
      if (IsZoomed(h)) sb.Append('z');
      if ((st & WS_CAPTION) == WS_CAPTION) sb.Append('c');
      sb.Append("\"}");
      return true;
    };
    EnumWindows(ep, IntPtr.Zero);
    sb.Append("]}");
    GC.KeepAlive(mp); GC.KeepAlive(ep);
    return sb.ToString();
  }

  public static void Run(int parentPid, int intervalMs) {
    // Physical pixels on every monitor, whatever each one's scaling
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch { try { SetProcessDPIAware(); } catch { } }
    Process parent;
    try { parent = Process.GetProcessById(parentPid); } catch { return; }
    var reader = new Thread(() => { try { while (Console.In.ReadLine() != null) { } } catch { } Environment.Exit(0); });
    reader.IsBackground = true;
    reader.Start();
    string last = null;
    while (true) {
      try { if (parent.HasExited) return; } catch { return; }
      string s;
      try { s = Sample(); } catch (Exception e) { s = "{\"error\":\"" + e.GetType().Name + "\"}"; }
      if (s != last) { Console.Out.WriteLine(s); Console.Out.Flush(); last = s; }
      Thread.Sleep(Math.Max(250, intervalMs));
    }
  }
}
'@
Write-Output "ready"
[IvriFullscreen]::Run($ParentPid, $IntervalMs)
