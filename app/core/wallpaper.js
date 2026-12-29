// Wallpaper mode: Ivri Home lives inside the Windows desktop, under where the
// icons go, instead of as a window in front of your apps. wallpaper.ps1 does
// the Windows side (moving the window into the desktop and passing the mouse
// and keyboard to it while you're on the desktop).
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

// Shortcuts that land on the desktop (installers add them) would show over
// Home, so they move to Documents\Old desktop shortcuts. Only .lnk and .url
// files; folders and documents stay where they are.
function sweepDesktop(log) {
  const { app } = require("electron");
  const dest = path.join(app.getPath("documents"), "Old desktop shortcuts");
  const places = [[app.getPath("desktop"), dest], [path.join(process.env.PUBLIC || "C:\\Users\\Public", "Desktop"), path.join(dest, "Public desktop")]];
  const moved = [];
  for (const [from, to] of places) {
    let names = [];
    try { names = fs.readdirSync(from).filter((n) => /\.(lnk|url)$/i.test(n)); } catch { continue; }
    for (const n of names) {
      try {
        fs.mkdirSync(to, { recursive: true });
        let target = path.join(to, n);
        if (fs.existsSync(target)) target = path.join(to, n.replace(/(\.\w+)$/, ` (${Date.now()})$1`));
        fs.copyFileSync(path.join(from, n), target);
        fs.unlinkSync(path.join(from, n));
        moved.push(n);
      } catch {}
    }
  }
  if (moved.length) log.info("moved desktop shortcuts off the desktop", { moved });
}

// onLost: called when the helper stops without being asked to. Home then gets
// no clicks or keys, so the caller attaches it again.
function createWallpaper({ log, screen, onLost }) {
  let child = null;
  let win = null;

  function area() {
    const d = screen.getPrimaryDisplay();
    const s = d.scaleFactor || 1;
    // The work area, so the taskbar doesn't cover the bottom of Home
    const b = d.workArea;
    return [b.x, b.y, b.width, b.height].map((v) => String(Math.round(v * s)));
  }

  function handle(w) {
    const buf = w.getNativeWindowHandle();
    return (buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0))).toString();
  }

  // Resolves once the window is in the desktop
  function attach(w) {
    if (child) detach();
    win = w;
    const [x, y, width, height] = area();
    const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "wallpaper.ps1"),
      "-Hwnd", handle(w), "-ParentPid", String(process.pid), "-X", x, "-Y", y, "-W", width, "-H", height],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child = c;
    let err = "";
    let wasUp = false;
    c.stderr.on("data", (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    let pending = "";
    const ready = new Promise((resolve) => {
      c.stdout.on("data", (d) => {
        const lines = (pending + String(d)).split(/\r?\n/);
        pending = lines.pop();
        for (const line of lines) {
          if (line.startsWith("wheel ")) wheel(line);
          else if (line.startsWith("attached")) { wasUp = true; log.info("wallpaper attached", { how: line.trim() }); resolve(true); }
          else if (line.startsWith("log ")) log.warn("wallpaper helper", { note: line.slice(4).trim() });
        }
      });
      c.on("exit", (code, signal) => {
        // detach() clears child first, so child === c means nobody asked it to stop
        const lost = child === c;
        if (lost) child = null;
        if (lost || code) log.warn("wallpaper helper stopped", { code, signal, lost, error: err.trim().split("\n").slice(-3).join(" ") });
        resolve(false);
        if (lost && wasUp && onLost) onLost();
      });
      c.on("error", (e) => { log.warn("wallpaper helper failed", { error: e.message }); if (child === c) child = null; resolve(false); });
    });
    return ready;
  }

  // "wheel v|h <delta> <x> <y>" from the helper, x/y in physical pixels inside
  // Home. Goes to the app view under the pointer if one is open, else Home.
  let wheels = 0;
  function wheel(line) {
    if (!win || win.isDestroyed()) return;
    wheels++;
    if (wheels === 1 || wheels % 200 === 0) log.info("wheel passed to Home", { count: wheels });
    const [, axis, delta, px, py] = line.trim().split(/\s+/);
    const s = screen.getPrimaryDisplay().scaleFactor || 1;
    const [cw, ch] = win.getContentSize();
    // A wheel on bare desktop just beside Home still scrolls Home
    const x = Math.max(0, Math.min(cw - 1, Math.round(Number(px) / s))), y = Math.max(0, Math.min(ch - 1, Math.round(Number(py) / s))), d = Number(delta) || 0;
    let wc = win.webContents, ox = 0, oy = 0;
    for (const v of win.contentView.children || []) {
      if (!v.webContents || (v.getVisible && !v.getVisible())) continue;
      const b = v.getBounds();
      if (x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height) { wc = v.webContents; ox = b.x; oy = b.y; }
    }
    const ev = { type: "mouseWheel", x: x - ox, y: y - oy, canScroll: true, deltaX: 0, deltaY: 0 };
    if (axis === "h") { ev.deltaX = -d; ev.wheelTicksX = -d / 120; } else { ev.deltaY = d; ev.wheelTicksY = d / 120; }
    try { wc.sendInputEvent(ev); } catch {}
    // Check now and then that the page really moved
    const now = Date.now();
    if (now - lastCheck > 20000) {
      lastCheck = now;
      const read = () => wc.executeJavaScript("Math.round((document.scrollingElement || document.body).scrollTop)", true).catch(() => null);
      read().then((a) => setTimeout(() => read().then((b) => log.info("wheel check", { delta: d, before: a, after: b, view: wc === win.webContents ? "home" : "app" })), 300));
    }
  }
  let lastCheck = 0;

  function send(line) { try { if (child) child.stdin.write(line + "\n"); } catch {} }

  function detach() {
    if (!child) return;
    const c = child;
    child = null;
    win = null;
    try { c.stdin.write("quit\n"); c.stdin.end(); } catch {}
    setTimeout(() => { if (c.exitCode === null) { try { c.kill(); } catch {} } }, 4000);
  }

  // Keep the desktop itself empty while Home is the wallpaper
  setTimeout(() => { if (child) sweepDesktop(log); }, 15000);
  setInterval(() => { if (child) sweepDesktop(log); }, 10 * 60 * 1000).unref();

  // Screen size changed: cover the new area
  screen.on("display-metrics-changed", () => { if (child) send(["bounds", ...area()].join(" ")); });

  return {
    attach,
    detach,
    // The Alt+Tab stand-in, which the helper hides while Home is in front
    followTab: (w) => { if (w && !w.isDestroyed()) send(`tab ${handle(w)}`); },
    showDesktop: () => { if (!child) return false; send("desktop"); return true; },
    active: () => !!child,
    window: () => win,
  };
}

module.exports = { createWallpaper };
