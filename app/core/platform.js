// The base app platform. It owns the shared services (settings, data stores,
// event bus, notifications, log), loads every app from the registry, gives
// each app's service a context, and wires the IPC convention.
//
// Electron is passed in (ipcMain, shell, dialog, clipboard, getWindow) so the
// whole thing can run in `node --test` with fakes.
const path = require("path");
const { createSettings } = require("./settings");
const { SCHEMA, FULL_APPS } = require("./settings-schema");
const { createStores } = require("./store");
const { createBus } = require("./bus");
const { createNotifications } = require("./notify");
const { createLogger } = require("./log");
const { loadRegistry, publicManifest } = require("./registry");
const { createKeySender } = require("./keys");
const { createScheduler } = require("./scheduler");
const backup = require("./backup");
const ipc = require("./ipc");

const SAFE_SCHEMES = ["http:", "https:", "mailto:", "tel:"];

function safeExternal(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error("That isn't a link"); }
  if (!SAFE_SCHEMES.includes(u.protocol)) throw new Error(`Links starting with ${u.protocol} aren't opened`);
  return u.href;
}

function createPlatform(opts) {
  const {
    userData, appsDir, rendererDir,
    ipcMain, shell, dialog, clipboard,
    getWindow = () => null,
    getWindows = null, // every overlay window (one per screen); events go to all of them
    getServers = () => null,
    monitor = null, // core/monitor.js: the second monitor's on/off switch
    camera = null, // core/camera.js: webcams on or off
    logLevel = "info", echoLog = false, only,
    // Headless ("run jobs then exit"): services are created, so they register
    // their jobs, but their start() never runs
    headless = false,
  } = opts;

  const log = opts.log || createLogger({ file: path.join(userData, "logs", "ivri.log"), level: logLevel, echo: echoLog });
  const settings = createSettings({ file: path.join(userData, "settings.json"), schema: SCHEMA, log: log.child("settings") });
  const stores = createStores(path.join(userData, "data"));
  const bus = createBus({ log: log.child("bus") });
  // Which panel is open, as reported by the renderer ("core:panel"). A dot
  // for an open panel is pointless, so it isn't set.
  const openPanels = new Set();
  bus.on("core:panel", (p) => {
    if (!p || typeof p.id !== "string") return;
    if (p.open) openPanels.add(p.id);
    else openPanels.delete(p.id);
  });
  const notify = createNotifications({ bus, settings, log: log.child("notify"), isOpen: (id) => openPanels.has(id) });
  let keys = null;
  const keySender = () => keys || (keys = opts.keys || createKeySender({ log: log.child("keys") }));

  // Jobs. A failure becomes a quiet item in Notifications; the third in a row pops up.
  const scheduler = createScheduler({
    file: path.join(userData, "data", "core", "scheduler.json"),
    lockDir: path.join(userData, "data", "core", "job-locks"),
    log: log.child("scheduler"),
    getServers,
    now: opts.now,
    onChange: () => bus.emit("core:jobs", {}, { toRenderer: true }),
    onFailure: ({ job, message, failStreak, popup, at }) => {
      if (!apps.has("notify")) return null;
      return callApp("notify", "post", [{
        kind: "job", group: `job:${job.id}`, key: `job:${job.id}:${at}`,
        title: `${job.label} didn't work`,
        body: failStreak > 1 ? `${message} (${failStreak} times in a row)` : message,
      }, { popup }]);
    },
  });

  const apps = new Map();     // id -> { manifest, service }
  const handled = [];         // channels registered, for dispose()
  let registryErrors = [];

  // ---------- Main -> renderer bridge ----------
  // Events emitted with { toRenderer: true } reach the renderer as ivri:event.
  bus.on("*", (payload, meta) => {
    if (!meta.toRenderer || meta.source === "renderer") return;
    const wins = getWindows ? getWindows() : [getWindow()];
    for (const win of wins) if (win && !win.isDestroyed?.()) win.webContents.send(ipc.EVENT, { name: meta.name, payload });
  });

  function handle(id, method, fn) {
    const ch = ipc.channel(id, method);
    ipcMain.handle(ch, (_e, ...args) => ipc.wrap(fn, args));
    handled.push(ch);
  }

  function fullAppUrl(key) {
    if (!FULL_APPS.some(([k]) => k === key)) throw new Error(`Unknown full app: ${key}`);
    return settings.get(`fullApps.${key}`);
  }
  async function openFullApp(key) {
    const url = fullAppUrl(key);
    if (!url) throw new Error("Add its address in settings first");
    await shell.openExternal(safeExternal(url));
    log.info("opened full app", { key });
    return true;
  }

  // ---------- The context an app's service gets ----------
  function contextFor(manifest) {
    const { id } = manifest;
    const caps = new Set(manifest.capabilities);
    const appLog = log.child(id);
    // An app's own settings: its manifest ones (apps.<id>.*) and core ones
    // named after it 
    const own = (key) => key.startsWith(`apps.${id}.`) || (key.startsWith(`${id}.`) && key in SCHEMA);
    const deny = (cap) => () => { throw new Error(`${id} needs the "${cap}" capability for this`); };

    const ctx = {
      id,
      manifest,
      dir: manifest.dir,
      userData,
      log: appLog,
      settings: {
        get: (key) => settings.get(key),
        set: (key, value) => {
          if (!own(key) && !caps.has("settings")) throw new Error(`${id} can only change its own settings`);
          return settings.set(key, value);
        },
        onChange: (key, fn) => settings.onChange(key, fn),
      },
      // Events in the app's own namespace; toRenderer by default, so panels
      // can listen with ivri.apps.on(id, event, fn)
      emit: (event, payload, meta = {}) => bus.emit(`${id}:${event}`, payload, { toRenderer: true, ...meta }),
      on: (pattern, fn) => bus.on(pattern.includes(":") || pattern === "*" ? pattern : `${id}:${pattern}`, fn),
      window: getWindow,
      fullAppUrl,
      openFullApp,
      // Call another app's method in the main process
      call: (otherId, method, ...args) => callApp(otherId, method, args),
      store: caps.has("store") ? stores.for(id) : null,
      notify: caps.has("notify")
        ? { set: (reason) => notify.set(id, reason), clear: () => notify.clear(id) }
        : { set: deny("notify"), clear: deny("notify") },
      dialog: caps.has("dialog")
        ? {
            open: async (options) => {
              const win = getWindow();
              const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
              return r.canceled ? [] : r.filePaths;
            },
            // Save picker: returns the chosen path, or "" when cancelled
            save: async (options) => {
              const win = getWindow();
              const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
              return r.canceled || !r.filePath ? "" : r.filePath;
            },
          }
        : { open: deny("dialog"), save: deny("dialog") },
      external: caps.has("external")
        ? {
            open: (url) => shell.openExternal(safeExternal(url)),
            openPath: (p) => shell.openPath(p),
            reveal: (p) => shell.showItemInFolder(p),
          }
        : { open: deny("external"), openPath: deny("external"), reveal: deny("external") },
      keys: caps.has("keys")
        ? {
            warm: () => keySender().warm(),
            down: (s) => keySender().down(s),
            up: (s) => keySender().up(s),
            tap: (s) => keySender().tap(s),
          }
        : { warm: deny("keys"), down: deny("keys"), up: deny("keys"), tap: deny("keys") },
      // Servers are held under the app's id, so Home closing an app never stops one a service still uses
      servers: caps.has("servers")
        ? {
            start: (sid) => { const s = getServers(); if (!s) throw new Error("Servers aren't ready yet"); return s.start(sid, id); },
            release: (sid) => { const s = getServers(); if (s) s.release(sid, id); },
            isUp: async (sid) => { const s = getServers(); return s ? s.isUp(sid) : false; },
            // Stop it while fn runs, then start it again for whoever held it
            whileStopped: async (sid, fn) => { const s = getServers(); return s && s.pause ? s.pause(sid, fn) : fn(); },
          }
        : { start: deny("servers"), release: deny("servers"), isUp: deny("servers"), whileStopped: deny("servers") },
      // Jobs are registered under the app's id: "watch.check"
      schedule: caps.has("schedule")
        ? {
            add: (job) => scheduler.register(id, job),
            run: (jobId) => scheduler.run(`${id}.${jobId}`, "manual"),
            get: (jobId) => scheduler.get(`${id}.${jobId}`),
          }
        : { add: deny("schedule"), run: deny("schedule"), get: deny("schedule") },
      clipboard: caps.has("clipboard") && clipboard
        ? { readText: () => clipboard.readText() }
        : { readText: deny("clipboard") },
    };
    return ctx;
  }

  async function callApp(id, method, args) {
    const a = apps.get(id);
    if (!a) throw new Error(`No app called ${id}`);
    const fn = Object.hasOwn(a.methods, method) ? a.methods[method] : undefined;
    if (typeof fn !== "function") throw new Error(`${id} has no method ${method}`);
    return fn(...args);
  }

  // Things main.js reports for Settings to show, like a global shortcut
  // another app already holds (setStatus below, core method "status")
  const statuses = {};
  // ---------- Core methods (app:core:<method>) ----------
  const core = {
    status: (key) => (Object.hasOwn(statuses, String(key)) ? statuses[String(key)] : null),
    manifests: () => [...apps.values()].map((a) => publicManifest(a.manifest, rendererDir || path.join(appsDir, "..", "renderer"))),
    settings: () => settings.publicView(),
    describeSettings: () => settings.describe(),
    setSetting: (key, value) => settings.set(key, value),
    resetSetting: (key) => settings.reset(key),
    dots: () => notify.list(),
    clearDot: (id) => notify.clear(id),
    setMuted: (id, on) => notify.setMuted(id, !!on),
    fullApps: () => FULL_APPS.map(([key, label]) => ({ key, label, url: settings.get(`fullApps.${key}`) })),
    openFullApp: (key) => openFullApp(key),
    openExternal: async (url) => { await shell.openExternal(safeExternal(url)); return true; },
    // Scheduled jobs (Settings)
    jobs: () => scheduler.list(),
    runJob: async (jobId) => { const r = await scheduler.run(String(jobId), "manual"); return { ...r, job: scheduler.get(String(jobId)) }; },
    setJobEnabled: (jobId, on) => scheduler.setEnabled(String(jobId), !!on),
    monitorState: () => (monitor ? monitor.state() : { screens: 1 }),
    setMonitor: (on) => { if (!monitor) throw new Error("Not available here"); return monitor.set(!!on); },
    cameraState: () => (camera ? camera.state() : { cameras: [] }),
    setCamera: (id, on) => { if (!camera) throw new Error("Not available here"); return camera.set(String(id), !!on); },
    logPath: () => log.file,
    revealLog: () => { if (log.file) shell.showItemInFolder(log.file); return true; },
    // Renderer-side log lines land in the same file
    log: (level, msg, data) => {
      const lvl = ["debug", "info", "warn", "error"].includes(level) ? level : "info";
      log.child("renderer")[lvl](String(msg).slice(0, 500), data);
      return true;
    },
  };

  // Settings changes reach the renderer (without secrets)
  settings.onChange(({ key }) => {
    const spec = settings.describe().find((s) => s.key === key);
    bus.emit("core:settings", { key, value: spec && spec.secret ? undefined : settings.get(key), secret: !!(spec && spec.secret) }, { toRenderer: true });
  });

  function start() {
    for (const [method, fn] of Object.entries(core)) handle("core", method, fn);
    ipcMain.on(ipc.EMIT, (_e, name, payload) => {
      try {
        bus.emit(name, payload, { source: "renderer" });
      } catch (err) {
        log.warn("renderer emitted a bad event", { name, error: err.message });
      }
    });

    const { apps: manifests, errors } = loadRegistry(appsDir, { only });
    registryErrors = errors;
    for (const e of errors) log.error("app skipped", { reason: e });

    for (const manifest of manifests) {
      try {
        if (Object.keys(manifest.settings).length) settings.extend(manifest.settings);
        let methods = {}, service = null;
        if (manifest.service) {
          const factory = require(path.join(manifest.dir, manifest.service));
          const create = typeof factory === "function" ? factory : factory.create;
          if (typeof create !== "function") throw new Error("service must export a function (ctx) => ({ methods })");
          service = create(contextFor(manifest)) || {};
          methods = service.methods || {};
        }
        for (const [method, fn] of Object.entries(methods)) {
          if (typeof fn === "function") handle(manifest.id, method, fn);
        }
        apps.set(manifest.id, { manifest, service, methods });
        log.info("app loaded", { id: manifest.id, methods: Object.keys(methods) });
      } catch (err) {
        registryErrors.push(`${manifest.id}: ${err.message}`);
        log.error("app failed to load", { id: manifest.id, error: err.message, stack: err.stack });
      }
    }
    // Core's own job: dated copies of the Actual data and the Ivri store
    try {
      scheduler.register("core", {
        id: "backup", label: "Backups", schedule: { daily: "03:45" }, important: true, timeoutMs: 20 * 60 * 1000,
        run: () => backup.run({ userData, keep: 14, now: opts.now ? opts.now() : Date.now(), log: log.child("backup") }),
      });
    } catch (err) { log.error("backup job", { error: err.message }); }
    if (!headless) {
      for (const { service, manifest } of apps.values()) {
        try { service?.start?.(); } catch (err) { log.error("app start failed", { id: manifest.id, error: err.message }); }
      }
    }
    return { apps: [...apps.keys()], errors: registryErrors };
  }

  async function stop() {
    scheduler.stop();
    for (const { service, manifest } of apps.values()) {
      try { await service?.stop?.(); } catch (err) { log.error("app stop failed", { id: manifest.id, error: err.message }); }
    }
    for (const ch of handled) ipcMain.removeHandler?.(ch);
    handled.length = 0;
    keys?.stop();
  }

  return {
    start, stop, settings, stores, bus, notify, log, callApp, openFullApp, scheduler,
    setStatus: (key, value) => { statuses[key] = value; bus.emit("core:status", { key, value }, { toRenderer: true }); },
    manifest: (id) => (apps.get(id) ? apps.get(id).manifest : null),
    openPanel: () => openPanel,
    apps: () => [...apps.values()].map((a) => a.manifest),
    errors: () => registryErrors,
  };
}

module.exports = { createPlatform, safeExternal };
