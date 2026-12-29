// Test mode (IVRI_TEST=1), used by the UI test harness in test/ui/.
//
// A test copy of Ivri must never reach outside itself: no start with
// Windows, no updater, no app bar docking, no Home as the
// wallpaper, no global hotkeys, no talk-to-Ask listener, no Claude Code
// terminal host, and no calls to Google, Teller, GitHub or anywhere else on
// the internet. main.js checks `on` before each of those. What it would have
// done instead (links opened, keys pressed, requests blocked, IPC calls that
// failed) is written down in `record` so specs can check it.
//
// The record lives on globalThis.__ivriTest in the main process, where
// Playwright's electronApp.evaluate() can read it.
const on = process.env.IVRI_TEST === "1";

const record = {
  opened: [],     // { how: "openExternal" | "openPath" | "showItemInFolder", target }
  blocked: [],    // { url } network requests refused
  keys: [],       // { op, shortcut } key presses the voice app would have sent
  ipcErrors: [],  // { channel, error } IPC handlers that threw or answered { ok: false }
  dock: [],       // { op, fraction } docking that would have happened
  spawned: [],    // { exe, args } programs Ask's terminal would have started
  servers: [],    // { id, url, holder } stand-in servers started for Home's apps
};

const LOCAL = /^(https?:)?\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;
const isLocal = (url) => LOCAL.test(String(url)) || /^(file|data|blob):/i.test(String(url));

// Patch Electron and Node so nothing leaves the machine. Call once, early.
function install() {
  if (!on || globalThis.__ivriTest) return record;
  globalThis.__ivriTest = record;
  const electron = require("electron");

  // Windows off the screen (see offstage below). browser-window-created
  // fires inside the constructor, before any show()
  if (process.env.IVRI_UI_SHOW !== "1") electron.app.on("browser-window-created", (_e, w) => offstage(w));

  // Links, files and folders are written down instead of opened
  const sh = electron.shell;
  for (const how of ["openExternal", "openPath", "showItemInFolder"]) {
    const fake = async (target) => { record.opened.push({ how, target: String(target) }); return how === "openPath" ? "" : undefined; };
    try { sh[how] = fake; } catch {}
    if (sh[how] !== fake) { try { Object.defineProperty(sh, how, { value: fake, configurable: true, writable: true }); } catch {} }
  }

  // Programs started detached are things opened on the desktop (Chrome with
  // a link, an app, a folder): written down, not started
  const cp = require("child_process");
  const realSpawn = cp.spawn;
  cp.spawn = function (cmd, args, opts) {
    const o = (Array.isArray(args) ? opts : args) || {};
    if (!o.detached) return realSpawn.apply(this, arguments);
    record.opened.push({ how: "spawn", target: [cmd, ...(Array.isArray(args) ? args : [])].map(String).join(" ") });
    const { EventEmitter } = require("events");
    const child = new EventEmitter();
    Object.assign(child, { pid: 0, unref() {}, kill() {}, stdout: null, stderr: null, stdin: null });
    setTimeout(() => child.emit("exit", 0), 0);
    return child;
  };

  // Network: only this machine
  if (typeof globalThis.fetch === "function") {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input && (input.url || String(input));
      if (!isLocal(url)) {
        record.blocked.push({ url: String(url) });
        return Promise.reject(new Error("Blocked in test mode: " + url));
      }
      return realFetch(input, init);
    };
  }
  for (const mod of [require("https"), require("http")]) {
    for (const fn of ["request", "get"]) {
      const real = mod[fn];
      mod[fn] = function (...args) {
        const a = args[0];
        const host = typeof a === "string" || a instanceof URL ? new URL(String(a)).hostname : (a && (a.hostname || a.host)) || "localhost";
        if (!/^(127\.0\.0\.1|localhost|::1|\[::1\])$/i.test(String(host).replace(/:\d+$/, ""))) {
          record.blocked.push({ url: typeof a === "string" ? a : `${mod === require("https") ? "https" : "http"}://${host}` });
          throw new Error("Blocked in test mode: " + host);
        }
        return real.apply(this, args);
      };
    }
  }

  // Every IPC handler: a throw or an { ok: false } reply is written down
  const { ipcMain } = electron;
  const realHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => realHandle(channel, async (...args) => {
    try {
      const r = await fn(...args);
      if (r && typeof r === "object" && r.ok === false && typeof r.error === "string" && /^app:/.test(channel)) {
        record.ipcErrors.push({ channel, error: r.error });
      }
      return r;
    } catch (err) {
      record.ipcErrors.push({ channel, error: err && err.message ? err.message : String(err) });
      throw err;
    }
  });
  return record;
}

