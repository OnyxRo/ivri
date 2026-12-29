"""The ghost pointer: a second mouse and keyboard for background windows.

Windows has one real pointer and one keyboard focus, and the user keeps both.
These helpers post mouse and key messages straight into one window's message
queue (PostMessage), so a window on the second monitor gets clicks, typing,
scrolling and Enter while the real pointer stays where the user left it and
the foreground window never changes. Screenshots come from PrintWindow, which
asks the window to paint itself into a bitmap, so it works when the window is
covered or not in front.

Limits: modifier keys can't be posted (Windows reads Ctrl and Shift from the
real keyboard), so no shortcuts; games and apps that read raw input ignore
posted messages; elevated windows refuse them.
"""
import ctypes
import ctypes.wintypes as wt
import os
import struct
import subprocess
import sys
import time
import zlib

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

WM_MOUSEMOVE, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_LBUTTONDBLCLK = 0x0200, 0x0201, 0x0202, 0x0203
WM_RBUTTONDOWN, WM_RBUTTONUP, WM_MOUSEWHEEL = 0x0204, 0x0205, 0x020A
WM_KEYDOWN, WM_KEYUP, WM_CHAR = 0x0100, 0x0101, 0x0102
MK_LBUTTON, MK_RBUTTON = 0x0001, 0x0002

KEYS = {
    "enter": 0x0D, "return": 0x0D, "tab": 0x09, "escape": 0x1B, "esc": 0x1B, "space": 0x20,
    "backspace": 0x08, "delete": 0x2E, "del": 0x2E, "insert": 0x2D,
    "home": 0x24, "end": 0x23, "pageup": 0x21, "pagedown": 0x22,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
    **{f"f{i}": 0x6F + i for i in range(1, 13)},
}

# Which child window got the last click, per top-level window, so typing goes
# to the same place (a Chrome page vs. its own toolbar).
_last_target: dict[int, int] = {}

user32.GetAncestor.restype = wt.HWND

# GDI handles are pointers; without these, ctypes truncates them to int.
_V = ctypes.c_void_p
user32.GetWindowDC.restype = _V
user32.GetWindowDC.argtypes = [wt.HWND]
user32.ReleaseDC.argtypes = [wt.HWND, _V]
user32.PrintWindow.argtypes = [wt.HWND, _V, wt.UINT]
gdi32.CreateCompatibleDC.restype = _V
gdi32.CreateCompatibleDC.argtypes = [_V]
gdi32.CreateCompatibleBitmap.restype = _V
gdi32.CreateCompatibleBitmap.argtypes = [_V, ctypes.c_int, ctypes.c_int]
gdi32.SelectObject.restype = _V
gdi32.SelectObject.argtypes = [_V, _V]
gdi32.DeleteObject.argtypes = [_V]
gdi32.DeleteDC.argtypes = [_V]
gdi32.SetStretchBltMode.argtypes = [_V, ctypes.c_int]
gdi32.StretchBlt.argtypes = [_V, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, _V, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.DWORD]
gdi32.GetDIBits.argtypes = [_V, _V, wt.UINT, wt.UINT, _V, _V, wt.UINT]
user32.WindowFromPoint.restype = wt.HWND


def _rect(h):
    r = wt.RECT()
    user32.GetWindowRect(h, ctypes.byref(r))
    return r


def _class(h):
    b = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(h, b, 256)
    return b.value


def _children(h):
    out = []
    proc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)(lambda c, l: out.append(c) or True)
    user32.EnumChildWindows(h, proc, 0)
    return out


def _check(hwnd):
    if not user32.IsWindow(hwnd):
        raise ValueError(f"No window {hwnd}")
    if user32.IsIconic(hwnd):
        raise RuntimeError("The window is minimized; move_window it to the second screen first")


def _target_at(hwnd, sx, sy):
    """The deepest visible child of hwnd that contains screen point (sx, sy)."""
    best, best_area = hwnd, None
    for c in _children(hwnd):
        if not user32.IsWindowVisible(c):
            continue
        r = _rect(c)
        if r.left <= sx < r.right and r.top <= sy < r.bottom:
            area = (r.right - r.left) * (r.bottom - r.top)
            if best_area is None or area < best_area:
                best, best_area = c, area
    # Chrome draws its page in a render widget but takes toolbar input on the
    # top-level window; "Intermediate D3D Window" is paint-only.
    if _class(best) == "Intermediate D3D Window":
        best = user32.GetAncestor(best, 1) or hwnd
    return best


