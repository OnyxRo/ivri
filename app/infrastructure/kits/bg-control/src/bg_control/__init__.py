"""Background screen control for Claude Code.

Drives Windows apps through UI Automation patterns (Invoke, Toggle, Value,
SelectionItem, ExpandCollapse) instead of the mouse and keyboard, so the
user can keep working or watching something while it runs:

- it never moves the pointer or uses the real keyboard; clicks, typing and
  scrolling are posted straight into one window (the ghost pointer, ghost.py),
  and screenshots come from the window painting itself;
- it never leaves a window in front; windows it opens are placed on the
  second monitor, and when Chrome grabs focus (opening a window, focusing the
  address bar) the window that had it gets it back right away.

All UI Automation work happens on one worker thread, because the COM objects
it caches belong to the thread that created them.
"""
import ctypes
import ctypes.wintypes as wt
import os
import shutil
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import uiautomation as auto
from mcp.server.mcpserver import MCPServer

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="uia")
_local = threading.local()
_cache: dict[str, auto.Control] = {}  # element id -> control, from the last tree() or find()
_counter = [0]


def _uia(fn, *args, **kwargs):
    """Run fn on the UI Automation thread."""
    def call():
        if not getattr(_local, "init", None):
            _local.init = auto.UIAutomationInitializerInThread()
        return fn(*args, **kwargs)
    return _pool.submit(call).result(timeout=120)


# ---------- monitors and windows (plain Win32, no activation) ----------

def _monitors():
    out = []
    MonitorEnumProc = ctypes.WINFUNCTYPE(ctypes.c_int, wt.HMONITOR, wt.HDC, ctypes.POINTER(wt.RECT), wt.LPARAM)

    class MONITORINFO(ctypes.Structure):
        _fields_ = [("cbSize", wt.DWORD), ("rcMonitor", wt.RECT), ("rcWork", wt.RECT), ("dwFlags", wt.DWORD)]

    def cb(hmon, hdc, rect, lp):
        mi = MONITORINFO(); mi.cbSize = ctypes.sizeof(MONITORINFO)
        user32.GetMonitorInfoW(hmon, ctypes.byref(mi))
        w = mi.rcWork
        out.append({"primary": bool(mi.dwFlags & 1), "x": w.left, "y": w.top, "width": w.right - w.left, "height": w.bottom - w.top})
        return 1
    user32.EnumDisplayMonitors(None, None, MonitorEnumProc(cb), 0)
    return out


def _work_area():
    """The second monitor's work area, or the primary one if there is only one."""
    mons = _monitors()
    other = [m for m in mons if not m["primary"]]
    return (other or mons)[0]


def _title(hwnd):
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def _class(hwnd):
    buf = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(hwnd, buf, 256)
    return buf.value


def _top_windows():
    res = []
    EnumProc = ctypes.WINFUNCTYPE(ctypes.c_int, wt.HWND, wt.LPARAM)

    def cb(hwnd, lp):
        if user32.IsWindowVisible(hwnd) and user32.GetWindowTextLengthW(hwnd) > 0:
            res.append(hwnd)
        return 1
    user32.EnumWindows(EnumProc(cb), 0)
    return res


def _restore_focus(hwnd):
    """Give focus back to hwnd without any input events (AttachThreadInput)."""
    if not hwnd or user32.GetForegroundWindow() == hwnd:
        return True
    fg = user32.GetForegroundWindow()
    cur = kernel32.GetCurrentThreadId()
    fg_thread = user32.GetWindowThreadProcessId(fg, None)
    tgt_thread = user32.GetWindowThreadProcessId(hwnd, None)
    for t in {fg_thread, tgt_thread}:
        if t and t != cur:
            user32.AttachThreadInput(cur, t, True)
    try:
        user32.SetForegroundWindow(hwnd)
    finally:
        for t in {fg_thread, tgt_thread}:
            if t and t != cur:
                user32.AttachThreadInput(cur, t, False)
    return user32.GetForegroundWindow() == hwnd


SWP_NOACTIVATE, SWP_NOZORDER = 0x0010, 0x0004


def _place_on_second(hwnd):
    a = _work_area()
    user32.ShowWindow(hwnd, 4)  # SW_SHOWNOACTIVATE (also un-maximizes so the move sticks)
    user32.SetWindowPos(hwnd, None, a["x"] + 10, a["y"] + 10, a["width"] - 20, a["height"] - 20, SWP_NOACTIVATE | SWP_NOZORDER)


GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_TRANSPARENT, WS_EX_NOACTIVATE = -20, 0x80000, 0x20, 0x8000000