// Every window of a test copy lives off the screen, so a run (by hand, from
// the updater or overnight) never shows anything or takes focus. A window
// that was never shown can't be screenshotted, so they are shown, just far to
// the left of every monitor. Code inside Ivri (and the harness's sizeWindow)
// still sees and sets the usual positions; only the real one is moved.
// IVRI_UI_SHOW=1 leaves the windows on the screen, for watching a run.
const OFFSTAGE_X = -30000;
function offstage(w) {
  if (!w || w.__ivriOffstage) return;
  w.__ivriOffstage = true;
  const out = (b) => (b && typeof b.x === "number" ? { ...b, x: b.x + OFFSTAGE_X } : b);
  const back = (b) => ({ ...b, x: b.x - OFFSTAGE_X });
  const real = {};
  for (const m of ["setBounds", "setContentBounds", "setPosition", "getBounds", "getContentBounds", "getNormalBounds", "getPosition", "showInactive"]) {
    if (typeof w[m] === "function") real[m] = w[m].bind(w);
  }
  // Off every monitor, Windows gets the frame wrong when Electron turns
  // content bounds into window bounds, so the frame is measured from the
  // window as it is now and the window bounds are set directly
  w.setBounds = (b, animate) => real.setBounds(out(b), animate);
  w.setContentBounds = (c, animate) => {
    const b = real.getBounds(), now = real.getContentBounds();
    const dx = now.x - b.x, dy = now.y - b.y, dw = b.width - now.width, dh = b.height - now.height;
    real.setBounds({
      x: typeof c.x === "number" ? c.x + OFFSTAGE_X - dx : b.x, y: typeof c.y === "number" ? c.y - dy : b.y,
      width: (c.width ?? now.width) + dw, height: (c.height ?? now.height) + dh,
    }, animate);
  };
  w.setPosition = (x, y, animate) => real.setPosition(x + OFFSTAGE_X, y, animate);
  w.getBounds = () => back(real.getBounds());
  w.getContentBounds = () => back(real.getContentBounds());
  if (real.getNormalBounds) w.getNormalBounds = () => back(real.getNormalBounds());
  w.getPosition = () => { const [x, y] = real.getPosition(); return [x - OFFSTAGE_X, y]; };
  // Shown without focus, never maximized onto a real screen, never centered
  w.show = () => real.showInactive();
  w.focus = () => {};
  w.center = () => {};
  w.maximize = () => {
    const d = require("electron").screen.getPrimaryDisplay().workArea;
    w.setBounds({ x: d.x, y: d.y, width: d.width, height: d.height });
  };
  w.setFullScreen = () => {};
  try { w.setSkipTaskbar(true); } catch {}
  // Wherever the constructor put it (centered, or the saved spot), off it goes
  try { const b = real.getBounds(); real.setBounds({ ...b, x: b.x + OFFSTAGE_X }); } catch {}
}

// Pages (the overlay, Home) may only load from this machine
function guardSession(sess) {
  if (!on || !sess || sess.__ivriGuarded) return;
  sess.__ivriGuarded = true;
  sess.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (d, cb) => {
    if (isLocal(d.url)) return cb({});
    record.blocked.push({ url: d.url });
    cb({ cancel: true });
  });
}

// The browser tab core/browser.js reports in test mode (Bookmarks, smry and
// Ask's Page scope read it). IVRI_TEST_TAB='{"url":..,"title":..}' changes it.
function activeTab() {
  let t = { url: "https://example.org/budget-hearing", title: "Budget hearing schedule", browser: "chrome" };
  try { if (process.env.IVRI_TEST_TAB) t = { ...t, ...JSON.parse(process.env.IVRI_TEST_TAB) }; } catch {}
  return t.url ? { ...t, hwnd: 0 } : null;
}

