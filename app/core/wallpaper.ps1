# Puts a window (Ivri Home) into the desktop itself, under the icons, the way
# a live wallpaper does, and passes the mouse and keyboard to it while you're
# on the desktop. Windows draws every other window in front of it.
#
# Usage: wallpaper.ps1 -Hwnd <window handle> -ParentPid <pid> -X -Y -W -H
#   X/Y/W/H: the screen area to cover, in physical pixels.
#   Prints "attached" once it's in place. stdin commands:
#     bounds X Y W H   cover a new area (screen changed)
#     desktop          show the desktop (like Win+D)
#     quit             put the window back and stop
#   Stops by itself when Ivri is gone. If Explorer restarts, it attaches again.
param(
  [Parameter(Mandatory = $true)][long]$Hwnd,
  [Parameter(Mandatory = $true)][int]$ParentPid,
  [Parameter(Mandatory = $true)][int]$X,
  [Parameter(Mandatory = $true)][int]$Y,
  [Parameter(Mandatory = $true)][int]$W,
  [Parameter(Mandatory = $true)][int]$H
)
$ErrorActionPreference = "Stop"

# C# compiled once and kept as a DLL (cached-type.ps1), so this starts quickly
. (Join-Path $PSScriptRoot "cached-type.ps1")
Add-CachedType -Name wallpaper -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class HiddenForm : Form {
  protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle = (p.ExStyle | 0x80) & ~0x40000; return p; } }
}