def _ghost(hwnd, on=True):
    """Make a window invisible (alpha 1 of 255), click-through and topmost, so Chrome keeps painting it while the
    user works straight through it. on=False puts it back to normal."""
    user32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT]
    ex = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
    if on:
        user32.ShowWindow(hwnd, 4)
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE)
    else:
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex & ~(WS_EX_TRANSPARENT | WS_EX_NOACTIVATE))
    user32.SetLayeredWindowAttributes(hwnd, 0, 1 if on else 255, 2)
    user32.SetWindowPos(hwnd, -1 if on else -2, 0, 0, 0, 0, 0x0001 | 0x0002 | SWP_NOACTIVATE)


class _RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


def _rect(hwnd):
    r = _RECT(); user32.GetWindowRect(hwnd, ctypes.byref(r))
    return r


def _monitor_index(hwnd):
    """Index into _monitors() of the monitor holding most of the window."""
    r = _rect(hwnd)
    cx, cy = (r.left + r.right) // 2, (r.top + r.bottom) // 2
    mons = _monitors()
    for i, m in enumerate(mons):
        if m["x"] <= cx < m["x"] + m["width"] and m["y"] <= cy < m["y"] + m["height"] + 60:
            return i
    return next(i for i, m in enumerate(mons) if m["primary"])


def _target(hwnd, screen):
    mons = _monitors()
    prim = next(m for m in mons if m["primary"])
    sec = [m for m in mons if not m["primary"]]
    screen = (screen or "other").lower()
    if screen in ("primary", "main", "laptop", "1"):
        return prim
    if screen in ("second", "secondary", "external", "2"):
        return sec[0] if sec else prim
    cur = mons[_monitor_index(hwnd)]  # "other"
    return (sec[0] if sec else prim) if cur["primary"] else prim


def _is_fullscreen(hwnd):
    """Video or F11 fullscreen: the window covers its whole monitor, taskbar included."""
    r = _rect(hwnd)
    MONITOR_DEFAULTTONEAREST = 2
    hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)

    class MI(ctypes.Structure):
        _fields_ = [("cbSize", wt.DWORD), ("rcMonitor", _RECT), ("rcWork", _RECT), ("dwFlags", wt.DWORD)]
    mi = MI(); mi.cbSize = ctypes.sizeof(MI)
    user32.GetMonitorInfoW(hmon, ctypes.byref(mi))
    m = mi.rcMonitor
    return r.left <= m.left and r.top <= m.top and r.right >= m.right and r.bottom >= m.bottom and not user32.IsZoomed(hwnd)


def _move(hwnd, screen="other"):
    """Move a window to another monitor without activating it. Maximized or minimized windows
    fill the new screen's work area; others keep their relative size and position."""
    dest = _target(hwnd, screen)
    mons = _monitors()
    cur = mons[_monitor_index(hwnd)]
    if cur == dest:
        return False
    r = _rect(hwnd)
    big = user32.IsZoomed(hwnd) or user32.IsIconic(hwnd)
    if big:
        x, y, w, h = dest["x"], dest["y"], dest["width"], dest["height"]
        user32.ShowWindow(hwnd, 4)  # SW_SHOWNOACTIVATE: un-maximize so the move sticks
    else:
        sx, sy = dest["width"] / cur["width"], dest["height"] / cur["height"]
        w = min(dest["width"], int((r.right - r.left) * sx))
        h = min(dest["height"], int((r.bottom - r.top) * sy))
        x = dest["x"] + min(max(0, int((r.left - cur["x"]) * sx)), dest["width"] - w)
        y = dest["y"] + min(max(0, int((r.top - cur["y"]) * sy)), dest["height"] - h)
    user32.SetWindowPos(hwnd, None, x, y, w, h, SWP_NOACTIVATE | SWP_NOZORDER)
    return True


