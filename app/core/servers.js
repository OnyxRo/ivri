// Background servers for the full apps Ivri Home shows inside itself.
// Each one starts when its page opens and stops a while after it closes, so
// nothing heavy sits in memory unless you're using it.
const path = require("path");
const fs = require("fs");
const http = require("http");
const https = require("https");
const { spawn, spawnSync, execFile } = require("child_process");

const STIRLING_DIR = path.join(process.env.ProgramFiles || "C:\\Program Files", "Stirling PDF");
const STIRLING_JAVA = path.join(STIRLING_DIR, "runtime", "jre", "bin", "java.exe");
const STIRLING_FLAGS = ["-Xmx640m", "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1"];
const WSL_DISTRO = process.env.IVRI_WSL_DISTRO || "Ubuntu";

// How long a server stays up after its page closes. Reopening one that's
// still up is instant, and this laptop has the memory for it (16 GB).
const MIN = 60 * 1000;
const IDLE_DEFAULT = 10 * MIN;

// ---------- Stirling-PDF start-up cache ----------
// Java 25 can save the classes Spring loads at start into an AOT cache
// (JEP 483). With it Stirling answers in about 7 seconds instead of 15.
// It's built once per jar, in the background at low priority after Stirling
// has been used and closed: the jar is unpacked (Spring Boot's jarmode
// tools), then started once with -XX:AOTCacheOutput and stopped as soon as
// Spring is up. A cache that doesn't match the jar is ignored by Java.
function stirlingAotDir(appDir, userData) {
  const jar = path.join(appDir, "servers", "stirling-pdf", "Stirling-PDF.jar");
  let st;
  try { st = fs.statSync(jar); } catch { return null; }
  return { jar, dir: path.join(userData, "stirling-pdf", "aot", `${st.size}-${Math.round(st.mtimeMs)}`) };
}
function stirlingAot(appDir, userData) {
  const d = stirlingAotDir(appDir, userData);
  if (!d || !fs.existsSync(path.join(d.dir, "ready.json"))) return null;
  const jar = path.join(d.dir, "ex", "Stirling-PDF.jar"), cache = path.join(d.dir, "app.aot");
  return fs.existsSync(jar) && fs.existsSync(cache) ? { jar, cache } : null;
}
let aotBuilding = false;
async function buildStirlingAot({ appDir, userData, log, spawnImpl = spawn }) {
  const d = stirlingAotDir(appDir, userData);
  if (aotBuilding || !d || !fs.existsSync(STIRLING_JAVA) || stirlingAot(appDir, userData)) return false;
  const failed = path.join(d.dir, "failed.json");
  try { if (Date.now() - fs.statSync(failed).mtimeMs < 24 * 60 * MIN) return false; } catch {}
  aotBuilding = true;
  const t0 = Date.now();
  const low = (child) => { try { require("os").setPriority(child.pid, require("os").constants.priority.PRIORITY_BELOW_NORMAL); } catch {} };
  const runJava = (args, cwd, env = {}) => new Promise((resolve) => {
    fs.mkdirSync(cwd, { recursive: true });
    const out = fs.openSync(path.join(d.dir, "build.log"), "a");
    const c = spawnImpl(STIRLING_JAVA, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ["ignore", out, out] });
    low(c);
    const timer = setTimeout(() => { try { spawnSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { windowsHide: true }); } catch {} }, 20 * MIN);
    c.on("error", () => { clearTimeout(timer); resolve(false); });
    c.on("close", (code) => { clearTimeout(timer); try { fs.closeSync(out); } catch {} resolve(code === 0); });
  });
  try {
    fs.rmSync(d.dir, { recursive: true, force: true });
    fs.mkdirSync(d.dir, { recursive: true });
    log.info("stirling start-up cache: building");
    const ex = path.join(d.dir, "ex");
    if (!(await runJava(["-Djarmode=tools", "-jar", d.jar, "extract", "--destination", ex], d.dir))) throw new Error("unpacking the jar failed");
    // Its own port and folder, so it can run while the real one is up
    const ok = await runJava([...STIRLING_FLAGS, `-XX:AOTCacheOutput=${path.join(d.dir, "app.aot")}`, "-Dspring.context.exit=onRefresh", "-jar", path.join(ex, "Stirling-PDF.jar")],
      path.join(d.dir, "train"), { SERVER_PORT: "8183", SERVER_ADDRESS: "127.0.0.1", SECURITY_ENABLELOGIN: "false", SYSTEM_ENABLEANALYTICS: "false", SYSTEM_SHOWUPDATE: "false" });
    if (!ok || !fs.existsSync(path.join(d.dir, "app.aot"))) throw new Error("the training run failed");
    fs.rmSync(path.join(d.dir, "train"), { recursive: true, force: true });
    fs.writeFileSync(path.join(d.dir, "ready.json"), JSON.stringify({ at: new Date().toISOString(), ms: Date.now() - t0 }));
    // Caches for older jars
    for (const old of fs.readdirSync(path.dirname(d.dir))) if (path.join(path.dirname(d.dir), old) !== d.dir) fs.rmSync(path.join(path.dirname(d.dir), old), { recursive: true, force: true });
    log.info("stirling start-up cache: ready", { seconds: Math.round((Date.now() - t0) / 1000) });
    return true;
  } catch (err) {
    log.warn("stirling start-up cache: failed", { error: err.message });
    try { fs.mkdirSync(d.dir, { recursive: true }); fs.writeFileSync(failed, JSON.stringify({ at: new Date().toISOString(), error: err.message })); } catch {}
    return false;
  } finally {
    aotBuilding = false;
  }
}

