// Ivri overlay: one transparent, always-on-top window over the primary
// display. Clicks pass through to whatever is underneath, except where the
// renderer reports that the pointer is over the capsule, a tab or a panel.
//
// The tools themselves are apps in app/apps/<id>/, loaded by the platform in
// core/platform.js. See ARCHITECTURE.md.
// Test mode (IVRI_TEST=1) patches Electron and Node before anything else
// loads, so no module gets the real shell, network or spawn first
const testmode = require("./core/testmode");
testmode.install();
const path = require("path");
const fs = require("fs");
const {
  app, BrowserWindow, screen, ipcMain, session, desktopCapturer,
  Tray, Menu, nativeImage, globalShortcut, dialog, shell, clipboard, powerMonitor, Notification, webContents,
} = require("electron");
const { createPlatform } = require("./core/platform");
const { followSetting, loginItemOptions } = require("./core/autostart");
const jobtask = require("./core/jobtask");
const { writeJSON } = require("./core/fsx");
const { createServers } = require("./core/servers");
const { skinFor } = require("./core/app-skins");
const { createHome } = require("./core/home");
const { createDock } = require("./core/dock");
const { stripFor, createSqueezer } = require("./core/squeeze");
const screens = require("./core/screens");
const { createMonitor } = require("./core/monitor");
const { createCamera } = require("./core/camera");
const { createGuard } = require("./core/guard");
const { createWslWarm } = require("./core/wsl-warm");
const { createFullscreenWatch, displayIdsFor } = require("./core/fullscreen");


// Test mode (IVRI_TEST=1, the UI harness in test/ui/): a sealed copy. It
// needs its own user data folder, and core/testmode.js turns off everything
// that reaches outside it (see the TEST checks below).
const TEST = testmode.on;
if (TEST && !process.env.IVRI_USER_DATA) {
  console.error("IVRI_TEST=1 needs IVRI_USER_DATA pointed at a scratch folder");
  process.exit(2);
}

// Debug: IVRI_USER_DATA=<folder> keeps settings, data and the log somewhere
// else (and lets a second copy run next to the normal one)
if (process.env.IVRI_USER_DATA) app.setPath("userData", path.resolve(process.env.IVRI_USER_DATA));
// Test mode: Downloads, Documents, Desktop and %APPDATA% point inside the
// test profile, so nothing reads your real files (Files' Recent list) or
// writes next to them (Espanso's config)
if (TEST && process.env.IVRI_USER_DATA) {
  const sandbox = path.join(path.resolve(process.env.IVRI_USER_DATA), "home");
  for (const [name, sub] of [["downloads", "Downloads"], ["documents", "Documents"], ["desktop", "Desktop"]]) {
    fs.mkdirSync(path.join(sandbox, sub), { recursive: true });
    app.setPath(name, path.join(sandbox, sub));
  }
  process.env.APPDATA = path.join(sandbox, "AppData", "Roaming");
  fs.mkdirSync(process.env.APPDATA, { recursive: true });
}

// A second copy (a shortcut clicked while Ivri runs) hands its arguments to
// the running one and leaves at once, before it opens anything of its own
const primary = app.requestSingleInstanceLock();
if (!primary) app.exit(0);
// Windows groups Ivri windows under this ID, matching the pinned and desktop shortcuts
app.setAppUserModelId("Ivri.Ivri");

let win = null;
let tray = null;
let platform = null;
let servers = null;
let home = null;
let dock = null;
let dockBase = null; // the overlay's bounds from before docking, held while docked
let dockWin = null;  // the rail window Ask docked from (main or an extra screen's)
let guard = null;
let wslWarm = null;
let hiddenByUser = false; // Ctrl+Alt+O or the tray hid the overlay on purpose
// Fullscreen apps (setting overlay.hideInFullscreen, core/fullscreen.js): a
// rail steps aside while a video, slideshow or game is fullscreen on its
// screen. fsKeys: those monitors (physical pixel rects); fsHidden: the rail
// windows hidden for one, shown again when it ends
let fsWatch = null;
let fsKeys = new Set();
let fsHidden = new WeakSet();
let fsIgnored = new Set(); // monitors you brought the rail back on yourself, until their fullscreen app ends
let fsMainWas = false;
let releaseStrip = null; // lets go of a squeeze strip a rail window holds (set once squeeze is wired)
// Overlay panels open right now, per window (webContents id): the main rail
// and the extra rails each have their own, and a window that reloads or
// closes takes its panels with it
const panelsBy = new Map();
const anyPanelOpen = () => [...panelsBy.values()].some((s) => s.size > 0);
function holdOverlay() {
  const w = dockWin || win;
  if (!w || w.isDestroyed() || !dockBase) return;
  const b = w.getBounds();
  if (b.x !== dockBase.x || b.y !== dockBase.y || b.width !== dockBase.width || b.height !== dockBase.height) {
    w.setBounds(dockBase);
    if (holdNoted++ < 3) platform?.log.child("dock").info("overlay put back", { was: b, now: w.getBounds() });
  }
}
// Windows moves the overlay over when the strip appears, sometimes after the
// move events have already come and gone, so it's checked every second too
let holdTimer = null, holdNoted = 0;
function holdWhileDocked(on) {
  clearInterval(holdTimer); holdTimer = null;
  if (on) { holdNoted = 0; holdTimer = setInterval(holdOverlay, 1000); }
}
const wantsHome = (argv) => argv.includes("--home");
// Started by the Windows Scheduled Task: run the jobs that are due, then exit
const wantsJobs = (argv) => argv.includes("--run-jobs");
const headless = wantsJobs(process.argv);

