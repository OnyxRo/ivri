// A LibreOffice that stays running between document conversions.
//
// Starting soffice takes 10 to 20 seconds on this laptop, and the plain
// `soffice --convert-to` pays that every time. lo_server.py (run with
// LibreOffice's own Python, which has uno) keeps one headless copy up and
// converts over its UNO pipe in about a second. It starts when the Files
// panel opens (warm()) or on the first document step, and stops after 10
// minutes without a conversion. If it can't start, callers fall back to the
// plain command.
const path = require("path");
const fs = require("fs");
const { spawn, execFileSync } = require("child_process");

const IDLE_MS = 10 * 60 * 1000;
const START_MS = 90 * 1000;
const STEP_MS = 2 * 60 * 1000;

function createWarmOffice({ soffice, profile, spawnImpl = spawn, log = null }) {
  const python = soffice && path.join(path.dirname(soffice), "python.exe");
  // The UNO pipe needs soffice.exe itself: started through the soffice.com
  // console wrapper, LibreOffice dropped the connection mid-conversion
  if (soffice && /\.com$/i.test(soffice) && fs.existsSync(soffice.replace(/\.com$/i, ".exe"))) soffice = soffice.replace(/\.com$/i, ".exe");
  const usable = !!(soffice && fs.existsSync(python) && process.env.IVRI_LO_WARM !== "0");
  let helper = null; // { child, ready: Promise<boolean>, pending: Map, buf }
  let idle = null, seq = 0;

  function stop() {
    clearTimeout(idle);
    const h = helper;
    helper = null;
    if (!h) return;
    for (const p of h.pending.values()) p.resolve({ ok: false, error: "LibreOffice helper stopped" });
    h.pending.clear();
    // Closing stdin lets it shut LibreOffice down cleanly; force it if that stalls
    try { h.child.stdin.end(); } catch {}
    const t = setTimeout(() => { try { execFileSync("taskkill", ["/pid", String(h.child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" }); } catch {} }, 8000);
    if (t.unref) t.unref();
  }
  function touch() {
    clearTimeout(idle);
    idle = setTimeout(stop, IDLE_MS);
    if (idle.unref) idle.unref();
  }

  function start() {
    if (helper) return helper;
    const child = spawnImpl(python, [path.join(__dirname, "lo_server.py"), soffice, profile], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const h = { child, pending: new Map(), buf: "" };
    helper = h;
    let onReady;
    h.ready = new Promise((r) => { onReady = r; });
    const timer = setTimeout(() => { if (helper === h) { log?.warn("libreoffice helper didn't start in time"); stop(); } onReady(false); }, START_MS);
    child.stdout.on("data", (d) => {
      h.buf += d;
      let i;
      while ((i = h.buf.indexOf("\n")) >= 0) {
        const line = h.buf.slice(0, i).trim(); h.buf = h.buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if ("ready" in m) { clearTimeout(timer); if (!m.ready) log?.warn("libreoffice helper failed", { error: m.error }); onReady(!!m.ready); continue; }
        const p = h.pending.get(m.id);
        if (p) { h.pending.delete(m.id); p.resolve(m.ok ? { ok: true } : { ok: false, error: m.error || "LibreOffice couldn't convert it" }); }
      }
    });
    let err = "";
    child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    const gone = () => {
      clearTimeout(timer);
      onReady(false);
      if (helper === h) { helper = null; clearTimeout(idle); }
      for (const p of h.pending.values()) p.resolve({ ok: false, error: "LibreOffice helper stopped" });
      h.pending.clear();
    };
    child.on("error", gone);
    child.on("close", (code) => { if (code) log?.warn("libreoffice helper exited", { code, error: err.trim().split("\n").slice(-1)[0] }); gone(); });
    if (child.stdin.on) child.stdin.on("error", () => {});
    touch();
    return h;
  }

  // Start it ahead of time (the Files panel opened)
  function warm() {
    if (!usable) return false;
    start();
    touch();
    return true;
  }

  // Convert `input` to `out` with a LibreOffice filter. null when the warm
  // copy isn't available, so the caller uses the plain command instead.
  async function convert(input, out, filter, options = "") {
    if (!usable) return null;
    const h = start();
    if (!(await h.ready)) return null;
    if (helper !== h) return null;
    touch();
    const id = ++seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        h.pending.delete(id);
        // A stuck document would block the next one: start over next time
        stop();
        resolve({ ok: false, error: "LibreOffice took too long" });
      }, STEP_MS);
      h.pending.set(id, { resolve: (r) => { clearTimeout(timer); touch(); resolve(r); } });
      h.child.stdin.write(JSON.stringify({ id, in: input, out, filter, options }) + "\n");
    });
  }

  return { warm, convert, stop, usable, running: () => !!helper };
}

module.exports = { createWarmOffice };
