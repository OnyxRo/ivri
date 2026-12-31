// Ivri Home: an ordinary window that lists every tool and shows the full
// apps (Actual, Stirling-PDF) inside itself, in a view under the Home bar.
const path = require("path");
const { BrowserWindow, WebContentsView, ipcMain, shell, session } = require("electron");
const { attachFind } = require("./find");
const { reloadKeepingScroll, isReloadKey } = require("./keep-scroll");
const { createWallpaper } = require("./wallpaper");
const { createHomeTab } = require("./home-tab");
const { createWinApps } = require("./winapps");

const PARTITION = "persist:ivri-home-apps";

// Space the Home page keeps for itself around an open app: the capsule on
// the left and the app bar on top (must match home/index.html)
const INSET = { left: 80, top: 60, right: 12, bottom: 12 };

// Gmail and Google Calendar open in Chrome (google app), not inside Home:
// Google won't let you sign in inside an embedded app window.
const WEB = {};

// Ivri's own full-screen tools, shown inside Home under the app bar (with
// Back) like the self-hosted apps. The bar's pop-out button opens one in its
// own window instead, through the app's "open" method, or `popout` when the
// tool says otherwise. A tool can be opened on one thing (an email):
// the page gets it as its #hash, or as "local:show" when it's already open.
const LOCAL = {
  beacon: { file: "apps/beacon/window/index.html", preload: "apps/beacon/window/preload.js" },
  // What the assistant can use on this PC, and how (app/infrastructure)
  infrastructure: { file: "apps/infrastructure/window/index.html", preload: "apps/infrastructure/window/preload.js", popout: () => ["infrastructure", "openFolder", []] },
  // The mail reader: one Gmail thread. Its pop-out opens the thread in Gmail in Chrome.
  mail: { file: "apps/google/reader/index.html", preload: "apps/google/reader/preload.js", popout: (arg) => ["google", "openThread", [arg]], needsArg: true },
};

