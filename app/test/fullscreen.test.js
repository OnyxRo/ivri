const test = require("node:test");
const assert = require("node:assert");
const { fullscreenMonitors, settle, displayIdsFor, QUNS } = require("../core/fullscreen");

// Two screens like this laptop's: 1366x768 and a 2240x1400 monitor to its right
const LAPTOP = [0, 0, 1366, 768], MONITOR = [1366, 0, 3606, 1400];
const OWN = 26048;
const desktop = { h: 1, p: 20072, c: "Progman", r: [0, 0, 3606, 1400], f: "w" };
const taskbar = { h: 2, p: 20072, c: "Shell_TrayWnd", r: [0, 720, 1366, 768], f: "tw" };
const rail = { h: 3, p: OWN, c: "Chrome_WidgetWin_1", r: [0, 0, 1366, 720], f: "twx" };
const maximized = { h: 4, p: 500, c: "Chrome_WidgetWin_1", r: [-3, -3, 1369, 723], f: "zc" };
const video = { h: 5, p: 500, c: "Chrome_WidgetWin_1", r: [0, 0, 1366, 768], f: "z" }; // Chrome fullscreen: no title bar
const sample = (wins, extra = {}) => ({ quns: 5, fg: wins[0] && wins[0].h, monitors: [LAPTOP, MONITOR], wins, ...extra });
const keys = (s) => [...fullscreenMonitors(s, { ownPid: OWN })].sort();

test("fullscreen: a video covering the laptop screen hides only that rail", () => {
  assert.deepEqual(keys(sample([rail, taskbar, video, desktop])), ["0,0,1366,768"]);
});

test("fullscreen: a maximized window with a title bar is not fullscreen", () => {
  assert.deepEqual(keys(sample([rail, taskbar, maximized, desktop])), []);
  // Even with the taskbar set to hide itself, so the window reaches the bottom
  assert.deepEqual(keys(sample([{ ...maximized, r: [-8, -8, 1374, 776] }, desktop])), []);
});

test("fullscreen: the desktop and an empty screen are not fullscreen", () => {
  assert.deepEqual(keys(sample([desktop])), []);
  assert.deepEqual(keys(sample([{ ...desktop, c: "WorkerW" }])), []);
});

test("fullscreen: Ivri's own windows never count", () => {
  // Ivri Home covering the screen, above a fullscreen video: the rail stays
  const home = { h: 9, p: OWN, c: "Chrome_WidgetWin_1", r: [0, 0, 1366, 768], f: "" };
  assert.deepEqual(keys(sample([rail, home, video, desktop])), []);
  // The rail itself covering a screen with an auto-hiding taskbar
  assert.deepEqual(keys(sample([{ ...rail, r: [0, 0, 1366, 768], f: "tw" }, desktop])), []);
});

test("fullscreen: click-through overlays and small always-on-top windows are looked past", () => {
  const overlay = { h: 10, p: 700, c: "CEF-OSC-WIDGET", r: [0, 0, 3606, 1400], f: "twx" };
  const pip = { h: 11, p: 500, c: "Chrome_WidgetWin_1", r: [900, 500, 1300, 700], f: "t" };
  assert.deepEqual(keys(sample([overlay, pip, video, desktop])), ["0,0,1366,768"]);
  // The click-through overlay alone isn't fullscreen
  assert.deepEqual(keys(sample([overlay, desktop])), []);
});

test("fullscreen: a normal window on top of the video brings the rail back", () => {
  const notepad = { h: 12, p: 800, c: "Notepad", r: [100, 100, 700, 600], f: "c" };
  assert.deepEqual(keys(sample([notepad, video, desktop])), []);
});

test("fullscreen: per monitor, a video on the monitor while you work on the laptop", () => {
  const monitorVideo = { ...video, h: 13, r: [1366, 0, 3606, 1400] };
  assert.deepEqual(keys(sample([maximized, monitorVideo, desktop], { fg: maximized.h })), ["1366,0,3606,1400"]);
  // A window a few pixels over the edge from the laptop doesn't cover it
  assert.deepEqual(keys(sample([{ ...maximized, r: [-3, -3, 1372, 723] }, monitorVideo, desktop])), ["1366,0,3606,1400"]);
});

test("fullscreen: PowerPoint, VLC and borderless games", () => {
  const slides = { h: 14, p: 900, c: "screenClass", r: MONITOR, f: "t" };
  // The slideshow on the monitor, the presenter view maximized on the laptop
  assert.deepEqual(keys(sample([taskbar, maximized, slides, desktop])), ["1366,0,3606,1400"]);
  const game = { h: 15, p: 901, c: "UnityWndClass", r: LAPTOP, f: "" };
  assert.deepEqual(keys(sample([game, desktop])), ["0,0,1366,768"]);
});