// ---------- Stirling-PDF's helper programs ----------
// OCR, compress and repair need Ghostscript, qpdf, Tesseract and OCRmyPDF.
// Stirling finds them with "where gs", "where qpdf" and so on, so their
// folders go first on Stirling's PATH. They're installed per user (no admin)
// under %LOCALAPPDATA%\Programs, or in the usual Program Files folders.
// Ghostscript on Windows is gswin64c.exe; Stirling asks for gs, so a copy
// named gs.exe is made next to Ivri's Stirling data when there isn't one.
function stirlingTools({ userData, env = process.env, exists = fs.existsSync, readdir = (d) => fs.readdirSync(d), copy = fs.copyFileSync } = {}) {
  const local = path.join(env.LOCALAPPDATA || path.join(env.USERPROFILE || "", "AppData", "Local"), "Programs");
  const pf = env.ProgramFiles || "C:\\Program Files";
  // Newest versioned folder first ("C:\Program Files\gs\gs10.08.0")
  const versioned = (dir, prefix) => { try { return readdir(dir).filter((n) => n.toLowerCase().startsWith(prefix)).sort().reverse().map((n) => path.join(dir, n)); } catch { return []; } };
  const first = (list, file) => list.find((d) => exists(path.join(d, file))) || null;

  let gs = first([path.join(local, "Ghostscript", "bin"), ...versioned(path.join(pf, "gs"), "gs").map((d) => path.join(d, "bin"))], "gswin64c.exe");
  if (gs && !exists(path.join(gs, "gs.exe")) && userData) {
    const shim = path.join(userData, "stirling-pdf", "bin");
    try {
      fs.mkdirSync(shim, { recursive: true });
      copy(path.join(gs, "gswin64c.exe"), path.join(shim, "gs.exe"));
      copy(path.join(gs, "gsdll64.dll"), path.join(shim, "gsdll64.dll"));
      gs = shim;
    } catch { gs = null; }
  }
  const tesseract = first([path.join(local, "Tesseract-OCR"), path.join(pf, "Tesseract-OCR")], "tesseract.exe");
  const qpdf = first([path.join(local, "qpdf", "bin"), ...versioned(pf, "qpdf").map((d) => path.join(d, "bin"))], "qpdf.exe");
  // OCRmyPDF comes from pip, so it's wherever Python keeps its scripts
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  const onPath = String(env[pathKey] || "").split(";").filter(Boolean);
  const ocrmypdf = onPath.map((d) => path.join(d, "ocrmypdf.exe")).find((p) => exists(p)) || null;
  const soffice = [path.join(pf, "LibreOffice", "program", "soffice.exe")].find((p) => exists(p)) || null;

  const dirs = [gs, tesseract, qpdf].filter(Boolean);
  return {
    gs, tesseract, qpdf, ocrmypdf, soffice,
    missing: [["Ghostscript", gs], ["Tesseract", tesseract], ["qpdf", qpdf], ["OCRmyPDF", ocrmypdf]].filter(([, v]) => !v).map(([n]) => n),
    env: {
      [pathKey]: [...dirs, ...onPath].join(";"),
      ...(tesseract ? { SYSTEM_TESSDATADIR: path.join(tesseract, "tessdata"), TESSDATA_PREFIX: path.join(tesseract, "tessdata") } : {}),
      ...(ocrmypdf ? { SYSTEM_CUSTOMPATHS_OPERATIONS_OCRMYPDF: ocrmypdf } : {}),
      ...(soffice ? { SYSTEM_CUSTOMPATHS_OPERATIONS_SOFFICE: soffice } : {}),
    },
  };
}