// Stands in for core/servers.js. The real servers (Actual, Stirling-PDF,
// yarr, Vaultwarden, Paperless) are shared with the live Ivri, so a test copy
// never starts, stops or pings them. Each one Home asks for gets a tiny page
// of its own instead, served on a free port on 127.0.0.1 (never the real
// app's port), so Home's app view has something to open.
function stubServers(real) {
  const http = require("http");
  const up = new Map(); // id -> Promise<{ server, url }>
  let onStop = () => {};
  const name = (id) => (real && real.name && real.name(id)) || id;
  const page = (id, p) => `<!doctype html><html><head><meta charset="utf-8"><title>${name(id)} (test stand-in)</title></head>` +
    `<body style="margin:0;font:15px system-ui,sans-serif;background:#f6f7fb;color:#1b1d2a;display:grid;place-items:center;height:100vh">` +
    `<div style="text-align:center"><h1 style="font-weight:500;margin:0 0 8px" id="stub-name">${name(id)}</h1>` +
    `<p style="margin:0;color:#5a5f78">Test stand-in for ${name(id)}, served by Ivri test mode</p>` +
    `<p style="margin:8px 0 0;color:#8a8fa8;font-size:13px" id="stub-path">${String(p).replace(/[<>&"]/g, "")}</p></div></body></html>`;
  function start(id, holder = "home") {
    if (real && real.has && !real.has(id)) return Promise.reject(new Error(`Unknown app ${id}`));
    if (!up.has(id)) {
      up.set(id, new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
          res.end(page(id, req.url));
        });
        server.on("error", (err) => { up.delete(id); reject(err); });
        server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }));
      }));
    }
    return up.get(id).then(({ url }) => { record.servers.push({ id, url, holder }); return url; });
  }
  function stop(id) {
    const p = up.get(id);
    if (!p) return;
    up.delete(id);
    p.then(({ server }) => server.close(), () => {});
    onStop(id);
  }
  return {
    start,
    release() {},
    isUp: async (id) => up.has(id) && up.get(id).then(() => true, () => false),
    pause: async (_id, fn) => fn(),
    stop,
    stopAll() { for (const id of [...up.keys()]) stop(id); },
    onStop: (fn) => { onStop = fn; },
    // IVRI_TEST_BARE=1 plays a PC with none of the self-hosted apps on it
    installed: async (id) => ({ ok: process.env.IVRI_TEST_BARE !== "1", missing: real && real.installed ? (await real.installed(id)).missing : "" }),
    name,
    has: (id) => (real && real.has ? real.has(id) : true),
  };
}

// Stands in for core/keys.js: remembers what it was asked to press
function fakeKeys() {
  const note = (op) => async (shortcut) => { record.keys.push({ op, shortcut: String(shortcut || "") }); return true; };
  return { warm: async () => true, down: note("down"), up: note("up"), tap: note("tap"), stop() {} };
}

// Stands in for core/dock.js: no app bar, just a note
function fakeDock() {
  let active = false;
  return {
    on(width, onDocked) { active = true; record.dock.push({ op: "on", width }); if (onDocked) setTimeout(onDocked, 0); },
    off() { if (active) record.dock.push({ op: "off" }); active = false; },
    quit() {},
    warm() {},
    active: () => active,
  };
}

// Stands in for node-pty in Ask's Claude Code tab: a tiny terminal that
// echoes what's typed, so the panel has something real to draw
function fakePty() {
  return {
    spawn(exe, args = []) {
      record.spawned.push({ exe: String(exe), args: args.map(String) });
      const dataFns = [], exitFns = [];
      const emit = (d) => setTimeout(() => dataFns.forEach((f) => f(d)), 0);
      emit("Ivri test terminal (Claude Code is not started in test mode)\r\n> ");
      return {
        pid: 0,
        onData: (fn) => dataFns.push(fn),
        onExit: (fn) => exitFns.push(fn),
        write: (d) => emit(String(d).replace(/\r/g, "\r\n> ")),
        resize() {},
        kill() { setTimeout(() => exitFns.forEach((f) => f({ exitCode: 0 })), 0); },
      };
    },
  };
}

// Stands in for child_process.spawn of `claude -p`: answers
// every prompt with one short line in Claude Code's stream-json format
function fakeSpawn(exe, args = []) {
  const { EventEmitter } = require("events");
  record.spawned.push({ exe: String(exe), args: args.map(String) });
  const child = new EventEmitter();
  child.pid = 0;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  const answer = (prompt) => [
    { type: "system", subtype: "init", session_id: "test-session" },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: `Test answer to: ${String(prompt || "").slice(0, 400)}` } } },
    { type: "result", result: "", is_error: false, session_id: "test-session" },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n";
  child.stdin = {
    // Plain `claude -p`: the prompt on stdin, one answer, then it exits.
    // An email to turn into a case gets the
    // case Claude would find in the test email, as --output-format json does.
    end(prompt) {
      setTimeout(() => {
        const p = String(prompt || "");
        child.stdout.emit("data", p.includes("<ivri-email>") ? JSON.stringify({ type: "result", result: JSON.stringify(FAKE_CASE), is_error: false }) + "\n" : answer(prompt));
        child.emit("close", 0);
      }, 50);
    },
    // --input-format stream-json: one user message per line, stays running
    write(line) {
      let text = "";
      try { const m = JSON.parse(String(line)); text = m.message.content.map((c) => c.text).join(""); } catch {}
      setTimeout(() => child.stdout.emit("data", answer(text)), 50);
      return true;
    },
  };
  return child;
}