test("fullscreen: Windows' own fullscreen signal marks the foreground window's screen", () => {
  const game = { h: 16, p: 902, c: "SDL_app", r: [0, 0, 1280, 720], f: "" }; // exclusive mode, smaller than the screen
  assert.deepEqual(keys(sample([game, desktop], { quns: QUNS.D3D_FULL_SCREEN, fg: game.h })), ["0,0,1366,768"]);
  assert.deepEqual(keys(sample([game, desktop], { quns: QUNS.PRESENTATION_MODE, fg: game.h })), ["0,0,1366,768"]);
  // Busy alone doesn't hide for a window that doesn't cover the screen
  assert.deepEqual(keys(sample([game, desktop], { quns: QUNS.BUSY, fg: game.h })), []);
  // ...but does for one that covers it
  assert.deepEqual(keys(sample([video, desktop], { quns: QUNS.BUSY, fg: video.h })), ["0,0,1366,768"]);
  // Never for the desktop or Ivri in front
  assert.deepEqual(keys(sample([desktop], { quns: QUNS.D3D_FULL_SCREEN, fg: desktop.h })), []);
  assert.deepEqual(keys(sample([{ ...rail, f: "t" }, desktop], { quns: QUNS.D3D_FULL_SCREEN, fg: rail.h })), []);
});

test("fullscreen: a maximized window behind a hidden taskbar never hides the rail, whatever the rail makes Windows say", () => {
  // The taskbar hides itself, so maximized covers the whole screen. Windows
  // says busy while the rail is up and stops when it's hidden: both must
  // read the same, or the rail flickers
  const max = { ...maximized, r: [0, 0, 1366, 768] };
  const bar = { ...taskbar, r: [0, 766, 1366, 814], f: "w" };
  assert.deepEqual(keys(sample([rail, max, bar, desktop], { quns: QUNS.BUSY, fg: max.h })), []);
  assert.deepEqual(keys(sample([max, bar, desktop], { fg: max.h })), []);
});

test("fullscreen: a bad or empty sample hides nothing", () => {
  assert.deepEqual(keys(null), []);
  assert.deepEqual(keys({}), []);
  assert.deepEqual(keys({ monitors: [LAPTOP], wins: [{ h: 1 }] }), []);
});

test("settle: the rail follows only after 1.5 s, so alt-tabbing doesn't flicker it", () => {
  const K = "0,0,1366,768";
  let s = settle(null, new Set([K]), 0);
  assert.equal(s.changed, false);
  assert.equal(s.wake, 1500);
  s = settle(s.state, new Set([K]), 1000);
  assert.equal(s.changed, false);
  assert.equal(s.wake, 500);
  s = settle(s.state, new Set([K]), 1500);
  assert.equal(s.changed, true);
  assert.deepEqual([...s.state.stable], [K]);
  assert.equal(s.wake, null);
  // Alt+Tab out and back within a second: nothing changes
  s = settle(s.state, new Set(), 2000);
  assert.equal(s.changed, false);
  s = settle(s.state, new Set([K]), 2900);
  assert.equal(s.changed, false);
  assert.equal(s.state.pending.size, 0);
  s = settle(s.state, new Set(), 4000);
  assert.equal(s.changed, false);
  // Out for good: back after 1.5 s
  s = settle(s.state, new Set(), 5500);
  assert.equal(s.changed, true);
  assert.deepEqual([...s.state.stable], []);
});

test("settle: each monitor settles on its own", () => {
  const A = "a", B = "b";
  let s = settle(null, new Set([A]), 0);
  s = settle(s.state, new Set([A, B]), 1000);
  s = settle(s.state, new Set([A, B]), 1500);
  assert.deepEqual([...s.state.stable], [A]);
  assert.equal(s.wake, 1000);
  s = settle(s.state, new Set([A, B]), 2500);
  assert.deepEqual([...s.state.stable].sort(), [A, B]);
});

test("displayIdsFor: monitors in pixels match Electron's displays", () => {
  const displays = [
    { id: 1, px: { x: 0, y: 0, width: 1366, height: 768 } },
    { id: 2, px: { x: 1366, y: 0, width: 2240, height: 1400 } },
  ];
  assert.deepEqual([...displayIdsFor(new Set(["1366,0,3606,1400"]), displays)], [2]);
  // A pixel of rounding still finds it
  assert.deepEqual([...displayIdsFor(new Set(["0,0,1365,768"]), displays)], [1]);
  assert.deepEqual([...displayIdsFor(new Set(["5000,0,6000,800"]), displays)], []);
});