// The screen the overlay is on (setting overlay.screen, see core/screens.js).
// A test copy always uses the main display.
let overlayDisplayId = null;
function overlayDisplay() {
  const primary = screen.getPrimaryDisplay();
  if (TEST || !platform) return primary;
  const d = screens.pickDisplay({
    displays: screen.getAllDisplays(), primaryId: primary.id, currentId: overlayDisplayId,
    mode: platform.settings.get("overlay.screen"),
    // Follow mode moves only through followScreen; here it stays where it is
    cursor: null,
  });
  return d || primary;
}
function displayInfo() {
  const d = overlayDisplay();
  return { id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor };
}
// Dock and Home ask this for "the screen", so they open where the rail is
const overlayScreen = { getPrimaryDisplay: () => overlayDisplay(), on: (...a) => screen.on(...a) };

// Puts the overlay on the screen it belongs on, if it isn't there already
function placeOverlay(force = false) {
  if (!win || win.isDestroyed()) return;
  if (dock && dock.active()) return; // never while Ask holds its strip
  const d = overlayDisplay();
  if (!force && d.id === overlayDisplayId) return;
  overlayDisplayId = d.id;
  moveOverlay();
}
// Screens can have different scaling; Windows sometimes sizes a window for the
// old one on the first move, so the bounds are set again a moment later
function moveOverlay() {
  win.setBounds(overlayBounds());
  setTimeout(() => { if (win && !win.isDestroyed() && !(dock && dock.active())) win.setBounds(overlayBounds()); }, 150);
  win.webContents.send("ivri:display-changed");
  applyFullscreen();
}

// Follow mode: the rail moves to the screen the mouse has stayed on for a
// moment, but not while a panel is open or Ask is docked
let followTimer = null, followSince = 0, followTo = null;
function followScreen() {
  clearInterval(followTimer); followTimer = null;
  if (TEST || platform.settings.get("overlay.screen") !== "follow") return;
  followTimer = setInterval(() => {
    if (!win || win.isDestroyed() || anyPanelOpen() || (dock && dock.active())) { followTo = null; return; }
    const all = screen.getAllDisplays();
    if (all.length < 2) return;
    const d = screens.pickDisplay({ displays: all, primaryId: screen.getPrimaryDisplay().id, mode: "follow", cursor: screen.getCursorScreenPoint(), currentId: overlayDisplayId });
    if (!d || d.id === overlayDisplayId) { followTo = null; return; }
    if (followTo !== d.id) { followTo = d.id; followSince = Date.now(); return; }
    if (Date.now() - followSince < screens.DWELL_MS) return;
    followTo = null;
    overlayDisplayId = d.id;
    moveOverlay();
  }, 300);
}

// A test copy has a fixed size, so screenshots match from one machine to the next
const TEST_SIZE = { width: 1366, height: 768 }; // this laptop's screen
function overlayBounds() {
  const { workArea, bounds } = displayInfo();
  if (!TEST) return workArea;
  // From the screen itself, not the work area: the live Ivri's docked Ask
  // shrinks the work area, and the test must not depend on what's open
  return { x: bounds.x, y: bounds.y, ...TEST_SIZE };
}