def _chrome():
    for p in [os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
              os.path.expandvars(r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"),
              os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe")]:
        if os.path.exists(p):
            return p
    return shutil.which("chrome")


# ---------- UI Automation helpers ----------

P = auto.PatternId


def _pat(c, pid):
    try:
        return c.GetPattern(pid)
    except Exception:
        return None


def _state(c):
    bits = []
    t = _pat(c, P.TogglePattern)
    if t is not None:
        bits.append({0: "off", 1: "on", 2: "mixed"}.get(t.ToggleState, "?"))
    s = _pat(c, P.SelectionItemPattern)
    if s is not None and s.IsSelected:
        bits.append("selected")
    e = _pat(c, P.ExpandCollapsePattern)
    if e is not None:
        bits.append({0: "collapsed", 1: "expanded", 2: "partly expanded", 3: "leaf"}.get(e.ExpandCollapseState, ""))
    if not c.IsEnabled:
        bits.append("disabled")
    if c.IsOffscreen:
        bits.append("offscreen")
    return " ".join(b for b in bits if b)


def _value(c):
    v = _pat(c, P.ValuePattern)
    if v is None:
        return ""
    try:
        return v.Value or ""
    except Exception:
        return ""


ACTIONABLE = {"ButtonControl", "CheckBoxControl", "RadioButtonControl", "EditControl", "ComboBoxControl",
              "HyperlinkControl", "ListItemControl", "MenuItemControl", "TabItemControl", "TreeItemControl",
              "SplitButtonControl", "DocumentControl"}


def _remember(c):
    _counter[0] += 1
    k = f"e{_counter[0]}"
    _cache[k] = c
    return k


def _line(c, depth, k):
    name = (c.Name or "").replace("\n", " ")[:120]
    val = _value(c)[:120]
    role = c.ControlTypeName.replace("Control", "")
    st = _state(c)
    parts = [f"{'  ' * depth}{k} {role}", f'"{name}"' if name else ""]
    if val and val != name:
        parts.append(f"value={val!r}")
    if st:
        parts.append(f"[{st}]")
    return " ".join(p for p in parts if p)


def _walk(root, max_depth, max_nodes, interactive_only):
    lines = []

    def rec(c, depth):
        if len(lines) >= max_nodes or depth > max_depth:
            return
        show = (not interactive_only) or c.ControlTypeName in ACTIONABLE or c.ControlTypeName == "TextControl"
        if show:
            lines.append(_line(c, depth, _remember(c)))
        try:
            kids = c.GetChildren()
        except Exception:
            kids = []
        for k in kids:
            rec(k, depth + (1 if show else 0))
    rec(root, 0)
    if len(lines) >= max_nodes:
        lines.append(f"... stopped at {max_nodes} elements; use find() or a higher max_nodes")
    return "\n".join(lines)


def _get(id_):
    c = _cache.get(id_)
    if c is None:
        raise ValueError(f"Unknown element {id_}; run tree() or find() again")
    return c


def _name(c):
    """The element's name, read before acting on it (a menu item can vanish once picked)."""
    try:
        return c.Name or ""
    except Exception:
        return "?"


# ---------- fast reads (fast.py) ----------

from . import fast

_last_look: dict[int, list] = {}  # hwnd -> rows from the last look() or do()


def _row_line(r):
    return fast.line(r, _remember(auto.Control.CreateControlFromElement(r["el"])))


def _show(rows, limit, offscreen=True):
    rows = [r for r in rows if offscreen or not r["off"]]
    out = [_row_line(r) for r in rows[:limit]]
    if len(rows) > limit:
        out.append(f"... {len(rows) - limit} more; pass filter or a higher limit")
    return "\n".join(out) or "Nothing usable on screen"


# ---------- the server ----------

mcp = MCPServer(
    name="bg-control",
    instructions=(
        "Background screen control. Works on any window without the mouse, keyboard or focus, so the user can keep "
        "using the screen. Flow: windows() or open_url() to get a window handle, then tree() or find() to get element "
        "ids, then invoke/toggle/set_value/select/expand. Element ids only last until the next tree() or find() on that "
        "window changes the page. "
        "FASTEST PATH, use it first: look(hwnd) lists every link, button and field in well under a second, and "
        "do(hwnd, steps) runs a whole sequence (click, fill, go, key, wait) by name in one call and returns only what "
        "changed on screen. Plan several steps ahead and send them together. Don't screenshot unless the answer is in a "
        "picture. open_url() and do() already return the page, so don't call look() after them."
    ),
)


@mcp.tool()
def monitors() -> list:
    """List monitors (work areas). New windows go on the non-primary one."""
    return _monitors()


@mcp.tool()
def windows(filter: str = "") -> list:
    """List visible top-level windows: hwnd, title, class, minimized, and which is in front. filter matches title (case-insensitive)."""
    fg = user32.GetForegroundWindow()
    out = []
    for h in _top_windows():
        t = _title(h)
        if filter and filter.lower() not in t.lower():
            continue
        r = wt.RECT(); user32.GetWindowRect(h, ctypes.byref(r))
        out.append({"hwnd": h, "title": t, "class": _class(h), "minimized": bool(user32.IsIconic(h)),
                    "foreground": h == fg, "left": r.left, "top": r.top})
    return out


@mcp.tool()
def open_url(url: str, visible: bool = False) -> dict:
    """Open a web address in a new Chrome window (the user's normal profile) on the second monitor, then hand focus straight back to whatever had it. Returns the new window's hwnd and everything usable on the page. With one monitor the window is a ghost: invisible and click-through, but readable and clickable by these tools; visible=true or reveal() shows it. Close it when done."""
    if not url.lower().startswith(("https://", "http://")):
        raise ValueError("Only http and https addresses")
    chrome = _chrome()
    if not chrome:
        raise RuntimeError("Chrome not found")
    before_fg = user32.GetForegroundWindow()
    before = {h for h in _top_windows() if _class(h) == "Chrome_WidgetWin_1"}
    a = _work_area()
    subprocess.Popen([chrome, "--new-window", f"--window-position={a['x'] + 10},{a['y'] + 10}",
                      f"--window-size={a['width'] - 20},{a['height'] - 20}", url],
                     creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NO_WINDOW)
    new = None
    for _ in range(100):
        time.sleep(0.1)
        cands = [h for h in _top_windows() if _class(h) == "Chrome_WidgetWin_1" and h not in before]
        if cands:
            new = cands[0]
            break
    if new:
        _place_on_second(new)
        # Chrome stops painting (and exposing) a page that's fully covered, which is always the case behind the user's windows
        if len(_monitors()) == 1 and not visible:
            _ghost(new)
    restored = _restore_focus(before_fg)
    page = ""
    if new:
        def first():
            rows = fast.settle(new, [], 8.0, 0.5)
            _last_look[new] = rows
            return _show(rows, 150)
        try:
            page = _uia(first)
        except Exception as e:
            page = f"Couldn't read it yet ({e}); call look()"
        if user32.GetForegroundWindow() == new:  # Chrome grabbed it again while loading
            restored = _restore_focus(before_fg)
    return {"hwnd": new, "title": _title(new) if new else None, "focus_returned": restored, "page": page}


@mcp.tool()
def move_window(hwnd: int, screen: str = "other") -> str:
    """Move a window to the other monitor (screen="other"), or to "primary" (the laptop screen) or "second". Doesn't bring it to the front. Maximized windows fill the new screen."""
    if user32.IsWindow(hwnd) == 0:
        raise ValueError("No such window")
    moved = _move(hwnd, screen)
    return f"{_title(hwnd)!r} {'moved' if moved else 'was already there'}"


@mcp.tool()
def move_tab(hwnd: int, tab: str, screen: str = "other") -> dict:
    """Move one Chrome tab to its own window on another monitor. Finds the tab whose title contains `tab`, reads its address,
    opens that address in a new window on the target screen, then closes the original tab. The page reloads, so a
    playing video starts over and unsaved form input is lost; say so before moving such a tab."""
    def find_tab():
        root = auto.ControlFromHandle(hwnd)
        low = tab.lower()
        for c, depth in auto.WalkControl(root, maxDepth=14):
            if c.ControlTypeName == "TabItemControl" and low in (c.Name or "").lower():
                return c
        return None

    def read_url():
        t = find_tab()
        if t is None:
            raise ValueError(f"No tab containing {tab!r}")
        name = _name(t)
        sel = _pat(t, P.SelectionItemPattern)
        if sel is not None and not sel.IsSelected:
            sel.Select(); time.sleep(1)
        bar = auto.ControlFromHandle(hwnd).EditControl(Name="Address and search bar", searchDepth=14)
        url = _value(bar) if bar.Exists(1) else ""
        return name, url
    name, url = _uia(read_url)
    if not url:
        raise RuntimeError("Couldn't read the tab's address")
    if not url.lower().startswith(("http://", "https://")):
        url = "https://" + url
    dest = _target(hwnd, screen)
    before_fg = user32.GetForegroundWindow()
    before = {h for h in _top_windows() if _class(h) == "Chrome_WidgetWin_1"}
    subprocess.Popen([_chrome(), "--new-window", url], creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NO_WINDOW)
    new = None
    for _ in range(100):
        time.sleep(0.1)
        c = [h for h in _top_windows() if _class(h) == "Chrome_WidgetWin_1" and h not in before]
        if c:
            new = c[0]; break
    if new:
        user32.ShowWindow(new, 4)
        user32.SetWindowPos(new, None, dest["x"], dest["y"], dest["width"], dest["height"], SWP_NOACTIVATE | SWP_NOZORDER)

    def close_old():
        t = find_tab()
        if t is None:
            return False
        for c, depth in auto.WalkControl(t, maxDepth=3):
            if c.ControlTypeName == "ButtonControl" and (c.Name or "").lower().startswith("close"):
                _pat(c, P.InvokePattern).Invoke(); return True
        return False
    closed = _uia(close_old) if new else False
    restored = _restore_focus(before_fg)
    return {"tab": name, "url": url, "new_window": new, "original_closed": closed, "focus_returned": restored}


# ---------- auto shift: windows that always go to a given screen ----------

RULES = os.path.join(os.environ.get("APPDATA", "."), "bg-control", "rules.json")


def _rules():
    try:
        import json
        with open(RULES, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return []


def _save_rules(rules):
    import json
    os.makedirs(os.path.dirname(RULES), exist_ok=True)
    with open(RULES, "w", encoding="utf-8") as f:
        json.dump(rules, f, indent=2)


@mcp.tool()
def auto_shift_rules() -> list:
    """The auto-shift rules: windows whose title contains `match` are moved to `screen` when they appear (or when their title starts matching). The watcher (bg-control-auto) applies them in the background."""
    return _rules()


@mcp.tool()
def auto_shift_add(match: str, screen: str = "second") -> list:
    """Add a rule: any window whose title contains `match` (case-insensitive) goes to `screen` ("second" or "primary"). For Chrome the title is the active tab's title plus "- Google Chrome"."""
    if screen not in ("second", "primary"):
        raise ValueError('screen must be "second" or "primary"')
    rules = [r for r in _rules() if r["match"].lower() != match.lower()]
    rules.append({"match": match, "screen": screen})
    _save_rules(rules)
    return rules


@mcp.tool()
def auto_shift_remove(match: str) -> list:
    """Remove the rule with this match text."""
    rules = [r for r in _rules() if r["match"].lower() != match.lower()]
    _save_rules(rules)
    return rules


def auto_main():
    """Watcher loop (bg-control-auto): every 2 seconds, move each window the first time its title matches a rule.
    A window the user moves back afterwards is left alone until its title changes to another match."""
    done: dict[int, str] = {}
    last_rules_check, rules = 0.0, []
    while True:
        try:
            if time.time() - last_rules_check > 5:
                rules, last_rules_check = _rules(), time.time()
            live = set()
            for h in _top_windows():
                live.add(h)
                t = _title(h).lower()
                rule = next((r for r in rules if r["match"].lower() in t), None)
                if not rule:
                    done.pop(h, None)
                    continue
                key = rule["match"].lower()
                if done.get(h) == key or _is_fullscreen(h):
                    continue
                if len(_monitors()) > 1:
                    _move(h, rule["screen"])
                done[h] = key
            for h in list(done):
                if h not in live:
                    done.pop(h)
        except Exception:
            pass
        time.sleep(2)


@mcp.tool()
def tree(hwnd: int, max_depth: int = 40, max_nodes: int = 300, interactive_only: bool = True) -> str:
    """Element tree of a window with ids. interactive_only keeps buttons, links, fields, checkboxes, list items and text. Web pages show up under a Document element."""
    return _uia(lambda: _walk(auto.ControlFromHandle(hwnd), max_depth, max_nodes, interactive_only))


_ROLE_NAMES = {"hyperlink": "link", "tabitem": "tab", "radiobutton": "radio"}


@mcp.tool()
def find(hwnd: int, text: str, role: str = "", limit: int = 20) -> str:
    """Find elements whose name or value contains text (case-insensitive), optionally of a role like Button, CheckBox, Edit, Hyperlink."""
    def go():
        low, want = text.lower(), role.lower()
        want = _ROLE_NAMES.get(want, want)
        rows = fast.snapshot(hwnd, text=True, page=False)
        hits = [r for r in rows if (not want or r["role"].lower() == want)
                and (low in r["name"].lower() or low in r["value"].lower())]
        if hits:
            return "\n".join(_row_line(r) for r in hits[:limit])
        # Rarer element types (groups, images, custom controls) aren't in the fast read
        out = []
        for c, depth in auto.WalkControl(auto.ControlFromHandle(hwnd), maxDepth=60):
            if role and c.ControlTypeName.replace("Control", "").lower() != role.lower():
                continue
            if low in (c.Name or "").lower() or low in _value(c).lower():
                out.append(_line(c, 0, _remember(c)))
                if len(out) >= limit:
                    break
        return "\n".join(out) or "No match"
    return _uia(go)


@mcp.tool()
def read_text(hwnd: int, max_chars: int = 6000) -> str:
    """The readable text of a window (text elements and names), top to bottom."""
    def go():
        out, n = [], 0
        for c, depth in auto.WalkControl(auto.ControlFromHandle(hwnd), maxDepth=60):
            if c.ControlTypeName in ("TextControl", "HyperlinkControl", "HeaderControl") and c.Name:
                out.append(c.Name.strip()); n += len(c.Name)
                if n > max_chars:
                    break
        return "\n".join(out)[:max_chars]
    return _uia(go)


@mcp.tool()
def invoke(id: str) -> str:
    """Press a button or follow a link (Invoke pattern, falling back to the element's default action). No mouse involved."""
    def go():
        c = _get(id)
        name = _name(c)
        p = _pat(c, P.InvokePattern)
        if p is not None:
            p.Invoke(); return f"invoked {name!r}"
        l = _pat(c, P.LegacyIAccessiblePattern)
        if l is not None:
            l.DoDefaultAction(); return f"default action on {name!r}"
        raise RuntimeError(f"{name!r} can't be pressed")
    return _uia(go)


@mcp.tool()
def toggle(id: str, on: bool | None = None) -> str:
    """Toggle a checkbox or switch. Pass on=true/false to set it to a state (does nothing if it's already there)."""
    def go():
        c = _get(id)
        name = _name(c)
        p = _pat(c, P.TogglePattern)
        if p is None:
            raise RuntimeError(f"{name!r} isn't a checkbox or switch")
        if on is None or (p.ToggleState == 1) != on:
            p.Toggle()
        time.sleep(0.3)
        try:
            return f"{name!r} is now {_state(c)}"
        except Exception:
            return f"toggled {name!r} (it changed or left the page)"
    return _uia(go)


@mcp.tool()
def set_value(id: str, text: str) -> str:
    """Put text into a text field (Value pattern). Never use this for passwords."""
    def go():
        c = _get(id)
        name = _name(c)
        p = _pat(c, P.ValuePattern)
        if p is None:
            raise RuntimeError(f"{name!r} isn't a text field")
        if p.IsReadOnly:
            raise RuntimeError(f"{name!r} is read-only")
        p.SetValue(text)
        try:
            return f"{name!r} = {_value(c)!r}"
        except Exception:
            return f"set {name!r}"
    return _uia(go)


@mcp.tool()
def select(id: str) -> str:
    """Select a list item, tab, radio button or dropdown option (SelectionItem pattern)."""
    def go():
        c = _get(id)
        name = _name(c)
        p = _pat(c, P.SelectionItemPattern)
        if p is None:
            raise RuntimeError(f"{name!r} can't be selected")
        p.Select(); return f"selected {name!r}"
    return _uia(go)


@mcp.tool()
def expand(id: str, open: bool = True) -> str:
    """Open or close a dropdown, menu or tree item (ExpandCollapse pattern)."""
    def go():
        c = _get(id)
        name = _name(c)
        p = _pat(c, P.ExpandCollapsePattern)
        if p is None:
            raise RuntimeError(f"{name!r} can't expand")
        p.Expand() if open else p.Collapse()
        try:
            return f"{name!r} {_state(c)}"
        except Exception:
            return f"{'expanded' if open else 'collapsed'} {name!r}"
    return _uia(go)


@mcp.tool()
def scroll_to(id: str) -> str:
    """Scroll an element into view inside its window (ScrollItem pattern). No mouse wheel involved."""
    def go():
        c = _get(id)
        name = _name(c)
        p = _pat(c, P.ScrollItemPattern)
        if p is None:
            raise RuntimeError(f"{name!r} can't be scrolled to")
        p.ScrollIntoView(); return "ok"
    return _uia(go)


@mcp.tool()
def reveal(hwnd: int, on: bool = True) -> str:
    """Show a ghosted window to the user (for a sign-in, or to show the result), or ghost it again with on=false."""
    _ghost(hwnd, not on)
    return "visible" if on else "ghosted"


@mcp.tool()
def move_to_second_screen(hwnd: int) -> str:
    """Move a window to the second monitor without bringing it to the front."""
    _place_on_second(hwnd)
    return "moved"


@mcp.tool()
def close_window(hwnd: int) -> str:
    """Close a window politely (Window pattern; the app may ask to save). Only close windows you opened."""
    def go():
        c = auto.ControlFromHandle(hwnd)
        p = _pat(c, P.WindowPattern)
        if p is None:
            raise RuntimeError("Not a window")
        p.Close(); return "closed"
    return _uia(go)

# ---------- the ghost pointer: posted clicks and keys, PrintWindow screenshots ----------
# A second mouse and keyboard for one background window (see ghost.py). The
# user's pointer, keyboard and foreground window are never touched.

from mcp.server.mcpserver import Image
from . import ghost

_shot_scale: dict[int, float] = {}


def _from_shot(hwnd, x, y):
    s = _shot_scale.get(hwnd, 1.0)
    return int(round(x * s)), int(round(y * s))


@mcp.tool()
def act(hwnd: int, text: str, role: str = "", on: bool | None = None, nth: int = 0) -> str:
    """Find an element by its name and use it in one step: tick or untick a checkbox or switch (on=true/false), otherwise press it. An exact name match wins over partial ones; nth picks among several."""
    found = find(hwnd, text, role, 40)
    if found.startswith("No match"):
        raise ValueError(f"Nothing named {text!r}")
    lines = found.splitlines()
    exact = [l for l in lines if f'"{text}"' in l]
    line = (exact or lines)[nth]
    id_ = line.split()[0]
    if on is not None or " CheckBox " in line:
        return toggle(id_, on)
    return invoke(id_)


@mcp.tool()
def look(hwnd: int, filter: str = "", text: bool = False, offscreen: bool = True, limit: int = 250) -> str:
    """Everything usable in a window at once: links (with addresses), buttons, fields and their state, with ids. Much faster than tree() or a screenshot. filter keeps names or addresses containing it; text=true adds the readable text; offscreen=false keeps what's in view."""
    def go():
        t = time.time()
        rows = fast.snapshot(hwnd, text)
        _last_look[hwnd] = fast.snapshot(hwnd) if text else rows
        low = filter.lower()
        hits = [r for r in rows if not low or low in r["name"].lower() or low in r["value"].lower()]
        return f"{_title(hwnd)} ({len(hits)} elements, {time.time() - t:.2f}s)\n" + _show(hits, limit, offscreen)
    return _uia(go)


@mcp.tool()
def changes(hwnd: int, timeout: float = 6.0) -> str:
    """Wait for a window to change since the last look() or do(), let it settle, and return only what was added (+) and removed (-)."""
    def go():
        before = _last_look.get(hwnd) or fast.snapshot(hwnd)
        after = fast.settle(hwnd, before, timeout)
        _last_look[hwnd] = after
        return _changes(hwnd, before, after)
    return _uia(go)


def _changes(hwnd, before, after, limit=120):
    added, gone = fast.diff(before, after)
    if not added and not gone:
        return f"{_title(hwnd)}\nNo change"
    out = [f"{_title(hwnd)} (+{len(added)} -{len(gone)})"] + ["+ " + _row_line(r) for r in added[:limit]]
    if len(added) > limit:
        out.append(f"... {len(added) - limit} more; look() lists them")
    out += [f'- {r["role"]} "{r["name"][:80]}"' for r in gone[:15]]
    return "\n".join(out)


def _wait_for(hwnd, text, role="", nth=0, timeout=8.0, any_text=False):
    """The matching row as soon as it exists."""
    end = time.time() + timeout
    while True:
        try:
            # at the end of the wait, try the browser's own toolbar and tabs too
            rows = fast.snapshot(hwnd, any_text, page=time.time() < end)
        except Exception:
            rows = []
        r = (next((r for r in rows if text.lower() in r["name"].lower()), None) if any_text
             else fast.match(rows, text, role, nth))
        if r is not None or time.time() > end:
            return r
        time.sleep(0.1)


def _press(c):
    for pid, call in ((P.InvokePattern, "Invoke"), (P.SelectionItemPattern, "Select"), (P.TogglePattern, "Toggle"),
                      (P.ExpandCollapsePattern, "Expand"), (P.LegacyIAccessiblePattern, "DoDefaultAction")):
        p = _pat(c, pid)
        if p is not None:
            getattr(p, call)()
            return
    raise RuntimeError(f"{_name(c)!r} can't be pressed")


def _step(hwnd, s):
    """One step of do(), on the UI Automation thread. Returns a short note."""
    kinds = [k for k in ("click", "fill", "check", "uncheck", "key", "wait") if k in s]
    if len(kinds) != 1:
        raise ValueError(f"Each step needs exactly one of click, fill, check, uncheck, key, wait, go: {s}")
    kind = kinds[0]
    if kind == "key":
        ghost.press(hwnd, s["key"], s.get("times", 1))
        return f"pressed {s['key']}"
    name, timeout = str(s[kind]), float(s.get("timeout", 8))
    if kind == "wait":
        if _wait_for(hwnd, name, timeout=timeout, any_text=True) is None:
            raise RuntimeError(f"{name!r} never appeared")
        return f"saw {name!r}"
    if name in _cache:
        c = _cache[name]
    else:
        role = s.get("role", "") or {"check": "checkbox", "uncheck": "checkbox"}.get(kind, "")
        r = None
        if kind == "fill" and not role:
            r = _wait_for(hwnd, name, "edit", s.get("nth", 0), timeout) or _wait_for(hwnd, name, "combobox", s.get("nth", 0), 0)
        else:
            r = _wait_for(hwnd, name, role, s.get("nth", 0), timeout)
        if r is None:
            raise RuntimeError(f"nothing named {name!r}")
        c = auto.Control.CreateControlFromElement(r["el"])
    label = _name(c)
    if kind == "click":
        _press(c)
        return f"clicked {label!r}"
    if kind == "fill":
        p = _pat(c, P.ValuePattern)
        if c.GetPropertyValue(30019):  # IsPassword
            raise RuntimeError("That's a password field; the user has to fill it in")
        if p is None or p.IsReadOnly:
            raise RuntimeError(f"{label!r} can't be typed into")
        p.SetValue(str(s.get("text", "")))
        return f"filled {label!r}"
    p = _pat(c, P.TogglePattern)
    if p is None:
        raise RuntimeError(f"{label!r} isn't a checkbox or switch")
    if (p.ToggleState == 1) != (kind == "check"):
        p.Toggle()
    return f"{kind}ed {label!r}"


@mcp.tool()
def do(hwnd: int, steps: list[dict], timeout: float = 6.0) -> str:
    """Run several steps in one call, by name, then return only what changed. Each step is one of:
    {"go": "https://..."}, {"click": "Sign in"}, {"fill": "Search", "text": "maps"}, {"check": "Remember me"}, {"uncheck": "..."},
    {"key": "enter"}, {"wait": "Results"}. click, fill and check take a visible name or an element id, and wait up to 8 seconds for it to appear,
    so no waits are needed between steps. Optional: role ("link", "button"), nth, timeout. Stops at the first step that fails."""
    done, before = [], _last_look.get(hwnd)
    if before is None:
        before = _uia(lambda: fast.snapshot(hwnd))
    error = ""
    for i, s in enumerate(steps):
        try:
            if "go" in s:
                done.append(f"went to {navigate(hwnd, s['go'])['title']!r}")
            else:
                done.append(_uia(lambda: _step(hwnd, s)))
        except Exception as e:
            error = f"\nStopped at step {i + 1} {s}: {e}"
            break

    def finish():
        after = fast.settle(hwnd, before, 1.0 if error else timeout)
        _last_look[hwnd] = after
        return _changes(hwnd, before, after)
    return "; ".join(done) + error + "\n" + _uia(finish)


@mcp.tool()
def screenshot(hwnd: int, max_width: int = 1600) -> Image:
    """Picture of one window as it paints itself, even when it's behind other windows or on the other screen. Coordinates in this picture are what click() and scroll() take."""
    png, scale, _ = ghost.capture(hwnd, max_width)
    _shot_scale[hwnd] = scale
    return Image(data=png, format="png")


@mcp.tool()
def click(hwnd: int, x: int, y: int, button: str = "left", double: bool = False) -> str:
    """Click at (x, y) in the window's last screenshot() picture, with the ghost pointer: the real pointer doesn't move and the window isn't brought to the front. button is left or right."""
    wx, wy = _from_shot(hwnd, x, y)
    t = ghost.click(hwnd, wx, wy, button, double)
    return f"clicked {button} at {x},{y} ({_class(t)})"


@mcp.tool()
def type_text(hwnd: int, text: str) -> str:
    """Type text into whatever the last ghost click() focused in that window (a Chrome page by default). Never use this for passwords."""
    t = ghost.type_text(hwnd, text)
    return f"typed {len(text)} characters ({_class(t)})"


@mcp.tool()
def press_key(hwnd: int, key: str, times: int = 1) -> str:
    """Press one key in a background window: enter, tab, escape, space, backspace, delete, home, end, pageup, pagedown, arrows, f1-f12, or one letter, digit or symbol key (like a page shortcut: f, k, s). Ctrl/Alt/Shift shortcuts can't be sent in the background."""
    t = ghost.press(hwnd, key, times)
    return f"pressed {key} x{times} ({_class(t)})"


@mcp.tool()
def scroll(hwnd: int, x: int, y: int, ticks: int = 3) -> str:
    """Scroll at (x, y) in the window's last screenshot() picture. Positive ticks scroll down, negative up."""
    wx, wy = _from_shot(hwnd, x, y)
    ghost.scroll(hwnd, wx, wy, ticks)
    return f"scrolled {ticks}"


@mcp.tool()
def navigate(hwnd: int, url: str) -> dict:
    """Go to an address in a background Chrome window, including chrome:// pages, without bringing it to the front."""
    def put():
        c = auto.ControlFromHandle(hwnd)
        box = c.EditControl(Name="Address and search bar", searchDepth=30)
        if not box.Exists(3, 0.2):
            raise RuntimeError("No Chrome address bar in that window")
        p = _pat(box, P.ValuePattern)
        p.SetValue(url)
        time.sleep(0.15)
        if not box.HasKeyboardFocus:
            raise RuntimeError("The address bar didn't take focus, so Enter would go to the page; nothing was pressed")
        return True
    before = _title(hwnd)
    before_fg = user32.GetForegroundWindow()
    ex = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
    try:
        if ex & WS_EX_NOACTIVATE:  # a ghost window's address bar can't take focus until this is lifted
            user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex & ~WS_EX_NOACTIVATE)
        _uia(put)
        ghost.press(hwnd, "enter", target=hwnd)
    finally:
        if ex & WS_EX_NOACTIVATE:
            user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex)
        # Focusing the address bar activates Chrome; hand focus straight back.
        if before_fg and before_fg != hwnd and user32.GetForegroundWindow() != before_fg:
            _restore_focus(before_fg)
    for _ in range(50):
        time.sleep(0.2)
        if _title(hwnd) != before:
            break
    return {"hwnd": hwnd, "title": _title(hwnd)}


def main():
    mcp.run("stdio")


if __name__ == "__main__":
    main()
