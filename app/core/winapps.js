// The apps installed on this PC (Start menu apps, Store apps like Netflix)
// with their icons, for the search box on Ivri Home. winapps.ps1 does the
// listing; the result is kept in the Ivri data folder so search works at
// once after a restart, and refreshed in the background.
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const STALE_MS = 30 * 60 * 1000;

function createWinApps({ userData, log }) {
  const file = path.join(userData, "winapps.json");
  const iconDir = path.join(userData, "app-icons");
  let apps = null;      // [{ name, id, icon: data URL }]
  let loadedAt = 0;
  let running = null;

  function read() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      const out = [];
      for (const a of Array.isArray(raw) ? raw : []) {
        if (!a || !a.name || !a.id) continue;
        let icon = "";
        try { if (a.icon) icon = "data:image/png;base64," + fs.readFileSync(a.icon).toString("base64"); } catch {}
        out.push({ name: String(a.name), id: String(a.id), icon });
      }
      out.sort((x, y) => x.name.localeCompare(y.name));
      return out;
    } catch { return null; }
  }

  function refresh() {
    if (running) return running;
    running = new Promise((resolve) => {
      const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
        path.join(__dirname, "winapps.ps1"), "-Out", file, "-IconDir", iconDir], { windowsHide: true });
      let err = "";
      c.stderr.on("data", (d) => { err += d; });
      c.on("error", (e) => { err += e.message; });
      c.on("close", (code) => {
        if (code !== 0) log.warn("app list failed", { code, error: err.slice(0, 400) });
        const next = read();
        if (next) { apps = next; loadedAt = Date.now(); }
        running = null;
        resolve(apps || []);
      });
    });
    return running;
  }

  // Answers from what's saved right away; refreshes behind if it's old
  async function list() {
    if (!apps) {
      apps = read();
      if (apps) { try { loadedAt = fs.statSync(file).mtimeMs; } catch {} }
    }
    if (!apps) return refresh();
    if (Date.now() - loadedAt > STALE_MS) refresh();
    return apps;
  }

  // Opens an app by its Start menu ID. Only IDs from the list are accepted.
  async function launch(id) {
    const all = await list();
    const a = all.find((x) => x.id === String(id));
    if (!a) return false;
    spawn("explorer.exe", [`shell:AppsFolder\\${a.id}`], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return true;
  }

  return { list, launch, refresh };
}

module.exports = { createWinApps };