// Rail screen "every": each screen besides the main overlay's gets its own
// overlay window, with its own capsule and panels. Shared services, so both
// rails see the same data. Ask docks on that screen too; toasts stay on the main
// screen (the page knows it's an extra one from ?extra=1).
const extraWins = new Map(); // display id -> BrowserWindow
function overlayWindows() {
  return [win, ...extraWins.values()].filter((w) => w && !w.isDestroyed());
}
function createExtraWindow(d) {
  const w = new BrowserWindow({
    ...d.workArea,
    transparent: true, backgroundColor: "#00000000", frame: false, hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, title: "Ivri",
    ...(process.platform === "win32" ? { type: "toolbar" } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  w.setAlwaysOnTop(true, "pop-up-menu");
  if (process.env.IVRI_NO_PROTECT !== "1") w.setContentProtection(!platform.settings.get("overlay.showInShares"));
  w.setIgnoreMouseEvents(true, { forward: true });
  w.loadFile(path.join(__dirname, "renderer", "index.html"), { query: { extra: "1" } });
  // The monitor can be scaled differently from the laptop screen, and Windows
  // places a new window by the main screen's scale first. Move it onto the
  // screen while small, then size it there, and check again a moment later.
  const area = () => (screen.getAllDisplays().find((x) => x.id === d.id) || d).workArea;
  const fit = () => {
    if (w.isDestroyed()) return;
    const a = area();
    w.setPosition(a.x + 40, a.y + 40);
    w.setSize(200, 200);
    w.setBounds(a);
  };
  w.once("ready-to-show", () => {
    // A fullscreen app on that screen keeps it hidden until it ends
    if (fullscreenDisplays().has(d.id)) fsHidden.add(w);
    else if (!hiddenByUser) w.showInactive();
    fit();
    [200, 800, 2000].forEach((ms) => setTimeout(() => {
      if (w.isDestroyed()) return;
      const want = area(), b = w.getBounds();
      // A pixel off is rounding between the two screens' scales
      if (Math.abs(b.x - want.x) > 2 || Math.abs(b.y - want.y) > 2 || Math.abs(b.width - want.width) > 2 || Math.abs(b.height - want.height) > 2) {
        platform.log.info("extra rail moved back", { was: b, want });
        fit(); w.webContents.send("ivri:display-changed");
      }
    }, ms));
  });
  w.on("blur", () => w.webContents.send("ivri:blur"));
  // Ask docked from this screen: Windows shoving the rail over is undone
  w.on("move", () => { if (dockWin === w && dockBase && dock && dock.active()) setTimeout(holdOverlay, 0); });
  w.on("resize", () => { if (dockWin === w && dockBase && dock && dock.active()) setTimeout(holdOverlay, 0); });
  w.on("closed", () => { if (extraWins.get(d.id) === w) extraWins.delete(d.id); });
  return w;
}
// Opens, moves and closes the extra rails to match the screens plugged in
function syncExtraWindows() {
  if (TEST || headless || !win || win.isDestroyed()) return;
  const want = platform.settings.get("overlay.screen") === "every"
    ? screen.getAllDisplays().filter((d) => d.id !== overlayDisplayId) : [];
  const ids = new Set(want.map((d) => d.id));
  for (const [id, w] of extraWins) if (!ids.has(id)) { extraWins.delete(id); if (!w.isDestroyed()) w.destroy(); }
  for (const d of want) {
    const w = extraWins.get(d.id);
    if (!w || w.isDestroyed()) extraWins.set(d.id, createExtraWindow(d));
    else if (w === dockWin && dock && dock.active()) continue; // held over Ask's strip
    else {
      const b = w.getBounds(), a = d.workArea;
      if (b.x !== a.x || b.y !== a.y || b.width !== a.width || b.height !== a.height) {
        w.setBounds(a); w.webContents.send("ivri:display-changed");
      }
    }
  }
  platform.log.info("rails", { screens: screen.getAllDisplays().length, extra: extraWins.size });
  applyFullscreen();
}

// ---------- Fullscreen apps ----------
// The Electron display ids a fullscreen app is in front on
function fullscreenDisplays() {
  const keys = new Set([...fsKeys].filter((k) => !fsIgnored.has(k)));
  if (!keys.size) return new Set();
  const displays = screen.getAllDisplays().map((d) => {
    let px;
    try { px = screen.dipToScreenRect(null, d.bounds); }
    catch { const s = d.scaleFactor || 1; px = { x: Math.round(d.bounds.x * s), y: Math.round(d.bounds.y * s), width: Math.round(d.bounds.width * s), height: Math.round(d.bounds.height * s) }; }
    return { id: d.id, px };
  });
  return displayIdsFor(keys, displays);
}
// The screen a rail window belongs to
function railDisplayId(w) {
  if (w === win) return overlayDisplayId;
  for (const [id, x] of extraWins) if (x === w) return id;
  return null;
}
// Hides each rail whose screen a fullscreen app has, and brings back the
// ones whose fullscreen app went away. Hidden means hidden: its panels close
// (Ask too), a squeeze strip it holds is let go, and Notifications keeps new
// items in the tab instead of popping them (core:fullscreen)
function applyFullscreen() {
  if (TEST || !win || win.isDestroyed()) return;
  const full = fullscreenDisplays();
  for (const w of overlayWindows()) {
    const hide = full.has(railDisplayId(w));
    if (hide && !fsHidden.has(w)) {
      fsHidden.add(w);
      w.webContents.send("ivri:fullscreen", true);
      try { releaseStrip?.(w); } catch {}
      w.hide();
    } else if (!hide && fsHidden.has(w)) {
      fsHidden.delete(w);
      w.webContents.send("ivri:fullscreen", false);
      if (!hiddenByUser) w.showInactive();
    }
  }
  fullscreenNotice();
}
// Tells the services (Notifications) whether the main rail is hidden for one
function fullscreenNotice() {
  const main = !!win && fsHidden.has(win);
  if (main === fsMainWas || !platform) return;
  fsMainWas = main;
  platform.bus.emit("core:fullscreen", { main });
}
// You brought Ivri back yourself (Ctrl+Alt+O, the tray, a panel opened):
// it stays up until the next time a fullscreen app starts
function fullscreenOverride() {
  fsIgnored = new Set(fsKeys);
  fsHidden = new WeakSet();
  fullscreenNotice();
}
// Watches while overlay.hideInFullscreen is on; never in a test copy
function followFullscreen() {
  if (TEST || process.platform !== "win32") return;
  const apply = () => {
    if (platform.settings.get("overlay.hideInFullscreen")) {
      if (!fsWatch) fsWatch = createFullscreenWatch({
        log: platform.log.child("fullscreen"),
        onChange: (keys) => {
          if (!fsWatch) return;
          fsKeys = keys;
          fsIgnored = new Set([...fsIgnored].filter((k) => keys.has(k)));
          applyFullscreen();
        },
      });
      fsWatch.start();
    } else if (fsWatch) fsWatch.stop();
  };
  platform.settings.onChange("overlay.hideInFullscreen", apply);
  apply();
}
// The overlay window an IPC message came from (main or extra)
const senderWin = (e) => { const w = e && BrowserWindow.fromWebContents(e.sender); return w && overlayWindows().includes(w) ? w : win; };

function createWindow() {
  overlayDisplayId = overlayDisplay().id;
  const b = overlayBounds();
  win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    transparent: true, backgroundColor: "#00000000", frame: false, hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, title: "Ivri",
    // A tool window on Windows, so the rail doesn't show up as a blank entry in Alt+Tab
    ...(process.platform === "win32" ? { type: "toolbar" } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  // A test copy stays under other windows and can be screenshotted
  if (!TEST) win.setAlwaysOnTop(true, "pop-up-menu");
  guard?.protect(win);
  // Screen shares and screenshots see the overlay when overlay.showInShares is
  // on (the glass goes solid then, so it never refracts itself). Otherwise, and
  // while the teleprompter's reading view is open, it's kept out of capture.
  setShareable(platform.settings.get("overlay.showInShares"));
  win.setIgnoreMouseEvents(true, { forward: true });
  const query = {};
  if (process.env.IVRI_OPEN) query.open = process.env.IVRI_OPEN;
  if (process.env.IVRI_HOVER) query.hover = process.env.IVRI_HOVER;
  if (process.env.IVRI_DEBUG === "1") query.debug = "1";
  win.loadFile(path.join(__dirname, "renderer", "index.html"), { query });
  win.once("ready-to-show", () => {
    win.showInactive();
    // Windows trims a new window to the work area (narrower while the live
    // Ivri has Ask docked); a test copy wants its fixed size regardless
    if (TEST) win.setBounds(overlayBounds());
  });
  // Test mode: the real desktop's focus changes must not close panels mid-test
  if (!TEST) win.on("blur", () => win.webContents.send("ivri:blur"));
  // While Ask is docked, Windows moving the overlay over is undone at once.
  // Here, not at startup, so a window the guard makes again keeps it.
  win.on("move", () => { if (dockWin === win && dockBase && dock && dock.active()) setTimeout(holdOverlay, 0); });
  win.on("resize", () => { if (dockWin === win && dockBase && dock && dock.active()) setTimeout(holdOverlay, 0); });
  // The other screens' rails, once this one has loaded
  win.webContents.once("did-finish-load", () => syncExtraWindows());

  // Debug: IVRI_SHOT=out.png saves what the overlay window draws after a few seconds
  if (process.env.IVRI_DEBUG === "1") {
    win.webContents.on("console-message", (e) => console.log("[renderer]", e.level, e.message));
    win.on("focus", () => console.log("[main] focus"));
    win.on("blur", () => console.log("[main] blur"));
    if (process.env.IVRI_EVAL) win.webContents.once("did-finish-load", () =>
      setTimeout(() => win.webContents.executeJavaScript(process.env.IVRI_EVAL).catch((e) => console.log("[eval]", e.message)), 1500));
  }
  if (process.env.IVRI_SHOT) {
    win.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.IVRI_SHOT, img.toPNG());
        if (process.env.IVRI_SHOT_QUIT === "1") app.quit();
      }, +(process.env.IVRI_SHOT_DELAY || 4000));
    });
  }
}

