# Background app control

Works Windows apps, and the user's own signed-in Chrome, through the interface screen readers use. It leaves the mouse, keyboard and front window alone, so the user can keep working.

## Install

Needs uv (`winget install --id astral-sh.uv -e`) and Claude Code.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<kit>\install.ps1"
```

Then start a new chat, or run `/mcp`, so the tools connect.

## Use it

1. `windows()` finds the window. `open_url(address)` opens a page and returns its window.
2. `look(hwnd)` lists every link, button and field in one read.
3. `do(hwnd, steps)` runs several steps by name and returns what changed.
4. `changes(hwnd)` waits for the window to change and settle.

- With one screen, windows it opens are invisible while it works. `reveal(hwnd)` shows one.
- `screenshot(hwnd)` works on covered windows, but `look` is faster.
- It refuses to fill password fields.