public class IvriWallpaper : Form {
  // A tool window never shows in Alt+Tab or the taskbar. Without this the
  // invisible helper form showed up in Alt+Tab as a blank PowerShell window.
  protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle = (p.ExStyle | 0x80) & ~0x40000; return p; } }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MSLL { public POINT pt; public uint mouseData, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KBLL { public uint vk, scan, flags, time; public IntPtr extra; }
  delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);
  delegate bool EnumProc(IntPtr h, IntPtr l);

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string c, string n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr after, string c, string n);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetLong(IntPtr h, int i);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetLong(IntPtr h, int i, IntPtr v);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern short GetKeyState(int vk);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint tid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ToUnicodeEx(uint vk, uint scan, byte[] state, StringBuilder buf, int n, uint flags, IntPtr hkl);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc p, IntPtr mod, uint tid);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int c, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern uint RegisterWindowMessage(string s);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string n);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUT { public uint size, time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUT li);
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int size, flags; public IntPtr active, focus, capture, menuOwner, moveSize, caret; public RECT rcCaret; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO gi);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr h);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
  const long WS_CHILD = 0x40000000, WS_POPUP = 0x80000000, WS_CAPTION = 0xC00000, WS_THICKFRAME = 0x40000, WS_VISIBLE = 0x10000000;
  const long WS_EX_APPWINDOW = 0x40000, WS_EX_TOOLWINDOW = 0x80, WS_EX_LAYERED = 0x80000;
  [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
  const uint SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40, SWP_FRAMECHANGED = 0x20, SWP_NOZORDER = 0x4;
  static readonly IntPtr HWND_BOTTOM = (IntPtr)1, HWND_TOP = IntPtr.Zero;

  volatile IntPtr target, progman, defView, workerw;
  IntPtr mouseHook, keyHook;
  // The hooks run on a thread of their own that never waits on anything.
  // Windows quietly drops a hook that answers slowly (the old version shared
  // a thread with Place(), which sleeps), and then typing stops working.
  Form hookHost;
  volatile int lastHookTick = Environment.TickCount;
  // Whether either hook has heard anything since they were last put back
  volatile bool heardSinceHook = true;
  bool droppedBefore;
  int lastDropNote, dropNotes;
  string lastWheelNote = "";
  long oldStyle, oldEx;
  int x, y, w, h, parentPid;
  volatile bool newShell, attached, keysToWallpaper;
  HookProc mouseProc, keyProc;
  uint taskbarCreated;
  System.Windows.Forms.Timer timer;

  public IvriWallpaper(IntPtr target, int parentPid, int x, int y, int w, int h) {
    this.target = target; this.parentPid = parentPid; this.x = x; this.y = y; this.w = w; this.h = h;
    FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; StartPosition = FormStartPosition.Manual;
    Location = new System.Drawing.Point(-32000, -32000); Size = new System.Drawing.Size(1, 1); Opacity = 0;
  }

  public static void Prepare() { SetProcessDPIAware(); }

  static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }

  // Finds where the wallpaper layer lives. Windows 11 24H2 and later keep the
  // icons (SHELLDLL_DefView) and the wallpaper (WorkerW) inside Progman; older
  // builds use a separate top-level WorkerW behind the one holding the icons.
  bool FindDesktop() {
    progman = FindWindow("Progman", null);
    if (progman == IntPtr.Zero) return false;
    IntPtr r;
    SendMessageTimeout(progman, 0x052C, (IntPtr)0xD, (IntPtr)1, 0, 1000, out r);
    SendMessageTimeout(progman, 0x052C, IntPtr.Zero, IntPtr.Zero, 0, 1000, out r);
    defView = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
    workerw = FindWindowEx(progman, IntPtr.Zero, "WorkerW", null);
    newShell = defView != IntPtr.Zero && workerw != IntPtr.Zero;
    if (newShell) return true;
    workerw = IntPtr.Zero;
    EnumWindows((top, l) => {
      if (FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero) {
        defView = FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null);
        workerw = FindWindowEx(IntPtr.Zero, top, "WorkerW", null);
      }
      return true;
    }, IntPtr.Zero);
    return workerw != IntPtr.Zero;
  }

  void Place() {
    // Progman (and the old WorkerW) span the whole virtual screen from its top left corner
    IntPtr parent = newShell ? progman : workerw;
    POINT p = new POINT { x = x, y = y };
    ScreenToClient(parent, ref p);
    // On 24H2 Home goes above the icon layer (SHELLDLL_DefView). Under it,
    // the icon layer took every touchpad scroll, touch and click first, and
    // touchpad scrolling never passes through the mouse hook, so Home only
    // scrolled after a click had given it focus. Ivri keeps the desktop
    // free of icons, so nothing is hidden by covering it.
    IntPtr after = newShell ? HWND_TOP : HWND_BOTTOM;
    SetWindowPos(target, after, p.x, p.y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
    // Chromium keeps the resize border of a normal window as an inset around
    // the page. Grow the window by that much so the page covers the area;
    // the desktop clips the extra.
    IntPtr page = FindWindowEx(target, IntPtr.Zero, "Chrome_RenderWidgetHostHWND", null);
    if (page == IntPtr.Zero) return;
    for (int i = 0; i < 20; i++) {
      RECT o, r; GetWindowRect(target, out o); GetWindowRect(page, out r);
      if (r.right > r.left) break;
      Thread.Sleep(100);
    }
    RECT outer, inner; GetWindowRect(target, out outer); GetWindowRect(page, out inner);
    int l = inner.left - outer.left, t = inner.top - outer.top, rr = outer.right - inner.right, b = outer.bottom - inner.bottom;
    if (l < 0 || t < 0 || rr < 0 || b < 0 || l + t + rr + b == 0 || l > 40 || t > 40 || rr > 40 || b > 40) return;
    SetWindowPos(target, after, p.x - l, p.y - t, w + l + rr, h + t + b, SWP_NOACTIVATE | SWP_SHOWWINDOW);
  }

  bool Attach() {
    if (!FindDesktop()) return false;
    long style = (long)GetLong(target, GWL_STYLE);
    if (!attached) {
      oldStyle = style; oldEx = (long)GetLong(target, GWL_EXSTYLE);
      // A helper before this one left it inside the desktop: remember it as a normal popup
      if ((oldStyle & WS_CHILD) != 0) oldStyle = (oldStyle & ~WS_CHILD) | WS_POPUP;
      oldEx &= ~WS_EX_LAYERED;
    }
    style = (style | WS_CHILD | WS_VISIBLE) & ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME);
    SetLong(target, GWL_STYLE, (IntPtr)style);
    long ex = (oldEx | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW;
    // 24H2's Progman has no redirection surface of its own, so a child only
    // gets composited when it's a layered window (fully opaque here)
    if (newShell) ex |= WS_EX_LAYERED;
    SetLong(target, GWL_EXSTYLE, (IntPtr)ex);
    if (newShell) SetLayeredWindowAttributes(target, 0, 255, 2);
    SetParent(target, newShell ? progman : workerw);
    Place();
    attached = true;
    return true;
  }

  void Detach() {
    if (!attached || !IsWindow(target)) return;
    attached = false;
    FollowFront();
    ShowWindow(target, 0);
    SetParent(target, IntPtr.Zero);
    SetLong(target, GWL_STYLE, (IntPtr)(oldStyle & ~WS_VISIBLE));
    SetLong(target, GWL_EXSTYLE, (IntPtr)oldEx);
    SetWindowPos(target, IntPtr.Zero, x, y, w, h, SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED);
  }

  // The pointer is "on the desktop" when the window under it is the desktop's own
  bool OnDesktop(IntPtr under) {
    if (under == IntPtr.Zero) return false;
    if (under == target || GetAncestor(under, 2) == target) return true;
    string c = Cls(under);
    if (c == "SysListView32" || c == "SHELLDLL_DefView" || c == "Progman" || c == "WorkerW") {
      IntPtr root = GetAncestor(under, 2);
      return root == progman || Cls(root) == "WorkerW" || Cls(root) == "Progman";
    }
    return false;
  }

  bool DesktopFocused() {
    IntPtr f = GetForegroundWindow();
    string c = Cls(f);
    return f == progman || c == "Progman" || c == "WorkerW" || f == target;
  }

  static IntPtr Pack(int a, int b) { return (IntPtr)(((b & 0xFFFF) << 16) | (a & 0xFFFF)); }

  int Buttons() {
    int k = 0;
    if (Down(0x01)) k |= 0x1;
    if (Down(0x02)) k |= 0x2;
    if (Down(0x04)) k |= 0x10;
    if (Down(0x10)) k |= 0x4;
    if (Down(0x11)) k |= 0x8;
    return k;
  }

  // The mouse hook itself only reads the event and queues it. Working out
  // which window is under the pointer (WindowFromPoint) can wait on Explorer
  // or Chromium, and Windows silently drops a hook that answers slowly: that
  // is what kept making the wheel need a click first. The queue's thread does
  // that lookup and posts the clicks; the hook keeps the latest answer so it
  // can decide on the spot whether a wheel belongs to Home.
  struct MouseEv { public int msg, k, x, y; public uint data; }
  readonly System.Collections.Concurrent.BlockingCollection<MouseEv> mouseQ = new System.Collections.Concurrent.BlockingCollection<MouseEv>();
  Thread mouseThread;
  volatile int seenX = int.MinValue, seenY = int.MinValue;
  volatile bool seenHome;

  IntPtr OnMouse(int code, IntPtr wp, IntPtr lp) {
    lastHookTick = Environment.TickCount;
    heardSinceHook = true;
    bool eat = false;
    if (code >= 0 && attached) {
      try {
        MSLL m = (MSLL)Marshal.PtrToStructure(lp, typeof(MSLL));
        int msg = (int)wp;
        bool wheel = msg == 0x20A || msg == 0x20E;
        // Desktop or Home under the pointer the last time it was looked up,
        // at or right next to this spot (every move and wheel refreshes it)
        if (wheel && seenHome && Math.Abs(seenX - m.pt.x) <= 24 && Math.Abs(seenY - m.pt.y) <= 24) {
          POINT wc = m.pt;
          ScreenToClient(target, ref wc);
          Emit("wheel " + (msg == 0x20E ? "h " : "v ") + (short)(m.mouseData >> 16) + " " + wc.x + " " + wc.y);
          eat = true;
        }
        if (msg == 0x200 || wheel || (msg >= 0x201 && msg <= 0x208)) {
          StartMouseThread();
          mouseQ.Add(new MouseEv { msg = msg, k = Buttons(), x = m.pt.x, y = m.pt.y, data = m.mouseData });
        }
      } catch { }
    }
    if (eat) return (IntPtr)1;
    return CallNextHookEx(mouseHook, code, wp, lp);
  }

  void StartMouseThread() {
    if (mouseThread != null) return;
    mouseThread = new Thread(() => { foreach (var e in mouseQ.GetConsumingEnumerable()) { try { OnMouseLater(e); } catch { } } });
    mouseThread.IsBackground = true;
    mouseThread.Start();
  }

  void OnMouseLater(MouseEv e) {
    // Moves pile up while this thread waits on a lookup; only the newest matters
    if (e.msg == 0x200 && mouseQ.Count > 0) return;
    POINT pt = new POINT { x = e.x, y = e.y };
    IntPtr under = WindowFromPoint(pt);
    // Over Home itself Windows may report Chromium's inner page window, whose
    // root is the desktop (Home is parented into it), so OnDesktop() misses it
    bool overHome = under != IntPtr.Zero && (under == target || IsChild(target, under));
    bool desk = OnDesktop(under);
    seenHome = overHome || desk; seenX = e.x; seenY = e.y;
    bool wheel = e.msg == 0x20A || e.msg == 0x20E;
    if (wheel) {
      string note = Cls(under) + " root " + Cls(GetAncestor(under, 2)) + " home " + overHome + " desktop " + desk;
      if (note != lastWheelNote) { lastWheelNote = note; Emit("log wheel over " + note); }
      return;
    }
    if (overHome) {
      // Windows delivers these to Home itself now; just follow the focus
      if (e.msg == 0x201) keysToWallpaper = true;
      else if (e.msg == 0x202) FocusSoon();
    } else if (desk) {
      POINT c = pt;
      ScreenToClient(target, ref c);
      IntPtr at = Pack(c.x, c.y);
      int k = e.k;
      switch (e.msg) {
        case 0x200: PostMessage(target, 0x200, (IntPtr)k, at); break;
        case 0x201: keysToWallpaper = true; PostMessage(target, 0x201, (IntPtr)(k | 0x1), at); break;
        case 0x202: PostMessage(target, 0x202, (IntPtr)(k & ~0x1), at); FocusSoon(); break;
        case 0x204: PostMessage(target, 0x204, (IntPtr)(k | 0x2), at); break;
        case 0x205: PostMessage(target, 0x205, (IntPtr)(k & ~0x2), at); break;
        case 0x207: PostMessage(target, 0x207, (IntPtr)(k | 0x10), at); break;
        case 0x208: PostMessage(target, 0x208, (IntPtr)(k & ~0x10), at); break;
      }
    } else if (e.msg == 0x201 || e.msg == 0x204) keysToWallpaper = false;
  }

  // Lines for Ivri written from a thread of their own. The hook must answer
  // at once: writing to the pipe there can stall, and Windows then drops the
  // hook, which is when scrolling stopped until you clicked.
  readonly System.Collections.Concurrent.BlockingCollection<string> outQ = new System.Collections.Concurrent.BlockingCollection<string>();
  Thread outThread;
  void Emit(string line) {
    if (outThread == null) {
      outThread = new Thread(() => { foreach (var l in outQ.GetConsumingEnumerable()) { try { Console.Out.WriteLine(l); Console.Out.Flush(); } catch { } } });
      outThread.IsBackground = true; outThread.Start();
    }
    outQ.Add(line);
  }

  static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  // Home is a child of the desktop window, so it never becomes the active
  // window and Chromium ignores keys posted to it. Instead, after a click on
  // it, the keyboard focus moves into it for real (borrowing the desktop's
  // input queue for a moment), and typing goes straight to Home.
  void FocusSoon() {
    var t = new System.Threading.Timer(_ => { try { BeginInvoke((Action)FocusHome); } catch { } });
    t.Change(80, Timeout.Infinite);
    keepTimer = t;
  }
  System.Threading.Timer keepTimer;
  string lastFocusNote = "";

  void FocusHome() {
    if (!attached || !DesktopFocused()) return;
    uint pid, tid = GetWindowThreadProcessId(progman, out pid), me = GetCurrentThreadId();
    if (tid == 0) return;
    if (AttachThreadInput(me, tid, true)) {
      SetFocus(target);
      AttachThreadInput(me, tid, false);
    }
    string note = HomeHasFocus() ? "typing goes straight to Home" : "Home couldn't take the keyboard, keys are passed along instead";
    if (note != lastFocusNote) { lastFocusNote = note; Console.Out.WriteLine("log " + note); Console.Out.Flush(); }
  }

  // Whether the desktop's keyboard focus is inside Home
  bool HomeHasFocus() {
    uint pid, tid = GetWindowThreadProcessId(progman, out pid);
    GUITHREADINFO gi = new GUITHREADINFO();
    gi.size = Marshal.SizeOf(typeof(GUITHREADINFO));
    if (tid == 0 || !GetGUIThreadInfo(tid, ref gi) || gi.focus == IntPtr.Zero) return false;
    return gi.focus == target || IsChild(target, gi.focus);
  }

  // Typing goes to the wallpaper after you click it, while the desktop has focus.
  // Letters go over as characters (WM_CHAR), worked out here from the live
  // Shift and Caps Lock state; editing keys (Backspace, Enter, arrows) go over
  // as key presses. Alt, Ctrl and Windows key combos stay with Windows.
  IntPtr OnKey(int code, IntPtr wp, IntPtr lp) {
    lastHookTick = Environment.TickCount;
    heardSinceHook = true;
    if (code >= 0 && attached && keysToWallpaper && DesktopFocused() && !HomeHasFocus()) {
      try {
        KBLL k = (KBLL)Marshal.PtrToStructure(lp, typeof(KBLL));
        int msg = (int)wp;
        uint vk = k.vk;
        bool modifier = vk == 0x10 || vk == 0x11 || vk == 0x12 || (vk >= 0xA0 && vk <= 0xA5) || vk == 0x5B || vk == 0x5C || vk == 0x14;
        bool ctrl = Down(0x11);
        bool combo = msg == 0x104 || msg == 0x105 || Down(0x12) || Down(0x5B) || Down(0x5C) || (ctrl && vk == 0x1B);
        if (!modifier && !combo && ctrl) {
          // Ctrl+key goes over as a key press; Chromium reads Ctrl from the live key state
          long cl = 1 | ((long)(k.scan & 0xFF) << 16) | ((k.flags & 1) != 0 ? (1L << 24) : 0);
          if (msg == 0x101) cl |= (1L << 30) | (1L << 31);
          PostMessage(target, (uint)msg, (IntPtr)vk, (IntPtr)cl);
          return (IntPtr)1;
        }
        if (!modifier && !combo) {
          bool up = msg == 0x101;
          long l = 1 | ((long)(k.scan & 0xFF) << 16) | ((k.flags & 1) != 0 ? (1L << 24) : 0);
          if (up) l |= (1L << 30) | (1L << 31);
          byte[] state = new byte[256];
          if (Down(0x10)) { state[0x10] = 0x80; }
          if ((GetKeyState(0x14) & 1) != 0) state[0x14] = 1;
          var sb = new StringBuilder(8);
          int n = ToUnicodeEx(vk, k.scan, state, sb, 8, 4, GetKeyboardLayout(0));
          bool printable = n == 1 && sb[0] >= 0x20 && sb[0] != 0x7F;
          if (printable) { if (!up) PostMessage(target, 0x102, (IntPtr)sb[0], (IntPtr)l); }
          else PostMessage(target, (uint)msg, (IntPtr)vk, (IntPtr)l);
          // The desktop would beep or jump to an icon, so it doesn't see these keys
          return (IntPtr)1;
        }
      } catch { }
    }
    return CallNextHookEx(keyHook, code, wp, lp);
  }

  protected override void OnLoad(EventArgs e) {
    base.OnLoad(e);
    Hide();
    taskbarCreated = RegisterWindowMessage("TaskbarCreated");
    if (!Attach()) { Console.Error.WriteLine("no desktop window found"); Environment.Exit(3); }
    mouseProc = OnMouse; keyProc = OnKey;
    var ready = new ManualResetEvent(false);
    var ht = new Thread(() => {
      hookHost = new HiddenForm { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false, Opacity = 0, Size = new System.Drawing.Size(1, 1) };
      hookHost.Load += (s2, a2) => { hookHost.Hide(); Hook(); ready.Set(); };
      Application.Run(hookHost);
    });
    ht.IsBackground = true;
    ht.SetApartmentState(ApartmentState.STA);
    ht.Start();
    ready.WaitOne(5000);
    Console.Out.WriteLine("attached " + (newShell ? "progman" : "workerw"));
    Console.Out.Flush();

    // Ivri gone or Explorer restarted
    timer = new System.Windows.Forms.Timer { Interval = 2000 };
    timer.Tick += (s, a) => {
      FollowFront();
      try { Process.GetProcessById(parentPid); } catch { Quit(); return; }
      // You used the mouse or keyboard but neither hook heard it: Windows dropped them
      LASTINPUT li = new LASTINPUT { size = 8 };
      if (GetLastInputInfo(ref li) && unchecked((int)li.time - lastHookTick) > 1000 && unchecked(Environment.TickCount - (int)li.time) > 300) {
        lastHookTick = Environment.TickCount;
        // Only hooks that were hearing input and then went quiet were dropped.
        // Input low-level hooks never see (an elevated window in front, touchpad
        // scrolling Chrome handles itself, the lock screen) looks the same, and
        // putting freshly installed hooks back again changes nothing: it only
        // repeated this note every few seconds
        if (heardSinceHook) {
          heardSinceHook = false;
          // Touchpad scrolling between clicks still trips this now and then: one note per 10 minutes
          if (!droppedBefore || unchecked(Environment.TickCount - lastDropNote) > 600000) {
            Console.Out.WriteLine("log hooks were dropped, putting them back" + (dropNotes > 0 ? " (" + dropNotes + " more times since the last note)" : ""));
            Console.Out.Flush();
            droppedBefore = true; lastDropNote = Environment.TickCount; dropNotes = 0;
          } else dropNotes++;
          try { hookHost.BeginInvoke((Action)Hook); } catch { }
        }
      }
      if (!IsWindow(target)) { Quit(); return; }
      // Explorer can bring its icon layer back in front of Home (a desktop refresh)
      if (newShell && attached && GetWindow(target, 3) != IntPtr.Zero) SetWindowPos(target, HWND_TOP, 0, 0, 0, 0, 0x1 | 0x2 | SWP_NOACTIVATE);
      IntPtr pm = FindWindow("Progman", null);
      if (pm != IntPtr.Zero && (pm != progman || GetParent(target) == IntPtr.Zero)) Attach();
    };
    timer.Start();

    var t = new Thread(() => {
      string line;
      try {
        while ((line = Console.In.ReadLine()) != null) {
          string cmd = line.Trim();
          if (cmd == "quit") break;
          BeginInvoke((Action)(() => Command(cmd)));
        }
      } catch { }
      try { BeginInvoke((Action)Quit); } catch { }
    });
    t.IsBackground = true;
    t.Start();
  }

  // (Re)installs both hooks on the hook thread: the new ones first, then the old
  // ones go, all in one step so no key is handled twice or missed
  void Hook() {
    IntPtr mod = GetModuleHandle(null);
    IntPtr m2 = SetWindowsHookEx(14, mouseProc, mod, 0), k2 = SetWindowsHookEx(13, keyProc, mod, 0);
    IntPtr m1 = mouseHook, k1 = keyHook;
    mouseHook = m2; keyHook = k2;
    if (m1 != IntPtr.Zero) UnhookWindowsHookEx(m1);
    if (k1 != IntPtr.Zero) UnhookWindowsHookEx(k1);
  }

  void Unhook() {
    if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
    if (keyHook != IntPtr.Zero) UnhookWindowsHookEx(keyHook);
    mouseHook = keyHook = IntPtr.Zero;
  }

  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);

  // Every window Alt+Tab would list, except always-on-top ones (Ivri's rail,
  // a dictation app's pill), goes down to the taskbar without taking the focus
  int MinimizeApps() {
    int n = 0;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || IsIconic(h) || h == target) return true;
      long ex = (long)GetLong(h, GWL_EXSTYLE);
      if ((ex & 0x8) != 0) return true; // topmost
      if ((ex & WS_EX_TOOLWINDOW) != 0 && (ex & WS_EX_APPWINDOW) == 0) return true;
      if (GetWindow(h, 4) != IntPtr.Zero && (ex & WS_EX_APPWINDOW) == 0) return true; // owned popup
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      string c = Cls(h);
      if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return true;
      ShowWindowAsync(h, 7); // SW_SHOWMINNOACTIVE
      n++;
      return true;
    }, IntPtr.Zero);
    return n;
  }

  // Makes the desktop the active window, borrowing the current one's input
  // queue so Windows allows it
  bool FocusDesktop() {
    IntPtr fg = GetForegroundWindow();
    uint pid, ftid = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out pid), me = GetCurrentThreadId();
    bool joined = ftid != 0 && ftid != me && AttachThreadInput(me, ftid, true);
    SetForegroundWindow(progman);
    if (joined) AttachThreadInput(me, ftid, false);
    for (int i = 0; i < 10 && !DesktopFocused(); i++) Thread.Sleep(30);
    return DesktopFocused();
  }

  // The "Ivri Home" stand-in (home-tab.js) is what Alt+Tab lists for Home. The
  // desktop itself is never in that list, so with Home in front the stand-in,
  // used last, came first and the first Alt+Tab went to Home again. It's off
  // the list while Home is in front, and back when anything else is.
  IntPtr standIn = IntPtr.Zero;
  bool standInHidden;
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr h, int obj, int child, uint thread, uint time);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc p, uint pid, uint tid, uint flags);
  WinEventProc frontProc;

  void FollowFront() {
    if (standIn == IntPtr.Zero || !IsWindow(standIn)) return;
    if (attached && DesktopFocused()) {
      if (standInHidden) return;
      ShowWindowAsync(standIn, 7); // minimized first, so it comes back minimized
      ShowWindowAsync(standIn, 0);
      standInHidden = true;
    } else if (standInHidden) {
      // Not while Alt+Tab is up, or it would join the list being picked from
      string c = Cls(GetForegroundWindow());
      if (attached && (Down(0x12) || c == "" || c == "XamlExplorerHostIslandWindow" || c == "ForegroundStaging" || c == "MultitaskingViewFrame")) return;
      ShowWindowAsync(standIn, 7);
      standInHidden = false;
    }
  }

  void Command(string cmd) {
    string[] p = cmd.Split(' ');
    if (p[0] == "tab" && p.Length == 2) {
      standIn = (IntPtr)long.Parse(p[1]); standInHidden = false;
      if (frontProc == null) {
        frontProc = (hk, ev, fh, o, ch, th, t) => { try { FollowFront(); } catch { } };
        SetWinEventHook(3, 3, IntPtr.Zero, frontProc, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND
      }
      FollowFront();
      return;
    }
    if (p[0] == "bounds" && p.Length == 5) {
      x = int.Parse(p[1]); y = int.Parse(p[2]); w = int.Parse(p[3]); h = int.Parse(p[4]);
      if (attached) Place();
    } else if (p[0] == "desktop") {
      // Minimizes the app windows itself (Explorer's Show Desktop toggles,
      // and on 11 it hides windows without minimizing them, which confused
      // the Alt+Tab stand-in), then gives the desktop the focus
      int n = MinimizeApps();
      bool fg = FocusDesktop();
      Console.Out.WriteLine("log showed Home: minimized " + n + " windows, desktop " + (fg ? "has focus" : "did not get focus")); Console.Out.Flush();
      FollowFront();
      // Arriving from Alt+Tab or the taskbar: typing should land in Home without a click first
      keysToWallpaper = true;
      var ft = new System.Threading.Timer(_ => { try { BeginInvoke((Action)FocusHome); } catch { } });
      ft.Change(300, Timeout.Infinite);
      keepTimer = ft;
    }
  }

  protected override void WndProc(ref Message m) {
    if (taskbarCreated != 0 && m.Msg == (int)taskbarCreated) {
      BeginInvoke((Action)(() => { Thread.Sleep(1500); Attach(); }));
    }
    base.WndProc(ref m);
  }

  bool quitting;
  void Quit() {
    if (quitting) return;
    quitting = true;
    if (timer != null) timer.Stop();
    try { if (hookHost != null) hookHost.Invoke((Action)(() => { Unhook(); Application.ExitThread(); })); } catch { }
    try { Detach(); } catch { }
    Application.Exit();
  }
}
'@

[IvriWallpaper]::Prepare()
[System.Windows.Forms.Application]::Run((New-Object IvriWallpaper ([IntPtr]$Hwnd), $ParentPid, $X, $Y, $W, $H))