// Stirling's own switches for the trimmed look (setting home.bareApps): the
// Ivri name, no onboarding slides, easter eggs, phone upload or settings
// gear, unavailable tools hidden, and tools an aide doesn't use turned off.
// Every key is set either way (back to Stirling's default when it's off),
// because Stirling writes the values it ran with into settings.yml.
const STIRLING_UNUSED = [
  "pdf-to-cbr", "pdf-to-cbz", "cbz-to-pdf", "pdf-to-epub", "ebook-to-pdf", "pdf-to-video", "scanner-effect",
  "replace-invert-pdf", "show-javascript", "booklet-imposition", "pdf-to-vector", "vector-to-pdf",
  "pdf-to-xml", "pdf-to-json", "json-to-pdf", "url-to-pdf",
];
function stirlingLook(bare) {
  return {
    UI_APPNAMENAVBAR: bare ? "Ivri PDF" : "",
    UI_DEFAULTHIDEUNAVAILABLETOOLS: String(bare),
    UI_DEFAULTHIDEUNAVAILABLECONVERSIONS: String(bare),
    UI_HIDEDISABLEDTOOLS_GOOGLEDRIVE: String(bare),
    UI_HIDEDISABLEDTOOLS_MOBILEQRSCANNER: String(bare),
    SYSTEM_ENABLEDESKTOPINSTALLSLIDE: String(!bare),
    SYSTEM_ENABLEEASTEREGGS: String(!bare),
    SYSTEM_ENABLEMOBILESCANNER: String(!bare),
    SYSTEM_ENABLEMOBILESIGNATURE: String(!bare),
    SYSTEM_SHOWSETTINGSWHENNOLOGIN: String(!bare),
    ENDPOINTS_TOREMOVE: bare ? STIRLING_UNUSED.join(",") : "",
    ENDPOINTS_GROUPSTOREMOVE: bare ? "DeveloperDocs,DeveloperTools,Calibre,FFmpeg" : "",
  };
}