def _default_target(hwnd):
    t = _last_target.get(hwnd)
    if t and user32.IsWindow(t):
        return t
    for c in _children(hwnd):
        if _class(c) == "Chrome_RenderWidgetHostHWND" and user32.IsWindowVisible(c):
            return c
    return hwnd


def _lparam(x, y):
    return ((y & 0xFFFF) << 16) | (x & 0xFFFF)


def _to_client(h, sx, sy):
    p = wt.POINT(sx, sy)
    user32.ScreenToClient(h, ctypes.byref(p))
    return p.x, p.y


user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
user32.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]


class _unaware:
    """DPI-unaware coordinates on this thread (logical pixels)."""
    def __enter__(self):
        self.old = user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-1))
    def __exit__(self, *a):
        user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(self.old))


def capture(hwnd, max_width=1600):
    """PNG bytes of the window as it paints itself, the scale (screenshot
    pixel * scale = physical window pixel), and the physical size.

    Chrome paints blank into PrintWindow when the calling process is
    per-monitor DPI aware (uiautomation makes the server aware), so the
    picture is taken by a fresh, DPI-unaware Python running this file."""
    _check(hwnd)
    pr = _rect(hwnd)  # physical pixels: posted mouse messages use these
    pw = pr.right - pr.left
    run = subprocess.run([sys.executable, os.path.abspath(__file__), "capture", str(int(hwnd)), str(int(max_width or 0))],
                         capture_output=True, timeout=30, creationflags=0x08000000)  # CREATE_NO_WINDOW
    if run.returncode != 0 or not run.stdout.startswith(b"\x89PNG"):
        raise RuntimeError("Screenshot failed: " + run.stderr.decode(errors="replace")[-300:])
    png = run.stdout
    ow = struct.unpack(">I", png[16:20])[0]
    return png, pw / ow, (pw, pr.bottom - pr.top)


