// Fullscreen watch: the rail steps aside while a fullscreen app (video,
// a slideshow, a game) is in front on its screen, and comes back after.
// Setting overlay.hideInFullscreen.
//
// fullscreen.ps1 samples the screen about once a second (the windows in
// z-order, the monitors, SHQueryUserNotificationState and the foreground
// window) and prints a line when something changed. The decision is made
// here, in plain functions the tests can reach:
//
// - fullscreenMonitors: for each monitor, the top window on it decides. A
//   window that covers the whole monitor makes it fullscreen, unless it's a
//   maximized window with a title bar (those stop at the taskbar, or only
//   reach past it when the taskbar hides itself). Click-through windows
//   (overlays like Ivri's own rail) and small always-on-top ones (the
//   taskbar, a picture-in-picture video, a dictation app's pill) are looked past.
//   Ivri Home and the desktop count as "not fullscreen". Windows itself
//   saying a Direct3D game or presentation mode is running makes the
//   foreground window's monitor fullscreen too.
// - settle: a monitor has to stay fullscreen (or stop being it) for 1.5 s
//   before the rail follows, so alt-tabbing through doesn't flicker it.
// - displayIdsFor: monitors (physical pixels) to Electron display ids.
const path = require("path");
const { spawn } = require("child_process");

const SETTLE_MS = 1500;
// SHQueryUserNotificationState values
const QUNS = { BUSY: 2, D3D_FULL_SCREEN: 3, PRESENTATION_MODE: 4 };
// The desktop itself: behind everything, never a fullscreen app
const DESKTOP = new Set(["Progman", "WorkerW"]);
// Taskbars: looked past (they sit on top but don't cover the screen)
const TASKBARS = new Set(["Shell_TrayWnd", "Shell_SecondaryTrayWnd"]);
// A window has to overlap a monitor by this much (px) in both directions to count there
const MIN_OVERLAP = 16;

const toRect = (a) => Array.isArray(a) ? { l: a[0], t: a[1], r: a[2], b: a[3] } : a;
const keyOf = (m) => { const r = toRect(m); return `${r.l},${r.t},${r.r},${r.b}`; };
function overlap(a, b) {
  const w = Math.min(a.r, b.r) - Math.max(a.l, b.l), h = Math.min(a.b, b.b) - Math.max(a.t, b.t);
  return w > 0 && h > 0 ? { w, h, area: w * h } : null;
}
// The window reaches every edge of the monitor (a pixel short is rounding)
function covers(r, m, slack = 1) {
  return r.l <= m.l + slack && r.t <= m.t + slack && r.r >= m.r - slack && r.b >= m.b - slack;
}
const has = (w, f) => typeof w.f === "string" && w.f.includes(f);

// How one window counts on one monitor: "skip" (look past it), "stop" (it's
// on top and not fullscreen) or "full"
function classify(w, m, { ownPid } = {}) {
  const r = toRect(w.r);
  if (!r) return "skip";
  const o = overlap(r, m);
  if (!o || o.w < MIN_OVERLAP || o.h < MIN_OVERLAP) return "skip";
  if (has(w, "x")) return "skip"; // click-through: an overlay drawn over things
  if (DESKTOP.has(w.c)) return "stop";
  if (TASKBARS.has(w.c)) return "skip";
  if (ownPid && w.p === ownPid) return has(w, "t") ? "skip" : "stop"; // the rail and its toasts / Ivri Home
  if (covers(r, m) && !(has(w, "z") && has(w, "c"))) return "full";
  if (has(w, "t") || has(w, "w")) return "skip";
  return "stop";
}

// The monitor a window is mostly on
function monitorOf(r, monitors) {
  let best = null, most = 0;
  for (const m of monitors) { const o = overlap(r, m); if (o && o.area > most) { most = o.area; best = m; } }
  return best;
}

// Keys ("l,t,r,b") of the monitors a fullscreen app is in front on
function fullscreenMonitors(sample, { ownPid } = {}) {
  const out = new Set();
  if (!sample || !Array.isArray(sample.monitors)) return out;
  const monitors = sample.monitors.map(toRect);
  const wins = Array.isArray(sample.wins) ? sample.wins : [];
  for (const m of monitors) {
    for (const w of wins) {
      const k = classify(w, m, { ownPid });
      if (k === "skip") continue;
      if (k === "full") out.add(keyOf(m));
      break;
    }
  }
  // Windows says a game or presentation has the screen: the foreground
  // window's monitor, unless that's Ivri or the desktop. Busy (an app
  // Windows considers fullscreen) needs the window to cover it, and never
  // counts for a maximized one with a title bar: the rail itself covers the
  // screen and makes Windows say busy, so with a taskbar that hides itself a
  // maximized window hid the rail, busy ended, and the rail came back, forever.
  const fg = sample.fg && wins.find((w) => w.h === sample.fg);
  if (fg && !DESKTOP.has(fg.c) && !TASKBARS.has(fg.c) && !(ownPid && fg.p === ownPid) && !has(fg, "x")) {
    const r = toRect(fg.r), m = monitorOf(r, monitors);
    if (m) {
      if (sample.quns === QUNS.D3D_FULL_SCREEN || sample.quns === QUNS.PRESENTATION_MODE) out.add(keyOf(m));
      else if (sample.quns === QUNS.BUSY && covers(r, m) && !(has(fg, "z") && has(fg, "c"))) out.add(keyOf(m));
    }
  }
  return out;
}

