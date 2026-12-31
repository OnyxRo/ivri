// Beacon Hill Data: a dashboard over the Massachusetts political database
// (bills, committees and members, hearings, OCPF money, roll calls, network)
// plus the public data tabs (district map, elections, town finance, state
// budget, contracts, Boston, Congress, federal spending; see public/README.md).
// The capsule icon opens its own window. Two worker threads run the queries:
// one over ma_politics.db, one over every Datasette database attached by name.
const path = require("path");
const fs = require("fs");
const { dataDir } = require("./public/db");
const { diffBills } = require("./alerts");
const { contactIndex, addEmails } = require("./emails");
const { testimonyInfo, googleCalendarUrl, icsText, testimonyMailto } = require("./hearing-tools");
const { matchContacts } = require("./my-network");

function sqlite(task) {
  const { Worker } = require("worker_threads");
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, "refresh-worker.js"), { workerData: task });
    w.once("message", (m) => (m.ok ? resolve(m.value) : reject(new Error(m.error))));
    w.once("error", reject);
    w.once("exit", (code) => reject(new Error(`SQLite worker stopped (code ${code})`)));
  });
}

function dbFile(ctx) {
  const own = path.join(ctx.userData || "", "datasette", "ma_politics.db");
  if (fs.existsSync(own)) return own;
  return path.join(process.env.APPDATA || "", "ivri", "datasette", "ma_politics.db");
}