def _paint(hwnd, max_width):
    r = _rect(hwnd)
    w, h = r.right - r.left, r.bottom - r.top
    hdc = user32.GetWindowDC(hwnd)
    src = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    old = gdi32.SelectObject(src, bmp)
    try:
        if not user32.PrintWindow(hwnd, src, 2):  # PW_RENDERFULLCONTENT
            raise RuntimeError("The window refused to paint (PrintWindow failed)")
        scale = max(1.0, w / max_width) if max_width else 1.0
        ow, oh = max(1, int(w / scale)), max(1, int(h / scale))
        dst = gdi32.CreateCompatibleDC(hdc)
        obmp = gdi32.CreateCompatibleBitmap(hdc, ow, oh)
        oold = gdi32.SelectObject(dst, obmp)
        gdi32.SetStretchBltMode(dst, 4)  # HALFTONE
        gdi32.StretchBlt(dst, 0, 0, ow, oh, src, 0, 0, w, h, 0x00CC0020)

        class BIH(ctypes.Structure):
            _fields_ = [("size", wt.DWORD), ("w", wt.LONG), ("h", wt.LONG), ("planes", wt.WORD),
                        ("bits", wt.WORD), ("comp", wt.DWORD), ("isize", wt.DWORD), ("xp", wt.LONG),
                        ("yp", wt.LONG), ("used", wt.DWORD), ("imp", wt.DWORD)]
        bi = BIH(40, ow, -oh, 1, 32, 0, 0, 0, 0, 0, 0)
        buf = ctypes.create_string_buffer(ow * oh * 4)
        gdi32.GetDIBits(dst, obmp, 0, oh, buf, ctypes.byref(bi), 0)
        gdi32.SelectObject(dst, oold)
        gdi32.DeleteObject(obmp)
        gdi32.DeleteDC(dst)
    finally:
        gdi32.SelectObject(src, old)
        gdi32.DeleteObject(bmp)
        gdi32.DeleteDC(src)
        user32.ReleaseDC(hwnd, hdc)
    raw = bytearray(buf.raw)
    raw[0::4], raw[2::4] = raw[2::4], raw[0::4]  # BGRA -> RGBA
    raw[3::4] = b"\xff" * (len(raw) // 4)  # GDI leaves alpha at 0; make it opaque
    stride = ow * 4
    rows = b"".join(b"\0" + bytes(raw[y * stride:(y + 1) * stride]) for y in range(oh))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", ow, oh, 8, 6, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(rows, 6)) + chunk(b"IEND", b""))
    return png, ow, oh


def click(hwnd, x, y, button="left", double=False):
    """Click at (x, y) in window pixels (0, 0 = the window's top-left corner)."""
    return _click(hwnd, x, y, button, double)


def _click(hwnd, x, y, button="left", double=False):
    _check(hwnd)
    r = _rect(hwnd)
    sx, sy = r.left + int(x), r.top + int(y)
    if not (r.left <= sx < r.right and r.top <= sy < r.bottom):
        raise ValueError("That point is outside the window")
    t = _target_at(hwnd, sx, sy)
    cx, cy = _to_client(t, sx, sy)
    lp = _lparam(cx, cy)
    down, up, mk = (WM_RBUTTONDOWN, WM_RBUTTONUP, MK_RBUTTON) if button == "right" else (WM_LBUTTONDOWN, WM_LBUTTONUP, MK_LBUTTON)
    user32.PostMessageW(t, WM_MOUSEMOVE, 0, lp)
    for i in range(2 if double else 1):
        user32.PostMessageW(t, WM_LBUTTONDBLCLK if (double and i == 1 and button != "right") else down, mk, lp)
        time.sleep(0.04)
        user32.PostMessageW(t, up, 0, lp)
        time.sleep(0.04)
    _last_target[hwnd] = t
    return t


def type_text(hwnd, text):
    _check(hwnd)
    t = _default_target(hwnd)
    for ch in text:
        if ch == "\n":
            press(hwnd, "enter")
            continue
        code = ord(ch)
        if code > 0xFFFF:  # outside the BMP: send a surrogate pair
            code -= 0x10000
            for unit in (0xD800 + (code >> 10), 0xDC00 + (code & 0x3FF)):
                user32.PostMessageW(t, WM_CHAR, unit, 1)
        else:
            user32.PostMessageW(t, WM_CHAR, code, 1)
        time.sleep(0.005)
    return t


def press(hwnd, key, times=1, target=None):
    _check(hwnd)
    k = key.strip().lower()
    if "+" in k and len(k) > 1:
        raise ValueError("Shortcuts with Ctrl, Alt or Shift can't be sent in the background")
    vk = KEYS.get(k)
    if vk is None and len(k) == 1:  # a letter, digit or symbol key, unshifted
        code = user32.VkKeyScanW(ord(k))
        vk = code & 0xFF if code != -1 and not (code >> 8) & 0xFF else None
    if vk is None:
        raise ValueError(f"Unknown key {key!r}; known: {', '.join(sorted(KEYS))}")
    t = target or _default_target(hwnd)
    scan = user32.MapVirtualKeyW(vk, 0)
    ext = 1 << 24 if vk in (0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E) else 0
    for _ in range(max(1, int(times))):
        user32.PostMessageW(t, WM_KEYDOWN, vk, 1 | (scan << 16) | ext)
        time.sleep(0.03)
        user32.PostMessageW(t, WM_KEYUP, vk, 1 | (scan << 16) | ext | 0xC0000000)
        time.sleep(0.03)
    return t


def scroll(hwnd, x, y, ticks):
    """Scroll at (x, y) in window pixels; positive ticks scroll down."""
    return _scroll(hwnd, x, y, ticks)


def _scroll(hwnd, x, y, ticks):
    _check(hwnd)
    r = _rect(hwnd)
    sx, sy = r.left + int(x), r.top + int(y)
    t = _target_at(hwnd, sx, sy)
    step = -120 if ticks > 0 else 120
    for _ in range(abs(int(ticks))):
        user32.PostMessageW(t, WM_MOUSEWHEEL, (step & 0xFFFF) << 16, _lparam(sx, sy))
        time.sleep(0.05)
    return t


if __name__ == "__main__" and len(sys.argv) == 4 and sys.argv[1] == "capture":
    import msvcrt
    png, _, _ = _paint(int(sys.argv[2]), int(sys.argv[3]))
    msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    sys.stdout.buffer.write(png)