// Live screen capture feeds the glass. Grant the renderer's request with the
// primary screen, no picker.
function setupCapture() {
  session.defaultSession.setDisplayMediaRequestHandler(async (req, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"] });
      let d = overlayDisplay();
      try {
        const wc = req.frame && webContents.fromFrame(req.frame);
        const w = wc && BrowserWindow.fromWebContents(wc);
        if (w && w !== win && extraWins.size) d = screen.getDisplayMatching(w.getBounds());
      } catch {}
      const id = String(d.id);
      callback({ video: sources.find((s) => s.display_id === id) || sources[0] });
    } catch {
      callback({});
    }
  });
}

// 16x16 accent dot for the tray, drawn as raw BGRA pixels
function trayIcon() {
  const size = 16, buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      const a = Math.max(0, Math.min(1, 6.5 - d));
      const i = (y * size + x) * 4;
      buf[i] = 0xbf * a; buf[i + 1] = 0x6c * a; buf[i + 2] = 0x79 * a; buf[i + 3] = 255 * a;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function toggleVisible() {
  if (!win) return;
  if (win.isVisible()) { hiddenByUser = true; overlayWindows().forEach((w) => w.hide()); } else { hiddenByUser = false; fullscreenOverride(); overlayWindows().forEach((w) => w.showInactive()); }
}
function showOverlay() {
  if (!win) return;
  hiddenByUser = false;
  fullscreenOverride();
  overlayWindows().forEach((w) => w.showInactive());
}

// Ask the renderer to open a panel (tray menu, talk to Ask). It opens on the
// rail where that panel is already open, otherwise on the rail of the screen
// the mouse is on. display: an extra rail's display id, or null for the main one.
function railFor(id) {
  const live = [...extraWins.entries()].filter(([, w]) => w && !w.isDestroyed());
  if (!live.length) return null;
  const hasOpen = (w) => (panelsBy.get(w.webContents.id) || new Set()).has(id);
  if (win && !win.isDestroyed() && hasOpen(win)) return null;
  const already = live.find(([, w]) => hasOpen(w));
  if (already) return already[0];
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  return live.some(([did]) => did === d.id) ? d.id : null;
}
function openApp(id, options) {
  if (!win) return;
  if (!win.isVisible()) showOverlay();
  platform.bus.emit("core:open", { id, options, display: TEST ? null : railFor(id) }, { toRenderer: true });
}

function buildTrayMenu() {
  const homepage = platform.settings.get("fullApps.homepage");
  return Menu.buildFromTemplate([
    { label: "Show or hide (Ctrl+Alt+O)", click: toggleVisible },
    { label: "Open Ivri Home", click: () => home && home.show() },
    { label: "Settings", click: () => openApp("settings") },
    ...(homepage ? [{ label: "Open Homepage", click: () => platform.openFullApp("homepage").catch(() => {}) }] : []),
    { label: "Reload", click: () => win && win.reload() },
    { type: "separator" },
    { label: "Quit Ivri", click: () => app.quit() },
  ]);
}

function setupTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("Ivri");
  tray.setContextMenu(buildTrayMenu());
  // A click brings the overlay back; hiding is Ctrl+Alt+O or the menu
  tray.on("click", showOverlay);
  platform.settings.onChange("fullApps.homepage", () => tray && tray.setContextMenu(buildTrayMenu()));
}

