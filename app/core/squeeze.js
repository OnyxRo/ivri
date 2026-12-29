// Squeeze: while a panel is open, other windows make room for it instead of
// being covered (the Windows app bar in core/dock.js). Ask has its own share
// of the screen (manifest panel.dock, setting ask.dock); every other panel
// reserves its own width (setting overlay.squeeze).
//
// Pure logic, so it can be tested without Electron: how wide a panel's strip
// is, and when a change reaches the dock. Panels opening and closing quickly
// (a click through the capsule, one panel replacing another) are debounced,
// so the windows behind don't jump back and forth.

// The capsule column left of every panel (PANEL_LEFT in renderer/overlay.js)
const LEAD = 60;
const DEFAULT_WIDTH = 320;

// The strip a panel reserves, in DIPs from the screen's left edge, or 0 when
// it doesn't push windows aside. `get` reads a setting; `fullWidth` is the
// screen's width without Ivri's own strip (Ask's share is a fraction of it).
function stripFor(m, get, fullWidth) {
  if (!m || !m.panel) return 0;
  if (m.panel.dock) return get("ask.dock") ? Math.round(fullWidth * m.panel.dock) + LEAD : 0;
  if (!get("overlay.squeeze") || m.panel.squeeze === false) return 0;
  return (m.panel.width || DEFAULT_WIDTH) + LEAD;
}

// Decides when the dock changes. want(target) asks for a strip (or none,
// with null); `apply(target, { animate })` makes it so. A target is any
// object with `win` and `width`; two targets are the same strip when both match.
function createSqueezer({ apply, openDelay = 150, closeDelay = 250, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let current = null; // what the dock shows now
  let wanted = null;  // what it will show once the pending change runs
  let timer = null;

  const same = (a, b) => (!a && !b) || !!(a && b && a.win === b.win && a.width === b.width);
  function cancel() { if (timer) clearTimer(timer); timer = null; wanted = current; }

  function want(target, { now = false, animate = true } = {}) {
    cancel();
    if (same(target, current)) { current = target || null; wanted = current; return; }
    wanted = target || null;
    const go = () => { timer = null; current = wanted; apply(current, { animate }); };
    if (now) return go();
    timer = setTimer(go, target ? openDelay : closeDelay);
  }

  return {
    want,
    // Keep what's showing (a pending change is dropped): Ask opening waits
    // for its slide to start before it docks
    hold: cancel,
    // The strip a window's panel holds or is about to
    wanted: () => wanted,
    current: () => current,
    pending: () => !!timer,
  };
}

module.exports = { stripFor, createSqueezer, LEAD, DEFAULT_WIDTH };
