# Records a whole page as you see it in the browser, as fast as it settles.
#
#   scroll-capture.ps1 -Hwnd <window> -OutDir <folder> [-Max 300]
#
# Leaves focus and the mouse pointer alone (Ivri's panel stays open, and no
# row lights up under the pointer): the browser window is captured where it
# is, and mouse-wheel messages are sent straight to it over the middle of the
# page. The wheel works where Page Down doesn't (a search box with the cursor
# in it, a list that scrolls inside its own box, like Chrome's password
# manager). After each scroll it waits until the picture stops changing,
# measures how far the page moved by matching the two pictures, and keeps only
# the rows that scrolled into view, so nothing is missing or repeated.
#
# Writes frame-000.png (the whole window), then page-001.png, page-002.png, ...:
# the scrolled part, joined up and cut into pieces as tall as the window.
# Prints "frames <pages>" at the end, or "error <why>".
param(
  [Parameter(Mandatory = $true)][long]$Hwnd,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [int]$Max = 300
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
if (-not ("IvriScrollShot3" -as [type])) {
. (Join-Path $PSScriptRoot "..\..\core\cached-type.ps1")
Add-CachedType -Name scrollshot3 -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
public class IvriScrollShot3 {
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("msvcrt.dll", CallingConvention = CallingConvention.Cdecl)] static extern int memcmp(byte[] a, byte[] b, UIntPtr n);
  [DllImport("msvcrt.dll", EntryPoint = "memcmp", CallingConvention = CallingConvention.Cdecl)] static extern int memcmpPtr(IntPtr a, IntPtr b, UIntPtr n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }

  public class Shot { public Bitmap Bmp; public byte[] Px; public int W, H, Stride, X, Y; }

  // Ready to capture without taking focus: a minimized window is shown again without activating it
  public static bool Prepare(IntPtr h) {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
    if (!IsWindow(h)) return false;
    if (IsIconic(h)) { ShowWindow(h, 4); Thread.Sleep(300); }   // SW_SHOWNOACTIVATE
    return true;
  }
  public static int Dpi(IntPtr h) { try { uint d = GetDpiForWindow(h); return d > 0 ? (int)d : 96; } catch { return 96; } }

  public static Shot Grab(IntPtr h) {
    RECT r, w;
    GetWindowRect(h, out w);
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) r = w;
    int fw = w.R - w.L, fh = w.B - w.T;
    var full = new Bitmap(fw, fh, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(full)) { IntPtr hdc = g.GetHdc(); PrintWindow(h, hdc, 2); g.ReleaseHdc(hdc); }
    var crop = new Rectangle(r.L - w.L, r.T - w.T, r.R - r.L, r.B - r.T);
    Bitmap bmp = full;
    if (crop.Width > 0 && crop.Height > 0 && crop.Right <= fw && crop.Bottom <= fh && (crop.Width != fw || crop.Height != fh)) {
      bmp = full.Clone(crop, PixelFormat.Format32bppArgb); full.Dispose();
    }
    var d = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    var s = new Shot { Bmp = bmp, W = bmp.Width, H = bmp.Height, Stride = d.Stride, X = r.L, Y = r.T };
    s.Px = new byte[d.Stride * bmp.Height];
    Marshal.Copy(d.Scan0, s.Px, 0, s.Px.Length);
    bmp.UnlockBits(d);
    return s;
  }
  static bool Same(Shot a, Shot b) { return a.Px.Length == b.Px.Length && memcmp(a.Px, b.Px, (UIntPtr)a.Px.Length) == 0; }

  // Grabs until two pictures in a row match (smooth scrolling has finished), or the time runs out
  public static Shot Settle(IntPtr h, int maxMs) {
    int t0 = Environment.TickCount;
    Shot last = Grab(h);
    while (Environment.TickCount - t0 < maxMs) {
      Thread.Sleep(35);
      var next = Grab(h);
      if (Same(next, last)) { last.Bmp.Dispose(); return next; }
      last.Bmp.Dispose(); last = next;
    }
    return last;
  }

  // A wheel turn sent to the window at a point in it (screen coordinates):
  // positive notches scroll down. The real pointer doesn't move.
  public static void Wheel(IntPtr h, Shot at, int x, int y, int notches) {
    int delta = -120 * notches;
    if (delta > 32767) delta = 32767; if (delta < -32768) delta = -32768;
    int sx = at.X + x, sy = at.Y + y;
    PostMessage(h, 0x020A, new IntPtr(delta << 16), new IntPtr((sy << 16) | (sx & 0xFFFF)));
  }

  // The box of pixels that differ between two pictures of the same size: the part that scrolled
  public static Rectangle Moved(Shot a, Shot b) {
    int x0 = a.W, x1 = -1, y0 = a.H, y1 = -1;
    for (int y = 0; y < a.H; y++) {
      int row = y * a.Stride;
      for (int x = 0; x < a.W; x++) {
        int i = row + x * 4;
        if (a.Px[i] != b.Px[i] || a.Px[i + 1] != b.Px[i + 1] || a.Px[i + 2] != b.Px[i + 2]) {
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    return x1 < 0 ? Rectangle.Empty : Rectangle.FromLTRB(x0, y0, x1 + 1, y1 + 1);
  }

  // How many rows the band scrolled from a to b: the smallest s where a's rows
  // y+s equal b's rows y across the band. -1 when nothing lines up.
  public static int Shift(Shot a, Shot b, Rectangle band) {
    int bytes = band.Width * 4, top = band.Top, h = band.Height;
    var ga = GCHandle.Alloc(a.Px, GCHandleType.Pinned);
    var gb = GCHandle.Alloc(b.Px, GCHandleType.Pinned);
    try {
      long pa = ga.AddrOfPinnedObject().ToInt64() + band.Left * 4, pb = gb.AddrOfPinnedObject().ToInt64() + band.Left * 4;
      for (int s = 1; s < h - 4; s++) {
        bool ok = true;
        for (int y = top; y < top + h - s; y++)
          if (memcmpPtr(new IntPtr(pa + (long)(y + s) * a.Stride), new IntPtr(pb + (long)y * b.Stride), (UIntPtr)bytes) != 0) { ok = false; break; }
        if (ok) return s;
      }
      return -1;
    } finally { ga.Free(); gb.Free(); }
  }

  // Joins the scrolled rows and cuts them into pages as tall as the window
  public class Pager {
    Bitmap page; Graphics g; int y, n, width, height; string dir;
    public int Pages { get { return n; } }
    public Pager(string dir, int width, int height) { this.dir = dir; this.width = width; this.height = height; }
    public void Add(Shot s, Rectangle rows) {
      int done = 0;
      while (done < rows.Height) {
        if (page == null) { page = new Bitmap(width, height, PixelFormat.Format32bppArgb); g = Graphics.FromImage(page); g.Clear(Color.White); y = 0; }
        int take = Math.Min(rows.Height - done, height - y);
        var src = new Rectangle(rows.Left, rows.Top + done, Math.Min(rows.Width, width), take);
        g.DrawImage(s.Bmp, new Rectangle(0, y, src.Width, take), src, GraphicsUnit.Pixel);
        y += take; done += take;
        if (y >= height) Flush();
      }
    }
    public void Flush() {
      if (page == null) return;
      g.Dispose();
      n++;
      string file = Path.Combine(dir, string.Format("page-{0:D3}.png", n));
      if (y < height) { using (var cut = page.Clone(new Rectangle(0, 0, width, Math.Max(1, y)), PixelFormat.Format32bppArgb)) cut.Save(file, ImageFormat.Png); }
      else page.Save(file, ImageFormat.Png);
      page.Dispose(); page = null;
    }
  }
}
"@
}

$h = [IntPtr]$Hwnd
if (-not [IvriScrollShot3]::Prepare($h)) { "error The browser window is gone"; exit 1 }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$shot = [IvriScrollShot3]::Grab($h)
# The wheel goes over the middle of the page, a bit below the toolbar
$mx = [int]($shot.W / 2); $my = [int]($shot.H * 0.55)
# Back to the top: big wheel-ups until nothing moves
for ($k = 0; $k -lt 10; $k++) {
  [IvriScrollShot3]::Wheel($h, $shot, $mx, $my, -250)
  $next = [IvriScrollShot3]::Settle($h, 800)
  $still = ($next.Px.Length -eq $shot.Px.Length) -and ([IvriScrollShot3]::Moved($shot, $next).IsEmpty)
  $shot.Bmp.Dispose(); $shot = $next
  if ($still) { break }
}
$shot.Bmp.Save((Join-Path $OutDir "frame-000.png"), [System.Drawing.Imaging.ImageFormat]::Png)

# Chrome's scrollbar is 15 px wide; its thumb moves by its own amount, so its
# column is left out of the match and out of the saved rows
$bar = [int][Math]::Ceiling(17 * [IvriScrollShot3]::Dpi($h) / 96)
# About 70 percent of the window per step (Chrome scrolls about 100 px per
# notch at 100 percent), so each picture overlaps the last
$notches = [Math]::Max(1, [int][Math]::Floor($shot.H * 0.7 / (100 * [IvriScrollShot3]::Dpi($h) / 96)))
$pager = $null
for ($i = 0; $i -lt $Max; $i++) {
  [IvriScrollShot3]::Wheel($h, $shot, $mx, $my, $notches)
  $next = [IvriScrollShot3]::Settle($h, 900)
  if ($next.Px.Length -ne $shot.Px.Length) { $shot.Bmp.Dispose(); $shot = $next; continue }   # the window changed size
  $band = [IvriScrollShot3]::Moved($shot, $next)
  if ($band.IsEmpty) { $next.Bmp.Dispose(); break }                    # nothing moved: the end
  if ($band.Right -ge $next.W - 2 * $bar -and $band.Width -gt 8 * $bar) {
    $band = New-Object System.Drawing.Rectangle $band.Left, $band.Top, ($next.W - $bar - $band.Left), $band.Height
  }
  $s = [IvriScrollShot3]::Shift($shot, $next, $band)
  if ($s -lt 0) { $s = $band.Height }                                   # nothing lined up: keep the whole band
  if ($pager -eq $null) { $pager = New-Object IvriScrollShot3+Pager $OutDir, $band.Width, $next.H }
  $pager.Add($next, (New-Object System.Drawing.Rectangle $band.Left, ($band.Bottom - $s), $band.Width, $s))
  $shot.Bmp.Dispose(); $shot = $next
}
$pages = 0
if ($pager -ne $null) { $pager.Flush(); $pages = $pager.Pages }
"frames $pages"