// Debounce per monitor. state: { stable: Set, pending: Map(key -> since) }.
// raw: this moment's fullscreen keys. Returns the next state, whether the
// stable set changed, and how long until a pending change is due (or null).
function settle(state, raw, now, ms = SETTLE_MS) {
  const stable = new Set(state ? state.stable : []);
  const pending = new Map(state ? state.pending : []);
  let changed = false, wake = null;
  for (const k of new Set([...stable, ...raw, ...pending.keys()])) {
    if (raw.has(k) === stable.has(k)) { pending.delete(k); continue; }
    if (!pending.has(k)) pending.set(k, now);
    const left = pending.get(k) + ms - now;
    if (left <= 0) {
      if (raw.has(k)) stable.add(k); else stable.delete(k);
      pending.delete(k);
      changed = true;
    } else wake = wake == null ? left : Math.min(wake, left);
  }
  return { state: { stable, pending }, changed, wake };
}

// Electron displays (each with its bounds in physical pixels, `px`) whose
// monitor is fullscreen. Matched by the biggest overlap, so a pixel of
// rounding between scales doesn't matter.
function displayIdsFor(keys, displays) {
  const ids = new Set();
  for (const k of keys) {
    const [l, t, r, b] = String(k).split(",").map(Number);
    const m = { l, t, r, b };
    let best = null, most = 0;
    for (const d of displays) {
      const p = d.px; if (!p) continue;
      const o = overlap({ l: p.x, t: p.y, r: p.x + p.width, b: p.y + p.height }, m);
      if (o && o.area > most) { most = o.area; best = d.id; }
    }
    if (best != null) ids.add(best);
  }
  return ids;
}

// The helper process and the debounce. onChange(keys) runs with the settled
// set of fullscreen monitor keys whenever it changes.
function createFullscreenWatch({ log, ownPid = process.pid, onChange, settleMs = SETTLE_MS, intervalMs = 1000 }) {
  let child = null, stopped = true, retry = null, wakeTimer = null, failures = 0;
  let state = { stable: new Set(), pending: new Map() };
  let raw = new Set();

  function evaluate() {
    clearTimeout(wakeTimer); wakeTimer = null;
    const next = settle(state, raw, Date.now(), settleMs);
    state = next.state;
    if (next.changed) {
      log.info("fullscreen", { monitors: [...state.stable] });
      try { onChange(new Set(state.stable)); } catch (err) { log.warn("fullscreen change failed", { error: err.message }); }
    }
    if (next.wake != null && !stopped) wakeTimer = setTimeout(evaluate, next.wake + 20);
  }

  function onLine(line) {
    if (!line.startsWith("{")) return;
    let sample;
    try { sample = JSON.parse(line); } catch { return; }
    if (sample.error) { log.warn("fullscreen sample failed", { error: sample.error }); return; }
    failures = 0;
    raw = fullscreenMonitors(sample, { ownPid });
    evaluate();
  }

  function launch() {
    if (stopped || child) return;
    let err = "", buf = "";
    const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "fullscreen.ps1"),
      "-ParentPid", String(process.pid), "-IntervalMs", String(intervalMs)], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child = c;
    c.stdout.on("data", (d) => {
      buf += String(d);
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onLine(line); }
    });
    c.stderr.on("data", (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    const gone = (why) => {
      if (child !== c) return;
      child = null;
      if (stopped) return;
      // Started again, more slowly each time it fails, so a broken helper can't spin
      failures++;
      log.warn("fullscreen helper stopped", { why, error: err.trim().split("\n").slice(-2).join(" ") });
      clearTimeout(retry);
      retry = setTimeout(launch, Math.min(10 * 60 * 1000, 5000 * 2 ** Math.min(failures - 1, 7)));
    };
    c.on("exit", (code) => gone(`exit ${code}`));
    c.on("error", (e) => gone(e.message));
  }

  function start() {
    if (!stopped) return;
    stopped = false;
    failures = 0;
    launch();
  }
  // Stops watching; the rail comes back at once if it was hidden
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(retry); clearTimeout(wakeTimer);
    const c = child; child = null;
    if (c) { try { c.stdin.end(); } catch {} setTimeout(() => { if (c.exitCode === null) { try { c.kill(); } catch {} } }, 3000); }
    raw = new Set();
    const had = state.stable.size > 0;
    state = { stable: new Set(), pending: new Map() };
    if (had) { try { onChange(new Set()); } catch {} }
  }

  return { start, stop, active: () => !stopped, current: () => new Set(state.stable) };
}

module.exports = { createFullscreenWatch, fullscreenMonitors, classify, settle, displayIdsFor, keyOf, SETTLE_MS, QUNS };