// What the Home page may ask the platform for
const HOME_CALLS = {
  tasks: ["list", "add", "remove", "undo", "highlight", "openMail", "blockSender", "refresh"],
  google: ["unread", "inbox", "archive", "unarchive", "markRead", "openThread", "block", "unblock", "blocked", "upcoming", "status", "signIn", "setCalendar", "openGmail", "openCalendar", "openUrl", "openSetup", "useClientFile", "setClient",
    "message", "attachment", "compose"],
};
// Key names in before-input-event that sendInputEvent spells differently
const KEY_NAMES = { ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", " ": "Space" };

// Moves the keyboard into an app view and replays the key there. Ctrl+F
// stays with Home (its find bar). Returns whether the key was passed on.
function passKey(e, input, wc) {
  if (input.type !== "keyDown" && input.type !== "keyUp") return false;
  if ((input.control || input.meta) && input.key.toLowerCase() === "f") return false;
  if (["Shift", "Control", "Alt", "Meta", "CapsLock", "Dead", "Process", "Unidentified"].includes(input.key)) return false;
  e.preventDefault();
  if (!wc.isFocused()) wc.focus();
  const modifiers = ["shift", "control", "alt", "meta"].filter((m) => input[m]);
  const keyCode = KEY_NAMES[input.key] || input.key;
  wc.sendInputEvent({ type: input.type, keyCode, modifiers });
  // Plain characters also need a char event, which is what types the letter
  if (input.type === "keyDown" && input.key.length === 1 && !input.control && !input.alt && !input.meta) {
    wc.sendInputEvent({ type: "char", keyCode, modifiers });
  }
  return true;
}

// skin(id): CSS for the trimmed Ivri look of an app page (core/app-skins.js), or null
function createHome({ appDir, servers, log, callApp, screen, listApps = true, onRestart = null, skin = null }) {
  let win = null;
  // Wallpaper mode: Home is the desktop background (wallpaper.js) rather than a window
  const wallpaper = screen ? createWallpaper({ log, screen, onLost: () => setTimeout(reattach, 1500) }) : null;
  let asWallpaper = false;
  // The wallpaper isn't a window Windows lists, so a stand-in puts it in Alt+Tab
  const homeTab = wallpaper ? createHomeTab({ log, screen, icon: path.join(appDir, "..", "home", "icon.ico"), showDesktop: () => show() }) : null;
  let quitting = false;
  const views = new Map(); // id -> WebContentsView
  const args = new Map(); // id -> what a local tool was opened on
  let current = null;
  let find = null;
  // Installed Windows apps for Home's search box; listed in the background after startup
  const userData = require("electron").app.getPath("userData");
  const winApps = createWinApps({ userData, log });
  if (listApps) setTimeout(() => { winApps.list().catch(() => {}); }, 20000);

  function layout() {
    if (!win || !current) return;
    const v = views.get(current);
    if (!v) return;
    const [w, h] = win.getContentSize();
    v.setBounds({ x: INSET.left, y: INSET.top, width: Math.max(0, w - INSET.left - INSET.right), height: Math.max(0, h - INSET.top - INSET.bottom) });
  }

  // Every app page shares one saved session (cookies, local storage), kept in
  // the Ivri data folder, so a sign-in survives going back and restarting.
  // Each app keeps a fixed address, which is what the saved logins belong to.
  const appSession = () => session.fromPartition(PARTITION);
  function flush() {
    try { appSession().flushStorageData(); appSession().cookies.flushStore().catch(() => {}); } catch {}
  }

  function send(msg) { if (win && !win.isDestroyed()) win.webContents.send("home:status", msg); }

  function hideCurrent() {
    if (!current) return;
    const v = views.get(current);
    if (find && v) find.clear(v.webContents);
    if (v) win.contentView.removeChildView(v);
    flush();
    if (!WEB[current] && !LOCAL[current]) servers.release(current);
    current = null;
  }

  // sub: a page inside the app, like "/bank-sync" for Actual's bank sync screen
  async function openApp(id, sub) {
    sub = typeof sub === "string" && /^\/[\w\-/]*$/.test(sub) ? sub : "";
    if (LOCAL[id]) return openLocal(id, sub ? sub.slice(1) : "");
    if (!servers.has(id) && !WEB[id]) return;
    hideCurrent();
    current = id;
    send({ id, state: "starting" });
    let url;
    try {
      url = WEB[id] || await servers.start(id);
    } catch (err) {
      log.error("app could not start", { id, error: err.message });
      if (current === id) send({ id, state: "error", message: err.message });
      return;
    }
    if (current !== id || !win) return; // went back while it was starting
    let v = views.get(id);
    if (!v) {
      v = new WebContentsView({
        webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      v.setBorderRadius(14);
      v.setBackgroundColor("#00000000");
      // Links that leave the app open in the normal browser
      v.webContents.setWindowOpenHandler(({ url: u }) => {
        if (!u.startsWith(url)) shell.openExternal(u);
        return { action: u.startsWith(url) ? "allow" : "deny" };
      });
      v.webContents.on("did-fail-load", (_e, code, desc, failedUrl, isMain) => {
        if (isMain && code !== -3) send({ id, state: "error", message: desc });
      });
      if (find) find.watch(v.webContents);
      // The Ivri look, added again on every page load (setting home.bareApps)
      v.webContents.on("dom-ready", () => {
        const css = skin ? skin(id) : null;
        if (css) v.webContents.insertCSS(css).catch((err) => log.warn("app skin failed", { id, error: err.message }));
      });
      // Ctrl+R reloads the app where you were
      v.webContents.on("before-input-event", (e, input) => {
        if (isReloadKey(input)) { e.preventDefault(); reloadKeepingScroll(v.webContents, { log }); }
      });
      v.webContents.loadURL(sub ? url.replace(/\/$/, "") + sub : url);
      views.set(id, v);
    }
    else if (sub) v.webContents.loadURL(url.replace(/\/$/, "") + sub);
    win.contentView.addChildView(v);
    layout();
    send({ id, state: "ready" });
  }

  function openLocal(id, arg = "") {
    const L = LOCAL[id];
    if (L.needsArg && !arg) return;
    hideCurrent();
    current = id;
    if (!win) return;
    let v = views.get(id);
    if (v && arg) v.webContents.send("local:show", arg);
    if (arg) args.set(id, arg);
    if (!v) {
      v = new WebContentsView({
        webPreferences: { ...(L.preload ? { preload: path.join(appDir, L.preload) } : {}), contextIsolation: true, nodeIntegration: false, sandbox: false },
      });
      v.setBorderRadius(14);
      v.setBackgroundColor("#10121c");
      v.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: "deny" }; });
      v.webContents.on("will-navigate", (e, url) => { if (/^https?:/i.test(url)) { e.preventDefault(); shell.openExternal(url); } });
      v.webContents.on("before-input-event", (e, input) => { if (isReloadKey(input)) { e.preventDefault(); v.webContents.reload(); } });
      if (find) find.watch(v.webContents);
      v.webContents.loadFile(path.join(appDir, L.file), arg ? { hash: arg } : undefined);
      views.set(id, v);
    }
    win.contentView.addChildView(v);
    layout();
    v.webContents.focus();
    send({ id, state: "ready" });
  }

  // The pop-out button: the tool leaves Home and opens in its own window
  async function popOut() {
    const id = current;
    if (!id || !LOCAL[id] || !callApp) return false;
    hideCurrent();
    const v = views.get(id);
    const arg = args.get(id) || "";
    if (v) { views.delete(id); args.delete(id); v.webContents.close(); }
    send({ state: "home" });
    const L = LOCAL[id];
    if (L.popout) await callApp(...L.popout(arg));
    else await callApp(id, "open", arg ? [arg] : []);
    return true;
  }

  // Switch Home to a local tool, opened on one thing (sub: "/<id>")
  function enter(id, sub = "") {
    if (!LOCAL[id] || !win || win.isDestroyed()) return false;
    const s = typeof sub === "string" && /^\/[\w\-/]*$/.test(sub) ? sub : "";
    const go = () => win.webContents.send("home:event", "home:enter", { id, sub: s });
    if (win.webContents.isLoading()) win.webContents.once("did-finish-load", go); else go();
    return true;
  }

  function closeApp() {
    hideCurrent();
    send({ state: "home" });
  }

  // Server stopped after sitting idle: drop its view so it reloads fresh
  function forget(id) {
    const v = views.get(id);
    if (!v) return;
    if (current === id) return;
    views.delete(id);
    v.webContents.close();
  }

  ipcMain.handle("home:open-app", (_e, id, sub) => openApp(id, sub));
  ipcMain.handle("home:installed", (_e, id) => (servers.installed ? servers.installed(String(id)) : { ok: true, missing: "" }));
  ipcMain.handle("home:close-app", () => closeApp());
  ipcMain.handle("home:pop-out", () => popOut());
  // A tool inside Home sends you to another one : the Home page switches over, so its bar follows along
  ipcMain.handle("home:enter", (_e, id, sub) => enter(id, sub));
  ipcMain.handle("home:call", async (_e, appId, method, ...args) => {
    if (!callApp || !(HOME_CALLS[appId] || []).includes(method)) throw new Error(`Home can't call ${appId}.${method}`);
    return callApp(appId, method, args);
  });
  ipcMain.handle("home:external", (_e, url) => { if (/^https:\/\//i.test(String(url))) shell.openExternal(url); return true; });
  // Tech help card: Windows' Quick Assist, and the text to send the person being helped
  ipcMain.handle("home:quick-assist", () => { shell.openExternal("ms-quick-assist:"); return true; });
  ipcMain.handle("home:copy", (_e, text) => { require("electron").clipboard.writeText(String(text).slice(0, 4000)); return true; });
  ipcMain.handle("home:win-apps", () => winApps.list());
  ipcMain.handle("home:launch", (_e, id) => winApps.launch(id));
  ipcMain.handle("home:reload-app", () => { const v = current && views.get(current); if (v) reloadKeepingScroll(v.webContents, { log }); });
  // Home's restart button: quit and reopen all of Ivri (main.js restartIvri)
  ipcMain.handle("home:restart", () => { if (onRestart) setTimeout(() => onRestart("home button"), 150); return !!onRestart; });

  // As the wallpaper, "showing" Home means showing the desktop it sits on
  function show({ maximize = false, byUser = false } = {}) {
    // You clicked Home on the rail: tell the page .
    // Other calls (the Alt+Tab stand-in's timer, reattaching) don't count.
    if (byUser && win && !win.isDestroyed()) { log.info("home button"); win.webContents.send("home:event", "home:shown"); }
    if (asWallpaper) {
      if (win && !win.isDestroyed()) {
        // Helper gone: bring it back first, then show the desktop
        if (!wallpaper.showDesktop()) reattach().then((ok) => { if (ok) wallpaper.showDesktop(); });
        return win;
      }
      return showWallpaper();
    }
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      if (maximize) win.maximize();
      // A test copy (core/testmode.js) never takes focus from the real desktop
      if (require("./testmode").on) win.showInactive(); else { win.show(); win.focus(); }
      return win;
    }
    create({
      width: 1180, height: 820, minWidth: 720, minHeight: 520,
      icon: path.join(appDir, "..", "home", "icon.ico"), autoHideMenuBar: true,
    });
    win.once("ready-to-show", () => { if (maximize) win.maximize(); if (require("./testmode").on) win.showInactive(); else win.show(); });
    return win;
  }

  // Home as the desktop background: a borderless window over the whole
  // screen that wallpaper.ps1 moves into the desktop. If Explorer or the
  // helper drops it, it comes back.
  function showWallpaper() {
    asWallpaper = true;
    if (win && !win.isDestroyed()) return win;
    const b = screen.getPrimaryDisplay().workArea;
    create({ ...b, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, skipTaskbar: true, focusable: true });
    const w = win;
    w.once("ready-to-show", async () => {
      w.showInactive();
      attaching = true;
      const ok = await wallpaper.attach(w);
      attaching = false;
      if (ok && asWallpaper) wallpaper.followTab(homeTab.open());
      if (!ok && !w.isDestroyed()) {
        log.warn("wallpaper mode failed, Home opens as a window");
        asWallpaper = false;
        w.once("closed", () => show({ maximize: true }));
        w.close();
      }
    });
    w.on("closed", () => {
      if (asWallpaper && !quitting) setTimeout(() => { if (asWallpaper && !quitting && !win) showWallpaper(); }, 3000);
    });
    return w;
  }

  // The helper (wallpaper.ps1) passes every click and key to Home, so if it
  // stops, Home sits there deaf. Put it back. After 4 failures in 2 minutes
  // Home gives up on the desktop and opens as a normal window instead.
  let attaching = false;
  let failures = [];
  async function reattach() {
    if (!wallpaper || !asWallpaper || quitting || attaching || wallpaper.active()) return wallpaper ? wallpaper.active() : false;
    if (!win || win.isDestroyed()) return false;
    attaching = true;
    log.info("wallpaper helper restarting");
    const ok = await wallpaper.attach(win);
    attaching = false;
    if (ok) { if (homeTab) wallpaper.followTab(homeTab.open()); return true; }
    failures = failures.filter((t) => Date.now() - t < 120000).concat(Date.now());
    if (failures.length >= 4 && win && !win.isDestroyed()) {
      log.warn("wallpaper keeps failing, Home opens as a window");
      failures = [];
      stopWallpaper();
      setTimeout(() => show({ maximize: true }), 500);
    } else setTimeout(reattach, 5000);
    return false;
  }
  // Belt and braces: check every 15 seconds
  if (wallpaper) setInterval(() => { if (asWallpaper && win && !win.isDestroyed() && !attaching && !wallpaper.active()) reattach(); }, 15000).unref();

  function stopWallpaper() {
    asWallpaper = false;
    if (homeTab) homeTab.close();
    if (wallpaper) wallpaper.detach();
    if (win && !win.isDestroyed()) win.close();
  }

  function create(opts) {
    win = new BrowserWindow({
      title: "Ivri Home", backgroundColor: "#eef0f8", show: false, ...opts,
      webPreferences: { preload: path.join(appDir, "home-preload.js"), contextIsolation: true, nodeIntegration: false },
    });
    win.setMenu(null);
    find = attachFind(win, () => (current && views.get(current) ? views.get(current).webContents : null));
    for (const v of views.values()) find.watch(v.webContents);
    win.loadFile(path.join(appDir, "..", "home", "index.html"));
    // Wallpaper typing check: notes (at most once a minute) that keys reach the page
    let keyNoted = 0;
    win.webContents.on("before-input-event", (e, input) => {
      // Ctrl+R: reload the open app (or Home itself) and keep your place
      if (isReloadKey(input)) {
        e.preventDefault();
        const open = current && views.get(current);
        reloadKeepingScroll(open && !open.webContents.isDestroyed() ? open.webContents : win.webContents, { log });
        return;
      }
      // An app (Actual, Paperless...) is open: Home's own page has no text
      // boxes then, so a key landing here belongs to the app. As the
      // wallpaper, Windows hands the keyboard to Home's page rather than the
      // app view you clicked, which left Actual unable to take typing.
      const v = current && views.get(current);
      if (v && !v.webContents.isDestroyed() && passKey(e, input, v.webContents)) return;
      if (!asWallpaper || input.type !== "keyDown" || Date.now() - keyNoted < 60000) return;
      keyNoted = Date.now();
      log.info("wallpaper Home got a key", { focused: win.webContents.isFocused() });
    });
    win.on("resize", layout);
    win.on("close", flush);
    win.on("closed", () => {
      for (const [id, v] of views) { if (!WEB[id]) servers.release(id); try { v.webContents.close(); } catch {} }
      views.clear(); args.clear(); current = null; win = null;
    });
  }

  // Debug: open an app and save what Home and the app view draw
  async function debugShot(id, outDir, delay = 8000) {
    const fs = require("fs");
    show();
    await new Promise((r) => win.webContents.once("did-finish-load", r));
    await win.webContents.executeJavaScript(`document.querySelector('[data-app="${id}"]').click()`);
    const until = Date.now() + 120000;
    while (!views.get(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
    await new Promise((r) => setTimeout(r, delay));
    fs.writeFileSync(path.join(outDir, `home-${id}.png`), (await win.webContents.capturePage()).toPNG());
    const v = views.get(id);
    if (v) {
      try { fs.writeFileSync(path.join(outDir, `view-${id}.png`), (await v.webContents.capturePage(undefined, { stayHidden: true })).toPNG()); } catch {}
      // IVRI_HOME_STEPS=<JSON list of scripts> runs each in the app page, 5s apart
      for (const step of JSON.parse(process.env.IVRI_HOME_STEPS || "[]")) {
        try { await v.webContents.executeJavaScript(step); } catch (err) { log.warn("step", { error: err.message }); }
        await new Promise((r) => setTimeout(r, 5000));
      }
      // IVRI_HOME_PROBE=set saves a value and cookie; =get reads them back after a restart
      const probe = process.env.IVRI_HOME_PROBE === "set"
        ? "localStorage.setItem('ivriProbe','kept'); document.cookie='ivriProbe=kept; max-age=31536000; path=/';"
        : "";
      const info = await v.webContents.executeJavaScript(`${probe} ({ title: document.title, url: location.href, probe: { storage: localStorage.getItem('ivriProbe'), cookie: document.cookie.includes('ivriProbe=kept') }, text: document.body.innerText.slice(0, 300) })`);
      fs.writeFileSync(path.join(outDir, `view-${id}.json`), JSON.stringify({ bounds: v.getBounds(), ...info }, null, 2));
    }
  }

  // The look setting changed: reload the open app pages so it shows (or goes)
  function restyle() {
    for (const [id, v] of views) { if (LOCAL[id]) continue; try { if (!v.webContents.isDestroyed()) v.webContents.reload(); } catch {} }
  }

  // appOpen: an app (Actual, Paperless...) is showing, so reloading the Home page would lose its place
  function quit() { quitting = true; if (homeTab) homeTab.close(); if (wallpaper) wallpaper.detach(); }

  // Show Home and open a local tool in it (the overlay's Tasks panel opening an email)
  function showWith(id, sub) {
    show({ byUser: true });
    return enter(id, sub);
  }

  return { show, showWith, enter, showWallpaper, stopWallpaper, quit, restyle, isWallpaper: () => asWallpaper, forget, flush, debugShot, window: () => win, appOpen: () => !!current };
}

module.exports = { createHome, INSET, WEB, LOCAL };
