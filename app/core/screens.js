// Which screen the overlay sits on (setting overlay.screen):
//   every    the main display, plus a second rail on each other screen (main.js)
//   follow   the screen the mouse is on, once it has stayed there a moment
//   main     Windows' main display
//   monitor  the largest screen that isn't the main display (the main one when there's only one)
// Pure, so it can be tested without Electron.

const MODES = ["every", "follow", "main", "monitor"];
const DWELL_MS = 900; // how long the mouse stays on another screen before the rail moves

function inside(d, p) {
  const b = d.bounds;
  return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
}

// displays: Electron Display objects. Returns the one the overlay belongs on.
function pickDisplay({ displays, primaryId, mode, cursor, currentId }) {
  if (!displays || !displays.length) return null;
  const primary = displays.find((d) => d.id === primaryId) || displays[0];
  if (mode === "main" || mode === "every") return primary;
  if (mode === "monitor") {
    const others = displays.filter((d) => d.id !== primary.id);
    if (!others.length) return primary;
    return others.reduce((a, b) => (b.bounds.width * b.bounds.height > a.bounds.width * a.bounds.height ? b : a));
  }
  // follow
  const under = cursor && displays.find((d) => inside(d, cursor));
  if (under) return under;
  return displays.find((d) => d.id === currentId) || primary;
}

module.exports = { MODES, DWELL_MS, pickDisplay, inside };