function create(ctx) {
  const electron = require("electron");
  const { BrowserWindow, ipcMain, shell } = electron;
  let win = null;
  let seq = 0;
  const waiting = new Map();

  // Two workers read the politics database. "bills" answers everything but
  // the statewide money stats; those have their own ("money"), because the
  // first look after a refresh reads every contribution and takes a while,
  // and nothing else should wait behind it.
  const workers = { bills: null, money: null };
  const workerFor = (method) => (/^stats/.test(method) ? "money" : "bills");
  function startWorker(kind = "bills") {
    if (workers[kind]) return workers[kind];
    const { Worker } = require("worker_threads");
    const w = workers[kind] = new Worker(path.join(__dirname, "db-worker.js"), { workerData: { file: dbFile(ctx), kind } });
    w.on("message", (m) => {
      if (m.ready) return;
      const q = waiting.get(m.id);
      if (!q) return;
      waiting.delete(m.id);
      // Anything slow goes in the log by name, so it can be found and fixed
      const ms = Date.now() - q.at;
      if (ms > 1500) ctx.log.info("slow beacon query", { method: q.method, ms });
      m.error ? q.reject(new Error(m.error)) : q.resolve(m.result);
    });
    w.on("error", (err) => ctx.log.error("beacon worker", { kind, error: err.message }));
    w.on("exit", () => {
      if (workers[kind] === w) workers[kind] = null;
      for (const [id, q] of waiting) if (q.w === w) { waiting.delete(id); q.reject(new Error("Query worker stopped")); }
    });
    return w;
  }
  // Makes the bill list and the money stats ready before anyone asks, one
  // after the other. Both are kept on disk, so this is work only after a
  // refresh.
  async function warm() {
    if (swapping || !fs.existsSync(dbFile(ctx))) return;
    const t0 = Date.now();
    try { await query("overview"); await query("statsMeta"); ctx.log.info("beacon ready", { ms: Date.now() - t0 }); }
    catch (err) { ctx.log.info("beacon warm-up skipped", { why: err.message }); }
  }

  // While the nightly refresh swaps the database in, queries wait
  let swapping = null;
  async function query(method, args) {
    if (swapping) await swapping;
    const w = startWorker(workerFor(method));
    const id = ++seq;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject, w, method, at: Date.now() });
      w.postMessage({ id, method, args });
    });
  }

  // Staff and member emails (emails.js). People contacts with a Legislature
  // address are read through People's own search, at most once a minute, and
  // never written.
  let contactCache = null, contactAt = 0;
  async function contactIdx() {
    if (contactCache && Date.now() - contactAt < 60000) return contactCache;
    const rows = [];
    for (const q of ["mahouse.gov", "masenate.gov", "malegislature.gov"]) {
      try { rows.push(...((await ctx.call("people", "search", q, 200)) || [])); } catch {}
    }
    contactCache = contactIndex(rows); contactAt = Date.now();
    return contactCache;
  }
  async function queryWithEmails(method, args) {
    const r = await query(method, args);
    if ((method === "legislator" || method === "committee") && r) addEmails(r, await contactIdx());
    return r;
  }

  // My Network: People contacts matched to members, committees and offices
  // (my-network.js). The database side is read in the worker and kept for ten
  // minutes; contacts are read fresh from People every time, never written.
  let netBase = null, netBaseAt = 0;
  async function myNetwork(args = {}) {
    if (!netBase || Date.now() - netBaseAt > 600000) {
      netBaseAt = Date.now();
      netBase = query("myNetBase", {});
      netBase.catch(() => { netBase = null; });
    }
    let contacts = [];
    try { contacts = (await ctx.call("people", "network")) || []; }
    catch (err) { ctx.log.warn("my network: no contacts", { error: err.message }); }
    const min = Math.min(1, Math.max(0, Number(args.minConfidence) || 0));
    const r = matchContacts(contacts, await netBase, { minConfidence: min });
    ctx.log.info("my network", { contacts: r.counts.contacts, matched: r.counts.matched, links: r.counts.links });
    return r;
  }

  // Hearing pages, fetched when a hearing opens and kept for an hour
  const testimonyCache = new Map();
  async function testimony(id, url) {
    if (!Number.isInteger(id) || id <= 0) throw new Error("No such hearing");
    const hit = testimonyCache.get(id);
    if (hit && Date.now() - hit.at < 3600000) return hit.info;
    const page = /^https:\/\/malegislature\.gov\//.test(url) ? url : `https://malegislature.gov/Events/Hearings/Detail/${id}`;
    const r = await fetch(page, { headers: { "User-Agent": "Mozilla/5.0 Ivri Beacon", Accept: "text/html" } });
    if (!r.ok) throw new Error(`malegislature.gov answered ${r.status}`);
    const info = { ...testimonyInfo(await r.text()), url: page };
    testimonyCache.set(id, { at: Date.now(), info });
    return info;
  }
  // A hearing's buttons: "google" opens a filled-in Google Calendar event in
  // the browser, "ics" saves an .ics file, "testimony" says how to testify
  // (with a ready mailto: when the committee takes testimony by email)
  async function hearingAction(id, action) {
    const d = await query("hearing", { id });
    if (action === "google") {
      const url = googleCalendarUrl(d);
      if (!url) throw new Error("This hearing has no date");
      await shell.openExternal(url);
      return { ok: true, url };
    }
    if (action === "ics") {
      const text = icsText(d);
      if (!text) throw new Error("This hearing has no date");
      const short = String(d.committee?.full_name || d.hearing.name || "hearing").replace(/^(Joint|House|Senate) Committee on (the )?/i, "").slice(0, 60);
      return exportFile(`Hearing ${String(d.hearing.event_date || "").slice(0, 10)} ${short}.ics`, text);
    }
    if (action === "testimony") {
      const info = await testimony(id, d.hearing.url);
      return { ...info, mailto: testimonyMailto(d, info.emails) };
    }
    throw new Error("Unknown hearing action");
  }

  // Public data worker: every Datasette .db attached read-only by name
  let pdWorker = null, pdSeq = 0;
  const pdWaiting = new Map();
  async function pdQuery(method, args) {
    if (swapping) await swapping;
    if (!pdWorker) {
      const { Worker } = require("worker_threads");
      pdWorker = new Worker(path.join(__dirname, "public", "db-worker.js"), { workerData: { dir: dataDir(ctx.userData) } });
      pdWorker.on("message", (m) => {
        if (m.ready) return;
        const w = pdWaiting.get(m.id);
        if (!w) return;
        pdWaiting.delete(m.id);
        m.error ? w.reject(new Error(m.error)) : w.resolve(m.result);
      });
      pdWorker.on("error", (err) => ctx.log.error("public data worker", { error: err.message }));
      pdWorker.on("exit", () => {
        pdWorker = null;
        for (const w of pdWaiting.values()) w.reject(new Error("Query worker stopped"));
        pdWaiting.clear();
      });
    }
    const id = ++pdSeq;
    return new Promise((resolve, reject) => { pdWaiting.set(id, { resolve, reject }); pdWorker.postMessage({ id, method, args }); });
  }
  // Renderer scripts for the public data tabs, so adding a tab is dropping in a file
  function pdTabs() {
    try { return fs.readdirSync(path.join(__dirname, "window", "public", "tabs")).filter((f) => f.endsWith(".js")).sort(); } catch { return []; }
  }

  // Tracked bills and notes, kept in the app's store
  const readTracked = () => ctx.store.read("tracked", { bills: {} }).bills;
  function setTracked(id, on, note) {
    const bills = readTracked();
    if (on) bills[id] = { ...(bills[id] || { since: new Date().toISOString() }), ...(note != null ? { note } : {}) };
    else delete bills[id];
    ctx.store.write("tracked", { bills });
    return bills;
  }

  // My reps: the representative and senator you work for or live under, plus
  // anyone else you follow. Member codes, kept in the app's store. Picked by
  // name, or found from an address (beacon:geocode, then districts.locate).
  // Member codes are letters, digits and underscores, and a few have a space ("L M0")
  const CODE = /^[A-Za-z0-9_][A-Za-z0-9_ ]{1,11}$/;
  const readReps = () => {
    const r = ctx.store.read("myreps", {});
    return { rep: r.rep || null, senator: r.senator || null, following: Array.isArray(r.following) ? r.following : [] };
  };
  function setReps(next = {}) {
    const cur = readReps();
    const pick = (v, d) => (v === null ? null : v === undefined ? d : CODE.test(String(v)) ? String(v) : d);
    const out = {
      rep: pick(next.rep, cur.rep),
      senator: pick(next.senator, cur.senator),
      following: Array.isArray(next.following) ? [...new Set(next.following.map(String).filter((c) => CODE.test(c)))].slice(0, 60) : cur.following,
    };
    ctx.store.write("myreps", out);
    return out;
  }

  // Export: a save dialog opening in Downloads, then the file is written as is
  async function exportFile(name, text) {
    const { dialog, app } = electron;
    const safe = String(name || "beacon-export.csv").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 120) || "beacon-export.csv";
    const r = await dialog.showSaveDialog(win && !win.isDestroyed() ? win : undefined, {
      title: "Export data", defaultPath: path.join(app.getPath("downloads"), safe),
      filters: [safe.endsWith(".ics") ? { name: "Calendar event", extensions: ["ics"] }
        : { name: safe.endsWith(".json") ? "JSON" : "CSV (Excel, Sheets)", extensions: [safe.endsWith(".json") ? "json" : "csv"] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    // A byte order mark so Excel reads accents and dashes correctly
    fs.writeFileSync(r.filePath, (r.filePath.endsWith(".csv") ? "\ufeff" : "") + String(text || ""), "utf8");
    ctx.log.info("beacon export", { file: path.basename(r.filePath), bytes: String(text || "").length });
    return { ok: true, file: r.filePath };
  }

  // Member photos from malegislature.gov, cached next to the database.
  // Returns { member_code: file URL } for every photo on disk, fetching missing ones first.
  const photoDir = () => path.join(path.dirname(dbFile(ctx)), "photos");
  const failed = new Set();
  let fetching = null;
  async function photos(codes) {
    const dir = photoDir();
    fs.mkdirSync(dir, { recursive: true });
    const want = [...new Set((Array.isArray(codes) ? codes : []).map(String).filter((c) => CODE.test(c)))];
    const missing = want.filter((c) => !failed.has(c) && !fs.existsSync(path.join(dir, c + ".jpg")));
    if (missing.length) {
      await fetching; // one download batch at a time
      fetching = (async () => {
        let i = 0;
        const next = async () => {
          while (i < missing.length) {
            const code = missing[i++];
            const file = path.join(dir, code + ".jpg");
            if (fs.existsSync(file)) continue;
            try {
              const r = await fetch(`https://malegislature.gov/Legislators/Profile/100/${encodeURIComponent(code)}.jpg`, { headers: { "User-Agent": "Mozilla/5.0 Ivri Beacon" } });
              const type = r.headers.get("content-type") || "";
              if (!r.ok || !type.startsWith("image/")) { failed.add(code); continue; }
              const buf = Buffer.from(await r.arrayBuffer());
              fs.writeFileSync(file + ".part", buf);
              fs.renameSync(file + ".part", file);
            } catch { failed.add(code); }
          }
        };
        await Promise.all(Array.from({ length: 6 }, next));
      })();
      await fetching;
      ctx.log.info("beacon photos", { fetched: missing.length - missing.filter((c) => failed.has(c)).length, failed: missing.filter((c) => failed.has(c)).length });
    }
    const { pathToFileURL } = require("url");
    const out = {};
    for (const c of want) { const f = path.join(dir, c + ".jpg"); if (fs.existsSync(f)) out[c] = pathToFileURL(f).href; }
    return out;
  }

  function show() {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.maximize(); win.show(); win.focus();
      return;
    }
    const saved = ctx.store.read("window", {});
    win = new BrowserWindow({
      width: saved.width || 1320, height: saved.height || 860, x: saved.x, y: saved.y,
      minWidth: 900, minHeight: 560,
      title: "Beacon Hill Data", backgroundColor: "#10121c", autoHideMenuBar: true, show: false,
      icon: path.join(__dirname, "..", "..", "..", "home", "icon.ico"),
      webPreferences: { preload: path.join(__dirname, "window", "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    win.setMenu(null);
    require("../../core/find").attachFind(win);
    win.loadFile(path.join(__dirname, "window", "index.html"));
    win.once("ready-to-show", () => { win.maximize(); win.show(); });
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: "deny" }; });
    win.webContents.on("will-navigate", (e, url) => { if (/^https?:/i.test(url)) { e.preventDefault(); shell.openExternal(url); } });
    win.on("close", () => { try { ctx.store.write("window", win.getBounds()); } catch {} });
    win.on("closed", () => { win = null; });
  }

  // ---------- Fresh data (updates.js) ----------
  // Only the databases in this Ivri's own data folder are replaced, so a test
  // copy of Ivri never touches the real ones
  const liveDb = path.join(ctx.userData || "", "datasette", "ma_politics.db");
  async function closeReaders() {
    netBase = null; // My Network reads the new file next time
    const stops = [];
    for (const w of Object.values(workers)) if (w) stops.push(w.terminate());
    if (pdWorker) stops.push(pdWorker.terminate());
    await Promise.allSettled(stops);
  }
  // Queries wait from the moment the readers close until fn is done
  async function whileClosed(fn) {
    let release;
    swapping = new Promise((r) => { release = r; });
    try { await closeReaders(); return await fn(); } finally { swapping = null; release(); }
  }
  // Tracked bills: post one Notifications item per change (alerts.js)
  // between two readings of them
  const trackedNow = (file = liveDb) => { const ids = Object.keys(readTracked()); return ids.length && fs.existsSync(file) ? sqlite({ op: "bills", file, ids }) : null; };
  async function billAlerts(before, log) {
    const after = before && await trackedNow();
    if (!after) return 0;
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const changes = diffBills(before, after, { today });
    let posted = 0;
    for (const c of changes) {
      try {
        const n = await ctx.call("notify", "post", { kind: "bill", title: c.title, body: c.body, key: c.key }, { popup: c.popup });
        if (n) posted++;
      } catch (err) { log?.warn("bill alert not posted", { bill: c.bill, error: err.message }); }
    }
    log?.info("bill alerts", { changes: changes.length, posted });
    return posted;
  }

  const updates = require("./updates")(ctx, { liveDb, closeReaders, whileClosed, warm, trackedNow, billAlerts });

  return {
    start() {
      // The database opens and the bill list is made ready shortly after Ivri
      // starts, so Beacon doesn't begin with a wait
      if (!require("../../core/testmode").on) setTimeout(warm, 15000).unref?.();
      ipcMain.handle("beacon:query", (_e, method, args) => queryWithEmails(String(method), args));
      // An optional target opens a tab or page: { tab } or { kind, id }
      ipcMain.handle("beacon:open", (_e, target) => {
        show();
        if (target && typeof target === "object") {
          const t = { tab: target.tab ? String(target.tab) : undefined, kind: target.kind ? String(target.kind) : undefined, id: target.id != null ? String(target.id) : undefined };
          const send = () => { if (win && !win.isDestroyed()) win.webContents.send("beacon:goto", t); };
          if (win.webContents.isLoading()) win.webContents.once("did-finish-load", send); else send();
        }
        return true;
      });
      ipcMain.handle("beacon:tracked", () => readTracked());
      ipcMain.handle("beacon:track", (_e, id, on, note) => setTracked(String(id), !!on, note));
      ipcMain.handle("beacon:photos", (_e, codes) => photos(codes));
      ipcMain.handle("beacon:myreps", () => readReps());
      ipcMain.handle("beacon:set-myreps", (_e, next) => setReps(next && typeof next === "object" ? next : {}));
      ipcMain.handle("beacon:export", (_e, name, text) => exportFile(name, text));
      ipcMain.handle("beacon:reveal", (_e, file) => { if (typeof file === "string" && fs.existsSync(file)) shell.showItemInFolder(file); });
      ipcMain.handle("beacon:pd-query", (_e, method, args) => pdQuery(String(method), args));
      ipcMain.handle("beacon:pd-info", () => pdQuery("_info"));
      ipcMain.handle("beacon:pd-tabs", () => pdTabs());
      ipcMain.handle("beacon:external", (_e, url) => { if (/^(https?:\/\/|mailto:)/i.test(url)) shell.openExternal(url); });
      ipcMain.handle("beacon:copy", (_e, text) => { electron.clipboard.writeText(String(text || "").slice(0, 100000)); return true; });
      // How to send testimony for a hearing, read from its malegislature.gov page (hearing-tools.js)
      ipcMain.handle("beacon:hearing-action", (_e, id, action) => hearingAction(Number(id), String(action || "")));
      // Find my reps: an address (or typed coordinates) to map points, see geocode.js
      // My Network on the network map, and opening one of its contacts in People
      ipcMain.handle("beacon:my-network", (_e, args) => myNetwork(args && typeof args === "object" ? args : {}));
      ipcMain.handle("beacon:open-contact", (_e, id) => ctx.call("people", "show", String(id || "")));
      // Getting the data on a PC that doesn't have it yet (window/getdata.js)
      ipcMain.handle("beacon:data", (_e, what) => {
        if (what === "get") return updates.get ? updates.get() : null;
        return { ready: fs.existsSync(dbFile(ctx)), ...(updates.status ? updates.status() : {}) };
      });
      ipcMain.handle("beacon:data-size", () => (updates.size ? updates.size() : null));
      ipcMain.handle("beacon:geocode", (_e, text) => require("./geocode").geocode(String(text || "")));
    },
    stop() {
      for (const w of Object.values(workers)) if (w) w.terminate();
      if (pdWorker) pdWorker.terminate();
      for (const ch of ["query", "open", "tracked", "track", "external", "copy", "hearing-action", "photos", "myreps", "set-myreps", "export", "reveal", "pd-query", "pd-info", "pd-tabs", "geocode", "my-network", "open-contact", "data", "data-size"]) ipcMain.removeHandler(`beacon:${ch}`);
    },
    methods: {
      open() { show(); return { ok: true }; },
      // For other apps (Home, Districts): who you work for
      myReps: () => readReps(),
    },
  };
}

module.exports = create;