// C:\Users\x -> /mnt/c/Users/x
function wslPath(p) {
  return p.replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`).split(path.sep).join("/");
}

function definitions({ appDir, userData, running = new Map(), log = null, setting = null }) {
  const buildLog = log || { info() {}, warn() {} };
  const bare = () => { try { return setting ? setting("home.bareApps") !== false : true; } catch { return true; } };
  const yarrDir = path.join(appDir, "servers", "yarr");
  return {
    actual: {
      name: "Actual",
      port: 5006,
      // Light (one Node process) and slow to start (10 to 20 seconds), and the
      // Budget card reads it, so it stays up for half an hour
      idleMs: 30 * MIN,
      // Native modules in servers/actual were built for the system Node, not Electron's
      command: () => ({
        file: "node",
        args: [path.join(appDir, "servers", "actual", "node_modules", "@actual-app", "sync-server", "build", "bin", "actual-server.js")],
        // Sign in once: the login token never expires
        env: { ACTUAL_PORT: "5006", ACTUAL_HOSTNAME: "127.0.0.1", ACTUAL_DATA_DIR: path.join(userData, "actual"), ACTUAL_TOKEN_EXPIRATION: "never" },
        cwd: path.join(userData, "actual"),
      }),
      check: () => fs.existsSync(path.join(appDir, "servers", "actual", "node_modules", "@actual-app", "sync-server")),
      missing: "Run npm install in app/servers/actual",
    },
    "stirling-pdf": {
      name: "Stirling-PDF",
      port: 8181,
      // The jar in the desktop install is API only (its interface lives in the
      // desktop program), so this uses the release jar that includes the web
      // interface, run with the Java the desktop install brings
      // Uses the start-up cache once it's built (twice as fast)
      afterStop: () => setTimeout(() => buildStirlingAot({ appDir, userData, log: buildLog }).catch(() => {}), 30000),
      command: () => {
        const jar = path.join(appDir, "servers", "stirling-pdf", "Stirling-PDF.jar");
        const aot = stirlingAot(appDir, userData);
        return {
          file: STIRLING_JAVA,
          args: [...STIRLING_FLAGS, ...(aot ? [`-XX:AOTCache=${aot.cache}`, "-jar", aot.jar] : ["-jar", jar])],
          env: {
            SERVER_PORT: "8181", SERVER_ADDRESS: "127.0.0.1",
            SECURITY_ENABLELOGIN: "false", SYSTEM_ENABLEANALYTICS: "false", SYSTEM_SHOWUPDATE: "false",
            ...stirlingTools({ userData }).env,
            ...stirlingLook(bare()),
          },
          cwd: path.join(userData, "stirling-pdf"),
        };
      },
      check: () => fs.existsSync(path.join(STIRLING_DIR, "runtime", "jre", "bin", "java.exe"))
        && fs.existsSync(path.join(appDir, "servers", "stirling-pdf", "Stirling-PDF.jar")),
      missing: "Needs Stirling-PDF for Windows and app/servers/stirling-pdf/Stirling-PDF.jar",
    },
    yarr: {
      name: "yarr",
      port: 7070,
      idleMs: 30 * MIN,
      command: () => ({
        file: path.join(yarrDir, "yarr.exe"),
        args: ["-addr", "127.0.0.1:7070", "-db", path.join(userData, "yarr", "storage.db")],
        env: {},
        cwd: path.join(userData, "yarr"),
      }),
      check: () => fs.existsSync(path.join(appDir, "servers", "yarr", "yarr.exe")),
      missing: "Put yarr.exe (github.com/nkanaev/yarr, Releases) in app/servers/yarr",
    },
    // Paperless-ngx runs inside WSL Ubuntu (it has no Windows build and Docker
    // isn't installed). Installed once by servers/paperless/install.sh; start.sh
    // runs redis, the web server, the task worker and the consumer. WSL2
    // forwards 127.0.0.1:8010 to Windows.
    paperless: {
      name: "Paperless-ngx",
      port: 8010,
      startMs: 240000,
      command: () => ({
        file: "wsl.exe",
        args: ["-d", WSL_DISTRO, "-u", "root", "--", "bash", wslPath(path.join(appDir, "servers", "paperless", "start.sh"))],
        env: {},
        cwd: path.join(userData, "paperless"),
      }),
      // Killing wsl.exe doesn't stop the Linux processes
      stop: () => spawnSync("wsl.exe", ["-d", WSL_DISTRO, "-u", "root", "--", "bash",
        wslPath(path.join(appDir, "servers", "paperless", "stop.sh"))], { windowsHide: true, timeout: 20000 }),
      // Async: the first WSL call of the day boots the VM, which takes a few seconds
      check: () => new Promise((resolve) => {
        execFile("wsl.exe", ["-d", WSL_DISTRO, "-u", "root", "--", "test", "-x", "/opt/paperless/.venv/bin/granian"],
          { windowsHide: true, timeout: 60000 }, (err) => resolve(!err));
      }),
      missing: "Install Paperless-ngx in WSL with app/servers/paperless/install.sh",
    },
    // Vaultwarden (passwords, works with the Bitwarden apps and browser
    // extension) runs inside WSL Ubuntu too: it only ships as a Docker image.
    // Installed once by servers/vaultwarden/install.sh. Each start first
    // copies the vault to <Ivri data>\vaultwarden\backups on Windows.
    vaultwarden: {
      name: "Vaultwarden",
      port: 8020,
      // Bitwarden clients refuse http:// servers, so it serves HTTPS with a
      // mkcert certificate from <Ivri data>\vaultwarden\tls (trusted once
      // the user runs "mkcert -install")
      https: () => fs.existsSync(path.join(userData, "vaultwarden", "tls", "cert.pem")),
      startMs: 90000,
      command: () => {
        const backups = path.join(userData, "vaultwarden", "backups");
        fs.mkdirSync(backups, { recursive: true });
        return {
          file: "wsl.exe",
          args: ["-d", WSL_DISTRO, "-u", "root", "--", "bash", wslPath(path.join(appDir, "servers", "vaultwarden", "start.sh")), wslPath(backups),
            wslPath(path.join(userData, "vaultwarden", "tls"))],
          env: {},
          cwd: path.join(userData, "vaultwarden"),
        };
      },
      stop: () => spawnSync("wsl.exe", ["-d", WSL_DISTRO, "-u", "root", "--", "bash",
        wslPath(path.join(appDir, "servers", "vaultwarden", "stop.sh"))], { windowsHide: true, timeout: 20000 }),
      check: () => new Promise((resolve) => {
        execFile("wsl.exe", ["-d", WSL_DISTRO, "-u", "root", "--", "test", "-x", "/opt/vaultwarden/vaultwarden"],
          { windowsHide: true, timeout: 60000 }, (err) => resolve(!err));
      }),
      missing: "Install Vaultwarden in WSL with app/servers/vaultwarden/install.sh",
    },
  };
}

function useHttps(def) { return typeof def.https === "function" ? def.https() : !!def.https; }

// Local servers only, so the TLS check is skipped (Node doesn't read the
// Windows certificate store that mkcert installs into)
function ping(port, secure = false) {
  return new Promise((resolve) => {
    const req = (secure ? https : http).get({ host: "127.0.0.1", port, path: "/", timeout: 1500, rejectUnauthorized: false }, (res) => { res.resume(); resolve(res.statusCode < 500); });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
}

// Poll until check() is true, stopped() says to give up, or limitMs passes.
// Only time awake counts: a laptop that sleeps while a server starts jumps
// the clock by hours, and that's no reason to give up on it
async function waitUntilUp(check, { limitMs, stopped = () => false, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let waited = 0, last = now();
  while (!stopped() && waited < limitMs) {
    if (await check()) return true;
    await sleep(700);
    const t = now();
    waited += Math.min(Math.max(0, t - last), 10000);
    last = t;
  }
  return false;
}

// idleMs overrides every server's own stay-up time (the headless run passes 1s)
function createServers({ appDir, userData, log, idleMs = null, setting = null }) {
  const running = new Map(); // id -> { child, ready: Promise<url>, idleTimer, holders: Set }
  const defs = definitions({ appDir, userData, running, log, setting });
  let onStop = () => {};

  function kill(id) {
    const r = running.get(id);
    if (!r) return;
    clearTimeout(r.idleTimer);
    running.delete(id);
    if (r.child && r.child.exitCode === null) {
      // Take the whole tree down; Java and Node can leave helpers behind
      spawnSync("taskkill", ["/pid", String(r.child.pid), "/T", "/F"], { windowsHide: true });
    }
    if (r.child && defs[id].stop) defs[id].stop();
    if (r.handle) r.handle.close().catch(() => {});
    // Let go of the servers this one started
    for (const need of defs[id].needs || []) release(need, `server:${id}`);
    log.info("server stopped", { id });
    onStop(id);
    if (defs[id].afterStop && idleMs == null) { try { defs[id].afterStop(); } catch {} }
  }

  // Each caller holds the server under its own name ("home" for the Home
  // page, an app id for a service); it stops only once nobody holds it
  const starting = new Map(); // id -> promise, so two callers at once share one start
  function start(id, holder = "home") {
    const pending = starting.get(id);
    if (pending) return pending.then((url) => { const r = running.get(id); if (r) { clearTimeout(r.idleTimer); r.holders.add(holder); } return url; });
    const p = startOnce(id, holder).finally(() => starting.delete(id));
    starting.set(id, p);
    return p;
  }

  async function startOnce(id, holder = "home") {
    const def = defs[id];
    if (!def) throw new Error(`Unknown app ${id}`);
    const r = running.get(id);
    if (r) { clearTimeout(r.idleTimer); r.holders.add(holder); return r.ready; }
    if (!(await def.check())) throw new Error(def.missing);

    // Servers this one depends on; one that fails is logged, not fatal
    for (const need of def.needs || []) {
      try { await start(need, `server:${id}`); }
      catch (err) { log.warn("server needed by another failed", { id: need, for: id, error: err.message }); }
    }
    // Work to do once it answers; errors only get logged
    const after = (p) => (def.afterStart
      ? p.then((u) => { Promise.resolve().then(() => def.afterStart(u)).catch((err) => log.warn("after start failed", { id, error: err.message })); return u; })
      : p);

    const secure = useHttps(def);
    const url = `${secure ? "https" : "http"}://127.0.0.1:${def.port}/`;
    // Something already answering there (a copy left from before): use it
    if (await ping(def.port, secure)) {
      const ready = after(Promise.resolve(url));
      running.set(id, { child: null, ready, holders: new Set([holder]) });
      return ready;
    }
    // Served from inside Ivri, no child process
    if (def.serve) {
      const entry = { child: null, holders: new Set([holder]) };
      entry.ready = after(Promise.resolve().then(def.serve).then((handle) => {
        entry.handle = handle;
        log.info("server ready", { id });
        return url;
      }, (err) => { running.delete(id); throw err; }));
      running.set(id, entry);
      return entry.ready;
    }
    const cmd = def.command();
    fs.mkdirSync(cmd.cwd, { recursive: true });
    const logFile = fs.openSync(path.join(cmd.cwd, "server.log"), "a");
    const child = spawn(cmd.file, cmd.args, {
      cwd: cmd.cwd, env: { ...process.env, ...cmd.env }, windowsHide: true, stdio: ["ignore", logFile, logFile],
    });
    log.info("server starting", { id, pid: child.pid });

    const ready = new Promise((resolve, reject) => {
      let done = false;
      child.once("error", (err) => { done = true; running.delete(id); reject(new Error(err.code === "ENOENT" ? `${cmd.file} was not found` : err.message)); });
      child.once("exit", (code) => { if (!done) { done = true; running.delete(id); reject(new Error(`${def.name} stopped while starting (code ${code})`)); } });
      (async function poll() {
        const up = await waitUntilUp(() => ping(def.port, secure), { limitMs: def.startMs || 120000, stopped: () => done });
        if (done) return;
        done = true;
        if (up) { log.info("server ready", { id }); return resolve(url); }
        kill(id);
        reject(new Error(`${def.name} took too long to start`));
      })();
    });
    const done = after(ready);
    running.set(id, { child, ready: done, holders: new Set([holder]) });
    return done;
  }

  // Called when its page closes: stop after a quiet spell, unless it reopens
  function release(id, holder = "home") {
    const r = running.get(id);
    if (!r) return;
    r.holders.delete(holder);
    if (r.holders.size) return;
    clearTimeout(r.idleTimer);
    r.idleTimer = setTimeout(() => kill(id), idleMs ?? defs[id].idleMs ?? IDLE_DEFAULT);
  }

  // Up right now: started by Ivri, or something already answering on its port
  async function isUp(id) {
    const def = defs[id];
    if (!def) return false;
    const r = running.get(id);
    if (r) { try { await r.ready; return true; } catch { return false; } }
    return ping(def.port, useHttps(def));
  }

  // Stop a server Ivri started, run fn, then start it again for whoever held
  // it (the nightly database swap needs Datasette to let go of its files).
  // A server Ivri didn't start can't be stopped; fn runs anyway.
  async function pause(id, fn) {
    const r = running.get(id);
    if (!r || !r.child) return fn();
    const holders = [...r.holders];
    log.info("server paused", { id, holders });
    kill(id);
    try { return await fn(); }
    finally { for (const h of holders) start(id, h).catch((err) => log.warn("server didn't come back after a pause", { id, error: err.message })); }
  }

  function stopAll() { for (const id of [...running.keys()]) kill(id); }

  return { start, release, isUp, pause, stop: kill, stopAll, onStop: (fn) => { onStop = fn; }, name: (id) => defs[id]?.name, has: (id) => !!defs[id],
    // Whether the app behind a tile is on this PC yet, and what's missing when it isn't
    installed: async (id) => (defs[id] ? { ok: !!(await Promise.resolve(defs[id].check()).catch(() => false)), missing: defs[id].missing } : { ok: true, missing: "" }) };
}

module.exports = { createServers, definitions, buildStirlingAot, stirlingAot, stirlingTools, stirlingLook, STIRLING_UNUSED, waitUntilUp };