// ---------- Reminder shortcut (off until you set one) ----------
// Settings, Reminders: a global shortcut that opens the Notifications tab
// with the cursor in "Remind me to...". Empty means none, so it can't clash
// with another app's keys unless you choose it.
let reminderKey = null;
function followReminderShortcut() {
  const { settings, log } = platform;
  const apply = () => {
    if (reminderKey) { try { globalShortcut.unregister(reminderKey); } catch {} reminderKey = null; }
    const accel = accelerator(settings.get("apps.notify.hotkey"));
    if (!accel || accel === "Control+Alt+O") return;
    try {
      if (globalShortcut.register(accel, () => openApp("notify", { add: true }))) { reminderKey = accel; log.info("reminder shortcut", { key: accel }); }
      else log.warn("reminder shortcut is taken by another app", { key: accel });
    } catch (err) { log.warn("reminder shortcut not understood", { key: accel, error: err.message }); }
  };
  settings.onChange("apps.notify.hotkey", apply);
  apply();
}
// ---------- Ask ready to type (setting typeToOpen.shortcut) ----------
// A global shortcut, Ctrl+Alt+Space unless changed, that opens Ask on Quick
// ask with the cursor in its box (or just puts it there when Ask is open).
// Another app already holding the keys is logged and shown in Settings.
let askKey = null;
function followAskShortcut() {
  const { settings, log } = platform;
  const status = (value) => platform.setStatus("typeToOpen.shortcut", value);
  const apply = () => {
    if (askKey) { try { globalShortcut.unregister(askKey); } catch {} askKey = null; }
    const accel = accelerator(settings.get("typeToOpen.shortcut"));
    if (!accel) return status({ ok: true, key: "" });
    // Ivri's own shortcuts keep their keys
    const reminder = accelerator(settings.get("apps.notify.hotkey"));
    if (accel === "Control+Alt+O" || accel === reminder) {
      log.warn("Ask shortcut is one of Ivri's own", { key: accel });
      return status({ ok: false, key: accel, error: "Ivri already uses those keys" });
    }
    try {
      if (globalShortcut.register(accel, () => openApp("chat", { typing: true }))) {
        askKey = accel;
        log.info("Ask shortcut", { key: accel });
        status({ ok: true, key: accel });
      } else {
        log.warn("Ask shortcut is taken by another app", { key: accel });
        status({ ok: false, key: accel, error: "Another app already uses those keys" });
      }
    } catch (err) {
      log.warn("Ask shortcut not understood", { key: accel, error: err.message });
      status({ ok: false, key: accel, error: "Ivri doesn't understand that shortcut" });
    }
  };
  settings.onChange("typeToOpen.shortcut", apply);
  // The reminder shortcut changing may free or take these keys
  settings.onChange("apps.notify.hotkey", apply);
  apply();
}
// "ctrl + alt + r" or "Win+Shift+R" to Electron's "Control+Alt+R" / "Super+Shift+R"
function accelerator(text) {
  const names = { ctrl: "Control", control: "Control", alt: "Alt", shift: "Shift", win: "Super", windows: "Super", super: "Super", cmd: "Super" };
  const parts = String(text || "").split("+").map((p) => p.trim()).filter(Boolean);
  return parts.map((p) => names[p.toLowerCase()] || (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1))).join("+");
}

// ---------- Window IPC (not app specific) ----------
ipcMain.handle("ivri:display", (e) => {
  const w = senderWin(e);
  if (w === win) return displayInfo();
  const d = screen.getDisplayMatching(w.getBounds());
  return { id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor };
});
// Where the pointer is, relative to the overlay. The overlay asks for this
// while the capsule is out, because forwarded mouse moves can stop arriving
// once the window has been clicked and holds focus.
ipcMain.handle("ivri:cursor", (e) => {
  // A test copy goes by the test's pointer, never the real one on the desk
  if (!win || TEST) return null;
  const p = screen.getCursorScreenPoint(), b = senderWin(e).getBounds();
  return { x: p.x - b.x, y: p.y - b.y };
});
// A test copy keeps letting the real mouse through: switching it makes
// Windows report a mouse-leave (the real pointer is elsewhere), which would
// cut the test's hover short
ipcMain.on("ivri:interactive", (e, on) => {
  if (win && !TEST) senderWin(e).setIgnoreMouseEvents(!on, { forward: true });
});
// A test copy never takes the keyboard from whatever is on screen
// The overlay page says when it may be captured: the setting is on and the
// teleprompter's reading view is closed
function setShareable(on) {
  if (!win || TEST || process.env.IVRI_NO_PROTECT === "1") return;
  overlayWindows().forEach((w) => w.setContentProtection(!on));
}
// Each rail's page reports for its own window: an extra rail loading must not
// make the main one capturable while its reading view is open
ipcMain.on("ivri:shareable", (e, on) => {
  if (!win || TEST || process.env.IVRI_NO_PROTECT === "1") return;
  const w = senderWin(e);
  if (w && !w.isDestroyed()) w.setContentProtection(!on);
});
ipcMain.on("ivri:focus", (e) => { if (win && !TEST) senderWin(e).focus(); });
ipcMain.on("ivri:release", (e) => { const w = win && senderWin(e); if (w && !TEST && w.isFocused()) w.blur(); });

// ---------- Updates from GitHub ----------
// Page changes reload the page once its window isn't in use. Main-process
// changes restart Ivri once the computer has sat idle for 3 minutes.
const pendingReload = new Set();
let reloadTimer = null;
function reloadPages() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) pendingReload.add(w);
  if (reloadTimer) return;
  reloadTimer = setInterval(() => {
    for (const w of pendingReload) {
      if (w.isDestroyed()) { pendingReload.delete(w); continue; }
      if (w.isFocused()) continue;
      if ((w === win || [...extraWins.values()].includes(w)) && anyPanelOpen()) continue;
      if (home && w === home.window() && home.appOpen()) continue;
      w.webContents.reload();
      pendingReload.delete(w);
    }
    if (!pendingReload.size) { clearInterval(reloadTimer); reloadTimer = null; }
  }, 5000);
}

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  globalShortcut.unregisterAll();
  // Lets go of any key the talk button still holds and stops the key helper
  platform?.stop();
  home?.flush();
  home?.quit();
  servers?.stopAll();
  wslWarm?.stop();
  dock?.off({ animate: false });
  dock?.quit?.();
  const fw = fsWatch; fsWatch = null; fw?.stop();
}

function restartIvri(reason) {
  const hw = home && home.window();
  const withHome = !!(hw && !hw.isDestroyed() && hw.isVisible() && !home.isWallpaper());
  platform.log.info("restarting", { reason, withHome });
  cleanup();
  // Under scripts/ivri.vbs: exit codes 75/76 ask it to start Ivri again
  if (process.env.IVRI_SUPERVISED === "1") { app.exit(withHome ? 76 : 75); return; }
  const args = process.argv.slice(1).filter((a) => a !== "--home");
  if (withHome) args.push("--home");
  process.env.IVRI_RESTARTED = "1"; // the relaunched copy inherits this
  app.relaunch({ args });
  app.exit(0);
}

let restartTimer = null;
function restartWhenIdle() {
  if (restartTimer) return;
  restartTimer = setInterval(() => {
    // Not in the middle of a scheduled job either (a data refresh can take a while)
    if (powerMonitor.getSystemIdleTime() < 180 || anyPanelOpen() || platform.scheduler.running().length) return;
    clearInterval(restartTimer);
    restartIvri("update");
  }, 30000);
}

