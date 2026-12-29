# Reserves a strip on the left of the screen while a panel is open, the way a
# docked taskbar does (a Windows app bar). Started once by Ivri and kept
# running, so docking can begin right away; Ivri sends commands on stdin:
#
#   on <left> <top> <bottom> <right> <width> <delayMs> <durMs> <sentMs>
#   off <durMs> <sentMs>
#   quit
#
# All sizes in physical pixels for one monitor. "on" waits <delayMs>, slides
# the windows in the way over to the strip's edge over <durMs> (in step with
# Ask sliding out), then registers the strip and prints "docked". "on" while
# docked resizes the strip (another panel replaced the open one): windows at
# its edge slide to the new edge, then it prints "docked" again. "off"
# slides them back and releases it, printing "released". Windows you moved
# yourself in the meantime stay where you put them. Prints "ready" when it
# can take commands. Releases everything when stdin closes or the parent
# process (Ivri) is gone, so a crash never leaves the screen squeezed.
param(
  [Parameter(Mandatory = $true)][int]$ParentPid
)
$ErrorActionPreference = "Stop"

# C# compiled once and kept as a DLL (cached-type.ps1), so this starts quickly
. (Join-Path $PSScriptRoot "cached-type.ps1")
Add-CachedType -Name dock -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class IvriDock : Form {
  // A tool window never shows in Alt+Tab or the taskbar. Without this the
  // invisible helper form showed up in Alt+Tab as a blank PowerShell window.
  protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle = (p.ExStyle | 0x80) & ~0x40000; return p; } }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct APPBARDATA {
    public int cbSize; public IntPtr hWnd; public uint uCallbackMessage; public uint uEdge; public RECT rc; public IntPtr lParam;
  }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("shell32.dll")] static extern UIntPtr SHAppBarMessage(uint msg, ref APPBARDATA d);
  [DllImport("user32.dll")] static extern uint RegisterWindowMessage(string s);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetFrame(IntPtr h, int attr, out RECT v, int size);
  [DllImport("dwmapi.dll")] static extern int DwmFlush();

  const uint ABM_NEW = 0, ABM_REMOVE = 1, ABM_QUERYPOS = 2, ABM_SETPOS = 3, ABE_LEFT = 0;
  const uint SWP_NOSIZE = 0x1, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_NOSENDCHANGING = 0x400, SWP_ASYNC = 0x4000;
  static readonly string[] SKIP_CLASSES = { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow" };

  int left, top, bottom, right, width, parentPid;
  bool registered;
  APPBARDATA abd;
  class Moved { public IntPtr h; public RECT was; public RECT now; }
  readonly List<Moved> moved = new List<Moved>();

  public IvriDock(int parentPid) {
    this.parentPid = parentPid;
    FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; StartPosition = FormStartPosition.Manual;
    Location = new System.Drawing.Point(-32000, -32000); Size = new System.Drawing.Size(1, 1); Opacity = 0;
  }

  public static void Prepare() { SetProcessDPIAware(); }

  static void Say(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }
  static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }

  protected override void OnLoad(EventArgs e) {
    base.OnLoad(e);
    Hide();
    abd = new APPBARDATA();
    abd.cbSize = Marshal.SizeOf(typeof(APPBARDATA));
    abd.hWnd = Handle;
    abd.uCallbackMessage = RegisterWindowMessage("IvriDockMessage");

    // Commands from Ivri, run one at a time on this window's thread
    var reader = new Thread(() => {
      try {
        string line;
        while ((line = Console.In.ReadLine()) != null) {
          var cmd = line.Trim();
          while (cmd.Length > 0 && cmd[0] > 127) cmd = cmd.Substring(1); // a byte-order mark, in whatever code page
          if (cmd == "quit") break;
          if (cmd.Length == 0) continue;
          try { BeginInvoke(new Action(() => Run(cmd))); } catch { }
        }
      } catch { }
      try { BeginInvoke(new Action(Close)); } catch { }
    });
    reader.IsBackground = true; reader.Start();
    var watch = new System.Windows.Forms.Timer();
    watch.Interval = 1000;
    watch.Tick += (s, a) => { try { Process.GetProcessById(parentPid); } catch { Close(); } };
    watch.Start();
    Say("ready");
  }

  void Run(string cmd) {
    try {
      var a = cmd.Split(' ');
      if (a[0] == "on" && a.Length >= 9) {
        long sent = long.Parse(a[8]);
        int delay = int.Parse(a[6]), dur = int.Parse(a[7]);
        // Asked a while ago (the helper was still starting): no slide, just dock
        long late = Now() - sent;
        if (late > 800) { delay = 0; dur = 0; } else delay = (int)Math.Max(0, delay - late);
        DoDock(int.Parse(a[1]), int.Parse(a[2]), int.Parse(a[3]), int.Parse(a[4]), int.Parse(a[5]), delay, dur);
      } else if (a[0] == "off" && a.Length >= 3) {
        long sent = long.Parse(a[2]);
        int dur = int.Parse(a[1]);
        if (Now() - sent > 800) dur = 0;
        Undock(dur);
      }
    } catch (Exception ex) { Console.Error.WriteLine("command failed: " + cmd + ": " + ex.Message); }
  }

  bool Skip(IntPtr h, uint self) {
    if (!IsWindowVisible(h) || IsIconic(h)) return true;
    if (GetWindow(h, 4) != IntPtr.Zero) return true;               // owned popups move with their owner
    if ((GetWindowLong(h, -20) & 0x80) != 0) return true;           // tool windows
    int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
    uint pid; GetWindowThreadProcessId(h, out pid);
    if (pid == self || pid == (uint)parentPid) return true;
    var cls = new StringBuilder(256); GetClassName(h, cls, 256);
    return Array.IndexOf(SKIP_CLASSES, cls.ToString()) >= 0;
  }

  // Windows 11 windows have invisible resize borders, so GetWindowRect is
  // wider than what you see. How far the visible frame sits inside it on the
  // left and right, so the visible edge lands right at the strip.
  static void FrameInsets(IntPtr h, RECT r, out int l, out int rr) {
    l = 0; rr = 0;
    RECT v;
    if (DwmGetFrame(h, 9, out v, Marshal.SizeOf(typeof(RECT))) != 0) return; // DWMWA_EXTENDED_FRAME_BOUNDS
    l = Math.Max(0, Math.Min(32, v.left - r.left));
    rr = Math.Max(0, Math.Min(32, r.right - v.right));
  }

  // The same curve as Ask's slide: cubic-bezier(.4,0,.2,1), an even ease in and out
  static double Ease(double t) {
    const double x1 = .4, y1 = 0, x2 = .2, y2 = 1;
    double lo = 0, hi = 1, u = t;
    for (int i = 0; i < 24; i++) {
      u = (lo + hi) / 2;
      double x = 3 * (1 - u) * (1 - u) * u * x1 + 3 * (1 - u) * u * u * x2 + u * u * u;
      if (x < t) lo = u; else hi = u;
    }
    return 3 * (1 - u) * (1 - u) * u * y1 + 3 * (1 - u) * u * u * y2 + u * u * u;
  }

  // A window's rect going from a to b. Only the edges that need to move do,
  // so with Chrome the right side and the top and bottom stay still.
  class Slide { public IntPtr h; public RECT a, b; public bool zoomed; }

  static int Lerp(int a, int b, double k) { return (int)Math.Round(a + (b - a) * k); }

  static void Place(Slide s, double k, bool async) {
    int l = Lerp(s.a.left, s.b.left, k), t = Lerp(s.a.top, s.b.top, k), r = Lerp(s.a.right, s.b.right, k), btm = Lerp(s.a.bottom, s.b.bottom, k);
    SetWindowPos(s.h, IntPtr.Zero, l, t, r - l, btm - t, SWP_NOZORDER | SWP_NOACTIVATE | (async ? SWP_ASYNC : 0));
  }

  // Moves each window along its slide over dur ms. `tick` runs on every pass
  // with the eased progress (the overlay fix, the strip's own width on close).
  void Animate(List<Slide> list, int dur, Action<double> tick = null) {
    if (dur > 0 && (list.Count > 0 || tick != null)) {
      var sw = Stopwatch.StartNew();
      long lastFrame = -1;
      while (true) {
        double t = Math.Min(1.0, sw.ElapsedMilliseconds / (double)dur);
        if (t >= 1.0) break;
        double k = Ease(t);
        long frame = sw.ElapsedMilliseconds / 8;
        if (frame != lastFrame) { lastFrame = frame; foreach (var s in list) Place(s, k, true); }
        if (tick != null) tick(k);
        FixOverlay();
        Thread.Sleep(1);
      }
    }
    if (tick != null) tick(1);
    foreach (var s in list) Place(s, 1, false);
  }

  static RECT Rect(int l, int t, int r, int b) { var x = new RECT(); x.left = l; x.top = t; x.right = r; x.bottom = b; return x; }

  void DoDock(int l, int t, int b, int r, int w, int delay, int dur) {
    if (registered) {
      if (w == width || l != left || t != top) { Say("docked already"); return; }
      if (delay > 0) Thread.Sleep(delay);
      ResizeStrip(w, dur);
      return;
    }
    left = l; top = t; bottom = b; right = r; width = w;
    moved.Clear();
    if (delay > 0) Thread.Sleep(delay);
    uint self = (uint)Process.GetCurrentProcess().Id;
    int edge = left + width;
    var slides = new List<Slide>();
    EnumWindows((h, x) => {
      if (Skip(h, self)) return true;
      RECT rc; if (!GetWindowRect(h, out rc)) return true;
      if (rc.left >= edge || rc.right <= left || rc.bottom <= top || rc.top >= bottom) return true;
      int il, ir; FrameInsets(h, rc, out il, out ir);
      int nx = edge - il;
      bool z = IsZoomed(h);
      // Right edge stays where it is (pulled in to the screen's edge if it ran past)
      int nr = z ? rc.right : Math.Min(rc.right, right + ir);
      if (!z && nr - nx < 200) return true;
      var s = new Slide { h = h, a = rc, b = Rect(nx, rc.top, nr, rc.bottom), zoomed = z };
      slides.Add(s);
      if (!z) moved.Add(new Moved { h = h, was = rc, now = s.b });
      return true;
    }, IntPtr.Zero);

    FindOverlays();
    Animate(slides, dur);

    SHAppBarMessage(ABM_NEW, ref abd);
    registered = true;
    abd.uEdge = ABE_LEFT;
    abd.rc.left = left; abd.rc.top = top; abd.rc.bottom = bottom; abd.rc.right = left + width;
    SHAppBarMessage(ABM_QUERYPOS, ref abd);
    abd.rc.right = abd.rc.left + width;
    traceClock = Stopwatch.StartNew();
    SHAppBarMessage(ABM_SETPOS, ref abd);
    trace.Append(" setpos " + traceClock.ElapsedMilliseconds + "ms;");
    FixOverlay();
    foreach (var m in moved) { RECT now; if (GetWindowRect(m.h, out now)) m.now = now; }
    Say("docked " + abd.rc.left + " " + abd.rc.right);
    Hold(slides, 600);
    SayTrace("dock");
  }

  // Docked already, at another width: the windows Ivri moved follow the edge
  // (back toward where they were when it narrows), windows the wider strip
  // now covers move out of it, and maximized ones refit with the strip.
  void ResizeStrip(int w, int dur) {
    uint self = (uint)Process.GetCurrentProcess().Id;
    int edge = left + w;
    bool wider = w > width;
    var slides = new List<Slide>();
    var seen = new HashSet<IntPtr>();
    foreach (var m in moved) {
      RECT r;
      if (!GetWindowRect(m.h, out r) || IsIconic(m.h) || IsZoomed(m.h)) continue;
      // Only if it's still where we put it
      if (Math.Abs(r.left - m.now.left) > 12 || Math.Abs(r.top - m.now.top) > 12 || Math.Abs(r.right - m.now.right) > 12) continue;
      seen.Add(m.h);
      int il, ir; FrameInsets(m.h, r, out il, out ir);
      // Never further left than it was before docking
      int nx = Math.Max(edge - il, m.was.left);
      if (nx == r.left || r.right - nx < 200) continue;
      var s = new Slide { h = m.h, a = r, b = Rect(nx, r.top, r.right, r.bottom) };
      slides.Add(s);
      m.now = s.b;
    }
    bool anyZoomed = false;
    EnumWindows((h, x) => {
      if (Skip(h, self) || seen.Contains(h)) return true;
      RECT rc; if (!GetWindowRect(h, out rc)) return true;
      bool z = IsZoomed(h);
      if (z) { if (rc.left < right && rc.right > left && rc.bottom > top && rc.top < bottom) anyZoomed = true; }
      if (!wider || rc.left >= edge || rc.right <= left || rc.bottom <= top || rc.top >= bottom) return true;
      int il, ir; FrameInsets(h, rc, out il, out ir);
      int nx = edge - il;
      int nr = z ? rc.right : Math.Min(rc.right, right + ir);
      if (!z && nr - nx < 200) return true;
      var s = new Slide { h = h, a = rc, b = Rect(nx, rc.top, nr, rc.bottom), zoomed = z };
      slides.Add(s);
      if (!z) moved.Add(new Moved { h = h, was = rc, now = s.b });
      return true;
    }, IntPtr.Zero);

    FindOverlays();
    traceClock = Stopwatch.StartNew();
    int from = width;
    // Narrowing with maximized windows: the strip itself narrows step by step
    // so Windows refits them in step with the others
    long lastStep = -100; int lastW = from;
    Action<double> narrow = null;
    if (!wider && anyZoomed && dur > 0) narrow = (k) => {
      long now = traceClock.ElapsedMilliseconds;
      int sw = (int)Math.Round(from + (w - from) * k);
      if (k < 1 && (now - lastStep < 24 || sw == lastW)) return;
      lastStep = now; lastW = sw;
      abd.rc.left = left; abd.rc.right = left + sw;
      SHAppBarMessage(ABM_SETPOS, ref abd);
      FixOverlay();
    };
    Animate(slides, dur, narrow);
    width = w;
    abd.rc.left = left; abd.rc.top = top; abd.rc.bottom = bottom; abd.rc.right = left + width;
    SHAppBarMessage(ABM_SETPOS, ref abd);
    FixOverlay();
    foreach (var m in moved) { if (!slides.Exists(x => x.h == m.h)) continue; RECT now; if (GetWindowRect(m.h, out now)) m.now = now; }
    Say("docked " + abd.rc.left + " " + abd.rc.right);
    Hold(slides, 400);
    SayTrace("resize");
  }

  // Ivri's overlay covers the whole screen, strip included, and belongs at
  // the screen's left edge. Whenever the work area changes, Chromium shoves
  // it inside the new work area (310px right), so it's put straight back.
  // SWP_NOSENDCHANGING skips Chromium's own adjustment of our move.
  readonly List<IntPtr> overlays = new List<IntPtr>();
  readonly StringBuilder trace = new StringBuilder();
  Stopwatch traceClock;
  void FindOverlays() {
    overlays.Clear();
    int full = right - left;
    EnumWindows((h, x) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != (uint)parentPid || !IsWindowVisible(h)) return true;
      RECT rc; if (!GetWindowRect(h, out rc)) return true;
      if (rc.right - rc.left >= full - 2) overlays.Add(h);
      return true;
    }, IntPtr.Zero);
  }
  void FixOverlay() {
    foreach (var h in overlays) {
      RECT rc; if (!GetWindowRect(h, out rc) || rc.left == left) continue;
      long at = traceClock != null ? traceClock.ElapsedMilliseconds : -1;
      SetWindowPos(h, IntPtr.Zero, left, rc.top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOSENDCHANGING);
      RECT now; GetWindowRect(h, out now);
      if (trace.Length < 600) trace.Append(" " + at + "ms:" + rc.left + ">" + now.left);
    }
  }
  void Hold(List<Slide> slides, int ms) {
    var sw = Stopwatch.StartNew();
    while (sw.ElapsedMilliseconds < ms) {
      FixOverlay();
      foreach (var s in slides) {
        if (s.zoomed || IsZoomed(s.h)) continue;
        RECT rc; if (!GetWindowRect(s.h, out rc)) continue;
        if (Math.Abs(rc.left - s.b.left) + Math.Abs(rc.top - s.b.top) + Math.Abs(rc.right - s.b.right) + Math.Abs(rc.bottom - s.b.bottom) > 0) Place(s, 1, false);
      }
      Thread.Sleep(1);
    }
  }
  void SayTrace(string what) {
    Say("trace " + what + (trace.Length > 0 ? trace.ToString() : " overlay never moved"));
    trace.Clear(); traceClock = null;
  }

  void Undock(int dur) {
    if (!registered) { Say("released none"); return; }
    uint self = (uint)Process.GetCurrentProcess().Id;
    var slides = new List<Slide>();
    foreach (var m in moved) {
      RECT r;
      if (!GetWindowRect(m.h, out r) || IsIconic(m.h) || IsZoomed(m.h)) continue;
      // Only if it's still where we put it
      // (a few pixels of slack: Windows nudges windows itself when the work area changes)
      if (Math.Abs(r.left - m.now.left) > 12 || Math.Abs(r.top - m.now.top) > 12 || Math.Abs(r.right - m.now.right) > 12) continue;
      slides.Add(new Slide { h = m.h, a = r, b = m.was });
    }
    // Maximized windows can't be moved into the strip while it exists, so the
    // strip itself narrows step by step and Windows re-fits them each time
    bool anyZoomed = false;
    EnumWindows((h, x) => {
      if (Skip(h, self) || !IsZoomed(h)) return true;
      RECT rc; if (!GetWindowRect(h, out rc)) return true;
      if (rc.left < right && rc.right > left && rc.bottom > top && rc.top < bottom) anyZoomed = true;
      return true;
    }, IntPtr.Zero);
    FindOverlays();
    traceClock = Stopwatch.StartNew();
    long lastStep = -100; int lastW = width, steps = 0;
    Action<double> narrow = null;
    if (anyZoomed && dur > 0) narrow = (k) => {
      long now = traceClock.ElapsedMilliseconds;
      int w = (int)Math.Round(width * (1 - k));
      if (k < 1 && (now - lastStep < 24 || w == lastW)) return;
      if (w < 2) return; // the last step is the release
      lastStep = now; lastW = w; steps++;
      abd.rc.left = left; abd.rc.right = left + w;
      SHAppBarMessage(ABM_SETPOS, ref abd);
      FixOverlay();
    };
    Animate(slides, dur, narrow);
    SHAppBarMessage(ABM_REMOVE, ref abd);
    FixOverlay();
    registered = false;
    moved.Clear();
    Say("released");
    trace.Append(" steps " + steps + " in " + traceClock.ElapsedMilliseconds + "ms;");
    Hold(new List<Slide>(), 200);
    SayTrace("undock");
  }

  protected override void OnFormClosing(FormClosingEventArgs e) {
    if (registered) Undock(0);
    base.OnFormClosing(e);
  }
}
'@

[IvriDock]::Prepare()
[System.Windows.Forms.Application]::Run((New-Object IvriDock $ParentPid))