// A made-up Gmail thread (format=full) for the mail reader, since a test
// copy is never signed in to Google. The google app's `message` method
// answers with it for thread ids starting "test". Its HTML carries a script,
// an onclick, a remote image and a javascript: link for the cleaning to drop.
const b64url = (s) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const FAKE_MAIL_TEXT = "Hello,\n\nMy name is Rosa Martinez and I live at 12 Elm St in Springfield. I'm two months behind on rent after my hours were cut, and my landlord gave me a Notice to Quit dated November 3. I started a RAFT application but I'm stuck on the income part.\n\nCan someone in the office help me finish it before the court date on November 24? My phone is (781) 555-0164.\n\nThank you,\nRosa";
const FAKE_MAIL_HTML = `<html><head><title>x</title><script>alert(1)</script><style>p{margin:0 0 10px}</style></head><body>
<p>Hello,</p><p onclick="alert(2)">My name is <b>Rosa Martinez</b> and I live at 12 Elm St in Springfield. I'm two months behind on rent after my hours were cut, and my landlord gave me a Notice to Quit dated November 3. I started a RAFT application but I'm stuck on the income part.</p>
<p>Can someone in the office help me finish it before the court date on November 24? My phone is (781) 555-0164.</p>
<p>Thank you,<br>Rosa</p><img src="https://tracker.example.com/open.gif" width="1" height="1"><a href="javascript:alert(3)">click</a></body></html>`;
function fakeThread(id = "test-thread") {
  const at = Date.parse("2026-11-08T14:12:00Z");
  return {
    id, historyId: "1",
    messages: [{
      id: `${id}-m1`, threadId: id, labelIds: ["INBOX", "UNREAD", "CATEGORY_PERSONAL"], snippet: "My name is Rosa Martinez and I live at 12 Elm St", internalDate: String(at),
      payload: {
        mimeType: "multipart/mixed", headers: [
          { name: "From", value: "Rosa Martinez <rosa.martinez@example.com>" },
          { name: "To", value: "Office of Senator Example <office@example.org>" },
          { name: "Subject", value: "Help with my RAFT application" },
          { name: "Date", value: "Sun, 8 Nov 2026 09:12:00 -0500" },
        ],
        parts: [
          { partId: "0", mimeType: "multipart/alternative", headers: [], body: { size: 0 }, parts: [
            { partId: "0.0", mimeType: "text/plain", headers: [{ name: "Content-Type", value: "text/plain; charset=UTF-8" }], body: { size: FAKE_MAIL_TEXT.length, data: b64url(FAKE_MAIL_TEXT) } },
            { partId: "0.1", mimeType: "text/html", headers: [{ name: "Content-Type", value: "text/html; charset=UTF-8" }], body: { size: FAKE_MAIL_HTML.length, data: b64url(FAKE_MAIL_HTML) } },
          ] },
          { partId: "1", mimeType: "application/pdf", filename: "Notice to Quit.pdf", headers: [{ name: "Content-Disposition", value: 'attachment; filename="Notice to Quit.pdf"' }], body: { size: 48211, attachmentId: "testatt1" } },
        ],
      },
    }],
  };
}
// What the stand-in Claude Code answers for that email
const FAKE_CASE = {
  name: "Rosa Martinez", email: "rosa.martinez@example.com", phone: "(781) 555-0164", address: "12 Elm St", town: "Springfield", zip: "",
  program: "RAFT", priority: "High",
  summary: "Two months behind on rent after her hours were cut. Has a Notice to Quit and a RAFT application she started but can't finish.",
  asking: "Help finishing the income part of her RAFT application before the court date.",
  keyDates: [{ date: "2026-11-03", what: "Notice to Quit dated" }, { date: "2026-11-24", what: "Court date" }],
  nextSteps: ["Call Rosa to go over her income documents", "Help her finish the RAFT application"],
};

module.exports = { on, record, install, offstage, OFFSTAGE_X, guardSession, activeTab, stubServers, fakeKeys, fakeDock, fakePty, fakeSpawn, isLocal, fakeThread, FAKE_CASE };