// ---------- Headless: run due jobs, then exit ----------
// Nothing on screen: no overlay, tray, or Home. App services are
// created (so they register their jobs) but not started. If you start Ivri
// while this runs, the lock is let go and the normal Ivri starts at once;
// per-job lock files keep the two from running the same job.
async function runHeadless() {
  platform = createPlatform({
    userData: app.getPath("userData"),
    appsDir: path.join(__dirname, "apps"),
    rendererDir: path.join(__dirname, "renderer"),
    ipcMain, shell, dialog, clipboard,
    getWindow: () => null,
    getServers: () => servers,
    headless: true,
  });
  const { errors } = platform.start();
  const log = platform.log.child("headless");
  servers = createServers({ appDir: __dirname, userData: app.getPath("userData"), log: platform.log.child("servers"), idleMs: 1000 });
  app.on("second-instance", (_e, argv) => {
    if (wantsJobs(argv)) return;
    log.info("Ivri was opened during a headless run; handing over");
    app.releaseSingleInstanceLock();
    const o = loginItemOptions({ on: true, isPackaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath() });
    try { require("child_process").spawn(o.path, [...o.args, ...argv.filter((a) => a === "--home")], { detached: true, stdio: "ignore" }).unref(); }
    catch (err) { log.error("couldn't start Ivri", { error: err.message }); }
  });
  log.info("headless run", { errors });
  let ran = [];
  try { ran = await platform.scheduler.tick({ only: (j) => j.important }); }
  catch (err) { log.error("headless run failed", { error: err.message }); }
  log.info("headless run done", { ran: ran.map((r) => `${r.id}: ${r.result}`) });
  servers.stopAll();
  await platform.stop();
  app.exit(0);
}

