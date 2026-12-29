// Docking: while a panel is open (Ask, or any panel with overlay.squeeze on),
// a strip on the left of the rail's screen is reserved through dock.ps1 (a
// Windows app bar), so other windows make room instead of being covered.
// Closing the panel releases it; another panel replacing it resizes the strip.
//
// The helper is started once and kept warm (its C# takes ~3s to compile), so
// docking can start at once and slide the other windows over in step with
// Ask's own slide-out. Commands go over its stdin, one per line.
const path = require("path");
const { spawn } = require("child_process");

// Ask's slide (renderer/overlay.js SLIDE): one motion, the same curve, and
// the windows start moving the moment the panel does (the renderer says
// "core:slide" when it starts, once Ask has loaded behind the capsule).
const SLIDE = { delay: 0, open: 380, close: 300 };

function createDock({ log, screen }) {
  let child = null;
  let state = "off"; // off | docking | on | undocking
  let width = 0;     // in DIPs, for the overlay
  let onDocked = null;
  let err = "";

  function start() {
    if (child) return child;
    err = "";
    const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "dock.ps1"),
      "-ParentPid", String(process.pid)], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child = c;
    let buf = "";
    c.stdout.on("data", (d) => {
      buf += String(d);
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line.startsWith("docked")) {
          if (state === "docking") state = "on";
          log.info("docked", { width, line });
          const fn = onDocked; onDocked = null;
          if (fn) fn();
        } else if (line.startsWith("released")) {
          if (state === "undocking") state = "off";
          log.info("undocked", { line });
        } else if (line === "ready") log.info("dock helper ready");
        else if (line.startsWith("trace")) log.info("dock trace", { line }); // when the overlay got shoved and put back
      }
    });
    c.stderr.on("data", (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    c.on("exit", (code) => {
      if (code) log.warn("dock helper stopped", { code, error: err.trim().split("\n").slice(-2).join(" ") });
      if (child === c) { child = null; state = "off"; }
    });
    c.on("error", (e) => { log.warn("dock helper failed", { error: e.message }); if (child === c) { child = null; state = "off"; } });
    return c;
  }

  function send(line) {
    const c = start();
    try { c.stdin.write(line + "\n"); } catch (e) { log.warn("dock helper write failed", { error: e.message }); }
  }

  // `w` is the strip's width in DIPs from the screen's left edge (the capsule
  // column plus the panel). onDocked runs once the strip is in place (Windows
  // may move the overlay when the work area shrinks, so main puts it back then).
  // Already docked at another width: the strip resizes and the windows slide
  // to its new edge. display: the screen to dock on (an extra rail's); the
  // rail's own screen by default
  function on(w, docked, { animate = true, display = null } = {}) {
    w = Math.round(w);
    if ((state === "docking" || state === "on") && w === width) return;
    const d = display || screen.getPrimaryDisplay();
    const s = d.scaleFactor || 1;
    width = w;
    // Screen pixels: a second monitor's DIP origin isn't its pixel origin when
    // the two screens are scaled differently, so Electron converts the rect
    let b = d.bounds;
    try { const real = require("electron").screen; if (real && real.dipToScreenRect) b = real.dipToScreenRect(null, d.bounds); else throw 0; }
    catch { b = { x: Math.round(b.x * s), y: Math.round(b.y * s), width: Math.round(b.width * s), height: Math.round(b.height * s) }; }
    const px = (v) => Math.round(v * s);
    state = "docking";
    onDocked = docked || null;
    const delay = animate ? SLIDE.delay : 0, dur = animate ? SLIDE.open : 0;
    // The time it was asked, so a helper that was still starting up skips the
    // slide instead of playing it late
    send(["on", b.x, b.y, b.y + b.height, b.x + b.width, px(width), delay, dur, Date.now()].join(" "));
  }

  function off({ animate = true } = {}) {
    if (state === "off" || state === "undocking") return;
    state = "undocking";
    onDocked = null;
    send(["off", animate ? SLIDE.close : 0, Date.now()].join(" "));
  }

  function quit() {
    if (!child) return;
    const c = child;
    child = null;
    state = "off";
    try { c.stdin.write("quit\n"); c.stdin.end(); } catch {}
    setTimeout(() => { if (c.exitCode === null) { try { c.kill(); } catch {} } }, 4000);
  }

  return { on, off, quit, warm: () => { start(); }, active: () => state === "docking" || state === "on", width: () => width };
}

module.exports = { createDock, SLIDE };