app.whenReady().then(async () => {
  if (!primary) return;
  if (headless) return runHeadless();
  platform = createPlatform({
    userData: app.getPath("userData"),
    appsDir: path.join(__dirname, "apps"),
    rendererDir: path.join(__dirname, "renderer"),
    ipcMain, shell, dialog, clipboard,
    getWindow: () => win,
    getWindows: () => overlayWindows(),
    monitor: TEST ? null : createMonitor({ screen, log: { info: () => {}, warn: () => {} } }),
    camera: TEST ? null : createCamera({ log: { info: () => {}, warn: () => {} } }),
    getServers: () => servers,
    ...(TEST ? { keys: testmode.fakeKeys() } : {}),
    logLevel: process.env.IVRI_DEBUG === "1" ? "debug" : "info",
    echoLog: process.env.IVRI_DEBUG === "1",
  });
  const { apps, errors } = platform.start();
  // An app asking for a person's card in People 
  platform.bus.on("people:show", (p) => { if (p && p.id) openApp("people", { contact: String(p.id) }); });
  platform.log.info("ivri started", { version: app.getVersion(), electron: process.versions.electron, apps, errors, supervised: process.env.IVRI_SUPERVISED === "1" });
  guard = createGuard({ app, log: platform.log.child("guard"), getOverlay: () => win });
  if (!TEST) followSetting({ app, settings: platform.settings, log: platform.log.child("autostart") });

  // Test mode: no screen capture (the glass falls back to solid surfaces,
  // so screenshots don't depend on what's on the real screen), and pages
  // may only load from this machine
  if (TEST) { testmode.guardSession(session.defaultSession); app.on("session-created", (s) => testmode.guardSession(s)); }
  else setupCapture();
  createWindow();
  // A rail hidden for a fullscreen app isn't brought back by the guard either
  guard.watch({ isHiddenByUser: () => hiddenByUser || fsHidden.has(win), recreate: createWindow });
  const testCopy = TEST || process.env.IVRI_USER_DATA || process.env.IVRI_SHOT || process.env.IVRI_HOME_SHOT || process.env.IVRI_NO_UPDATE === "1";
  if (!TEST) {
    setupTray();
  }
  servers = createServers({
    appDir: __dirname, userData: app.getPath("userData"), log: platform.log.child("servers"),
    // Stirling-PDF's trimmed look follows home.bareApps (read at each start)
    setting: (k) => { try { return platform.settings.get(k); } catch { return null; } },
  });
  // Test mode: Home's servers (Actual, Paperless, WSL apps) are shared with
  // the live Ivri, so a test copy never starts, stops or even sees them. Each
  // app Home opens gets a stand-in page on a free local port instead.
  if (TEST) servers = testmode.stubServers(servers);
  // Test mode: no screen, so no wallpaper helper and no Alt+Tab stand-in
  home = createHome({ appDir: __dirname, servers, log: platform.log.child("home"), callApp: platform.callApp, screen: TEST ? null : overlayScreen, listApps: !TEST, onRestart: (why) => restartIvri(why),
    skin: (id) => (platform.settings.get("home.bareApps") ? skinFor(id, __dirname) : null) });
  // Actual and Stirling-PDF in the Ivri look, or as they ship (Stirling's own switches apply at its next start)
  platform.settings.onChange("home.bareApps", () => home.restyle());
  // Ivri Home is the desktop background (setting home.wallpaper), every start
  if (!testCopy && platform.settings.get("home.wallpaper")) home.showWallpaper();
  platform.settings.onChange("home.wallpaper", (on) => { if (on) { home.stopWallpaper(); home.showWallpaper(); } else home.stopWallpaper(); });
  // Home's Today cards refresh when tasks or the Google sign-in change
  for (const ev of ["tasks:changed", "google:changed", "google:mail"]) platform.bus.on(ev, (payload) => {
    const hw = home.window();
    if (hw && !hw.isDestroyed()) hw.webContents.send("home:event", ev, payload);
  });
  servers.onStop((id) => home.forget(id));
  // Scheduled jobs. Catch-up for anything missed while Ivri was closed runs
  // shortly after start; waking from sleep checks again.
  platform.scheduler.start();
  powerMonitor.on("resume", () => setTimeout(() => platform.scheduler.tick().catch(() => {}), 30000));
  if (!testCopy && process.platform === "win32") {
    const taskState = { read: () => platform.stores.for("core").read("windows-task", {}), write: (v) => platform.stores.for("core").write("windows-task", v) };
    const task = jobtask.follow({
      settings: platform.settings, scheduler: platform.scheduler, log: platform.log.child("jobtask"), state: taskState,
      launch: jobtask.launchCommand({ isPackaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath() }),
    });
    // A job turned on or off changes the task's triggers
    let again = null;
    platform.bus.on("core:jobs", () => { clearTimeout(again); again = setTimeout(() => task.apply(), 5000); });
  }
  // The mountain at the top of the capsule opens Ivri Home
  platform.bus.on("core:home", () => home.show({ byUser: true }));
  // An email clicked in the Tasks panel opens in Home's mail reader
  platform.bus.on("tasks:read", (p) => { if (p && /^[\w-]+$/.test(String(p.thread))) home.showWith("mail", "/" + p.thread); });
  // Infrastructure's Set up button: the request waits in Ask for Enter
  platform.bus.on("infrastructure:ask", (p) => { if (p && p.text) openApp("chat", { typed: String(p.text) }); });
  // Home's tool tiles open the real overlay panels (People, Files, Teleprompter...)
  // Type to open: a key typed on Home with no text box focused goes to Ask's
  // Claude Code prompt (home/index.html). Sent one key at a time, in order, so
  // keys typed while Ask is still opening are kept (renderer/type-to-open.js).
  ipcMain.on("home:type-to-ask", (_e, text) => {
    if (!platform.settings.get("typeToOpen.enabled")) return;
    const typed = String(text || "").slice(0, 200);
    if (typed) openApp("chat", { typed });
  });
  ipcMain.handle("home:panel", (_e, id) => {
    const m = platform.manifest(String(id));
    if (!m || !m.panel || !m.panel.script) return false;
    openApp(m.id);
    return true;
  });

  // Squeeze: while a panel is open, other windows make room on the right.
  // Ask docks with its own share of the screen (ask.dock), every other panel
  // with its own width (overlay.squeeze). See core/squeeze.js.
  dock = TEST ? testmode.fakeDock() : createDock({ log: platform.log.child("dock"), screen: overlayScreen });
  const sq = () => platform.settings.get("ask.dock") || platform.settings.get("overlay.squeeze");
  // Started now so it's warm (its C# compiles in ~3s) when a panel first opens
  if (!TEST && sq()) dock.warm?.();
  const docks = (id) => {
    const m = id && platform.manifest(id);
    return !!(m && m.panel && m.panel.dock && platform.settings.get("ask.dock"));
  };
  // The rail window's screen: the main rail's, or the extra rail's own
  const railDisplay = (w) => {
    if (w === win) return displayInfo();
    for (const [id, x] of extraWins) if (x === w) return screen.getAllDisplays().find((d) => d.id === id) || displayInfo();
    return displayInfo();
  };
  // The panel's strip on that screen: measured from the screen's left edge,
  // not the work area, which Ivri's own strip has already narrowed
  const targetFor = (w, id) => {
    const disp = railDisplay(w);
    const full = disp.workArea.x + disp.workArea.width - disp.bounds.x;
    const width = stripFor(platform.manifest(id), (k) => platform.settings.get(k), full);
    return width ? { win: w, id, width, disp } : null;
  };
  const squeezer = createSqueezer({ apply: applyDock });
  // Is this window's panel the one holding (or about to hold) the strip?
  const holds = (w, id) => { const t = squeezer.wanted(); return !!(t && t.win === w && (id == null || t.id === id)); };
  // A fullscreen app hid this rail: its strip goes at once, no slide
  releaseStrip = (w) => { if (holds(w) || dockWin === w) squeezer.want(null, { now: true, animate: false }); };
  // The screen Ask was last opened on, for scripts/open.js: pages Claude Code
  // opens go to that screen (setting ask.tabsOnAskScreen). Screens are
  // numbered left to right, which matches the order Windows reports them in
  const rememberAskScreen = (disp) => {
    try {
      const all = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
      const info = { index: all.findIndex((d) => d.id === disp.id), count: all.length,
        primary: disp.id === screen.getPrimaryDisplay().id, at: Date.now() };
      const dir = path.join(app.getPath("userData"), "data", "core");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "ask-screen.json"), JSON.stringify(info));
    } catch (err) { platform.log.warn("ask screen not saved", { error: err.message }); }
  };
  // "core:panel" straight from the renderer, so it's known which window sent it
  const panelWatched = new WeakSet();
  ipcMain.on("ivri:emit", (e, name, p) => {
    if (name !== "core:panel" || !p || !p.id) return;
    const wc = e.sender, sender = BrowserWindow.fromWebContents(wc);
    let open = panelsBy.get(wc.id);
    if (!open) { open = new Set(); panelsBy.set(wc.id, open); }
    if (!panelWatched.has(wc)) {
      panelWatched.add(wc);
      // A reload or a closed window never reports its panels closing
      const id = wc.id;
      const drop = () => {
        panelsBy.delete(id);
        if (holds(sender) || dockWin === sender) squeezer.want(null, { now: true, animate: false });
      };
      wc.on("did-navigate", drop);
      wc.once("destroyed", drop);
    }
    if (p.open) open.add(p.id); else open.delete(p.id);
    if (!sender) return;
    if (p.id === "chat" && p.open) rememberAskScreen(railDisplay(sender));
    if (p.open) {
      // Ask docks when its slide starts ("core:slide"); until then whatever
      // strip is up stays, so a panel it replaced doesn't undock first
      if (docks(p.id)) return squeezer.hold();
      // The teleprompter's reading view is up (p.squeeze false): no strip
      const t = p.squeeze === false ? null : targetFor(sender, p.id);
      if (t) squeezer.want(t, { animate: !p.reduced });
      else if (holds(sender)) squeezer.want(null, { animate: !p.reduced });
    } else if (holds(sender, p.id) || (holds(sender) && !open.size)) {
      // Closed, or replaced by another panel: undocking waits a moment, so
      // one that opens in its place only resizes the strip. Ask closing with
      // its slide has undocked already; this is the backstop for Ask closing
      // without one (another tool opened in its place, or closed before its
      // slide started while the strip it replaced was still up)
      squeezer.want(null, { animate: !p.reduced });
    }
  });
  // The renderer says when Ask's slide starts, so the windows move with it
  platform.bus.on("core:slide", (p) => {
    if (!p || !docks(p.id)) return;
    // The rail that opened Ask: an extra screen's says which display it's on
    const extra = p.display != null ? extraWins.get(p.display) : null;
    const target = extra && !extra.isDestroyed() ? extra : win;
    if (p.open) {
      const t = targetFor(target, p.id);
      if (t) squeezer.want(t, { now: true, animate: !p.reduced });
    } else if (holds(target, p.id)) squeezer.want(null, { now: true, animate: !p.reduced });
  });
  // A switch turned off while a strip is up lets it go; turned on, the
  // helper warms up for the next panel
  const settingChanged = () => {
    const t = squeezer.wanted();
    if (t && !targetFor(t.win, t.id)) squeezer.want(null, { now: true });
    if (!TEST && sq()) dock.warm?.();
  };
  platform.settings.onChange("overlay.squeeze", settingChanged);
  platform.settings.onChange("ask.dock", settingChanged);
  function applyDock(t, { animate }) {
    const target = t && t.win;
    if (!t) return undock(animate);
    if (!target || target.isDestroyed()) return undock(false);
    // The capsule and the panel belong in the strip, so the overlay keeps
    // covering the whole screen. When the work area shrinks, Windows moves the
    // overlay over with everything else; put it back, and keep it there.
    // Measured from the screen's left edge, not the work area: reopening a
    // panel right after closing it, the last strip may not be released yet,
    // and the overlay would be held to the right, over your windows
    if (dock.active() && dockWin !== target) undock(false);
    dockWin = target;
    const { bounds: sb, workArea: wa } = t.disp;
    // A test copy keeps its fixed size: the real work area changes with the
    // taskbar and the live Ivri's docked Ask, and the screenshots must not
    dockBase = TEST ? overlayBounds() : { x: sb.x, y: wa.y, width: wa.x + wa.width - sb.x, height: wa.height };
    // The strip covers the capsule column (60px, PANEL_LEFT in overlay.js)
    // plus the panel, so the next window starts at the panel's edge
    dock.on(t.width, () => { holdOverlay(); [60, 200, 500].forEach((ms) => setTimeout(holdOverlay, ms)); }, { animate, display: target === win ? null : t.disp });
    holdWhileDocked(true);
  }
  function undock(animate) {
    dock.off({ animate });
    holdWhileDocked(false);
    dockBase = null;
    dockWin = null;
    if (TEST && win && !win.isDestroyed()) win.setBounds(overlayBounds());
  }
  if (process.env.IVRI_HOME_SHOT) {
    // Debug: IVRI_HOME_SHOT=<folder> IVRI_HOME_APP=actual saves Home with that app open, then quits
    home.debugShot(process.env.IVRI_HOME_APP || "actual", process.env.IVRI_HOME_SHOT)
      .catch((err) => platform.log.error("home shot", { error: err.message }))
      .finally(() => app.quit());
  } else if (wantsHome(process.argv)) home.show();
  if (!testCopy) openAtStart();
  // Paperless and Vaultwarden run in WSL; keep its VM up so they open quickly
  if (!testCopy && process.platform === "win32") wslWarm = createWslWarm({ settings: platform.settings, log: platform.log.child("wsl") });
  // Another app holding Ctrl+Alt+O would leave it doing nothing; say so in the log
  if (!TEST && !globalShortcut.register("Control+Alt+O", toggleVisible)) platform.log.warn("Ctrl+Alt+O is taken by another app; use the tray menu to show or hide Ivri");
  if (!TEST) followReminderShortcut();
  if (!TEST) followAskShortcut();
  screen.on("display-metrics-changed", () => {
    if (!win) return;
    // The strip Ask reserves shrinks the work area; the overlay stays put over it
    if (dock && dock.active()) return;
    placeOverlay(true);
  });
  // A monitor plugged in or out: back to the screen the setting picks
  screen.on("display-added", () => { overlayDisplayId = TEST ? overlayDisplayId : null; placeOverlay(true); syncExtraWindows(); });
  screen.on("display-removed", () => { overlayDisplayId = null; placeOverlay(true); syncExtraWindows(); });
  screen.on("display-metrics-changed", () => syncExtraWindows());
  platform.settings.onChange("overlay.screen", () => { overlayDisplayId = null; placeOverlay(true); followScreen(); syncExtraWindows(); });
  if (!TEST) followScreen();
  followFullscreen();
});

// A fresh start (not a restart after an update or a crash) brings up
// Ivri Home maximized and Ask, whose Claude Code tab continues the last chat
function openAtStart() {
  const s = platform.settings;
  if (process.env.IVRI_RESTARTED === "1") return;
  if (s.get("startup.home") && !home.isWallpaper()) home.show({ maximize: true });
  if (s.get("startup.ask")) {
    const go = () => setTimeout(() => openApp("chat"), 1500);
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", go); else go();
  }
}

app.on("second-instance", (_e, argv) => {
  if (headless) return; // runHeadless has its own
  // The Scheduled Task fired while Ivri is up: check the jobs here instead
  if (wantsJobs(argv)) { platform?.scheduler.tick().catch(() => {}); return; }
  if (wantsHome(argv)) { if (home) home.show(); return; }
  showOverlay();
});
app.on("will-quit", cleanup);
// Ivri keeps running in the tray when its windows close; only Quit ends it
app.on("window-all-closed", () => {});
