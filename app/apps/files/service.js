// Files, main process side: file pickers, conversion through the converter
// graph in app/convert/, and opening results. Same behavior as before the
// move to the app platform; only the IPC channel names changed
// (files:convert is now app:files:convert, and so on).
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const { pathToFileURL } = require("url");
const os = require("os");
const converters = require("../../convert/converters");
const browser = require("../../core/browser");
const pdfTools = require("./pdf-tools");

// ---------- Recent files ----------
// What you've been working with: the newest files in Downloads plus what
// Windows lists under Recent items (its shortcuts point at the real files).
const SKIP = /\.(tmp|crdownload|part|partial|lnk|ini|url)$/i;

function newestIn(dir, limit) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (SKIP.test(n) || n.startsWith("~$")) continue;
    const p = path.join(dir, n);
    try {
      const st = fs.statSync(p);
      if (st.isFile()) out.push({ path: p, at: st.mtimeMs, from: "downloads" });
    } catch {}
  }
  return out.sort((a, b) => b.at - a.at).slice(0, limit);
}

function windowsRecent(limit, readShortcut) {
  const dir = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Recent");
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith(".lnk")); } catch { return []; }
  const links = [];
  for (const n of names) {
    const p = path.join(dir, n);
    try { links.push({ p, at: fs.statSync(p).mtimeMs }); } catch {}
  }
  links.sort((a, b) => b.at - a.at);
  const out = [];
  for (const l of links.slice(0, limit * 3)) {
    let target = null;
    try { target = readShortcut(l.p).target; } catch {}
    if (!target || SKIP.test(target)) continue;
    try { if (!fs.statSync(target).isFile()) continue; } catch { continue; }
    out.push({ path: target, at: l.at, from: "recent" });
    if (out.length >= limit) break;
  }
  return out;
}

// Merge sources, newest first, one entry per file
function mergeRecent(lists, limit) {
  const best = new Map();
  for (const f of lists.flat()) {
    const k = f.path.toLowerCase();
    if (!best.has(k) || best.get(k).at < f.at) best.set(k, f);
  }
  return [...best.values()].sort((a, b) => b.at - a.at).slice(0, limit);
}

const safeName = (s) => String(s || "page").replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "page";

// Open a finished file in Chrome when Chrome can show it, otherwise in its usual app
const CHROME_CAN_SHOW = new Set(["pdf", "png", "jpg", "jpeg", "webp", "avif", "gif", "bmp", "ico", "svg", "txt", "html", "htm",
  "mp3", "m4a", "wav", "flac", "ogg", "opus", "mp4", "webm", "mov"]);

function findChrome() {
  const roots = [process.env["ProgramFiles"], process.env["ProgramFiles(x86)"], process.env["LOCALAPPDATA"]].filter(Boolean);
  for (const r of roots) {
    const p = path.join(r, "Google", "Chrome", "Application", "chrome.exe");
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function create(ctx, deps = {}) {
  // A conversion that finishes while the panel is closed sets the Files dot
  let open = false;
  ctx.on("core:panel", (p) => { if (p && p.id === "files") open = !!p.open; });
  // Opening Files starts LibreOffice in the background (convert/lo-warm.js),
  // so a document conversion picked a moment later takes about a second
  ctx.on("core:panel", (p) => { if (p && p.id === "files" && p.open && !require("../../core/testmode").on) { try { converters.warm(); } catch {} } });
  const electron = deps.electron || (() => { try { return require("electron"); } catch { return {}; } })();

  // Writes a page PDF to Downloads under the tab's title. how: set when it's a
  // picture of the window, said back in the panel's note
  function savePdf(tab, pdf, how) {
    let host = "";
    try { host = new URL(tab.url).hostname; } catch {}
    const base = safeName(tab.title || host || "Page");
    let out = path.join(downloads, base + ".pdf");
    for (let i = 2; fs.existsSync(out); i++) out = path.join(downloads, `${base} (${i}).pdf`);
    fs.writeFileSync(out, pdf);
    noteConverted(out);
    ctx.log.info("web page saved as pdf", { kb: Math.round(pdf.length / 1024), picture: !!how });
    return { ok: true, out, title: tab.title, ...(how ? { note: `Saved ${path.basename(out)} to Downloads, ${how}` } : {}) };
  }

  // The whole page as you see it in the browser. scroll-capture.ps1 captures
  // the window where it is and scrolls it with wheel messages, without taking
  // focus or moving the pointer (Ivri's panel stays open), keeping only the
  // rows each scroll brought into view. Page 1 is the whole window; the rest
  // is the scrolled part, joined up and cut into window-tall pages.
  async function captureTabPdf(tab) {
    if (require("../../core/testmode").on) throw new Error("Screen copies are off in test mode");
    const { screen, BrowserWindow, nativeImage } = electron;
    if (!tab.hwnd || !BrowserWindow) throw new Error("Couldn't find the browser window");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-shot-"));
    const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
    try {
      const r = await new Promise((resolve) => {
        require("child_process").execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "scroll-capture.ps1"), "-Hwnd", String(tab.hwnd), "-OutDir", dir],
          { windowsHide: true, timeout: 4 * 60 * 1000 }, (err, stdout) => resolve({ err, out: String(stdout || "") }));
      });
      const files = fs.readdirSync(dir);
      if (!files.includes("frame-000.png")) throw new Error((r.out.match(/^error (.+)$/m) || [])[1] || "Couldn't capture the browser window");
      // Pictures are in screen pixels; CSS pixels are 1/96 inch
      const scale = (screen && screen.getPrimaryDisplay().scaleFactor) || 1;
      const px = (n) => `${(n / scale).toFixed(1)}px`;
      const pic = (f) => ({ f, ...nativeImage.createFromPath(path.join(dir, f)).getSize() });
      const pages = [[pic("frame-000.png")], ...files.filter((f) => /^page-\d+\.png$/.test(f)).sort().map((f) => [pic(f)])];
      // A last sliver (the bottom few rows) rides on the page before it
      const last = pages[pages.length - 1][0];
      if (pages.length > 2 && last.height < pages[1][0].height * 0.15) pages[pages.length - 2].push(pages.pop()[0]);
      const css = [], body = [];
      pages.forEach((imgs, i) => {
        const wd = Math.max(...imgs.map((x) => x.width)), ht = imgs.reduce((n, x) => n + x.height, 0);
        css.push(`@page p${i}{size:${px(wd)} ${px(ht)};margin:0}.p${i}{page:p${i}}`);
        body.push(`<div class="p${i}">${imgs.map((x) => `<img src="${x.f}" style="width:${px(x.width)}">`).join("")}</div>`);
      });
      fs.writeFileSync(path.join(dir, "page.html"), `<!doctype html><style>html,body{margin:0}img{display:block}div{break-after:page}${css.join("")}</style>${body.join("")}`);
      await w.loadFile(path.join(dir, "page.html"));
      const pdf = await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { marginType: "none" } });
      return { pdf, pages: pages.length };
    } finally {
      try { w.destroy(); } catch {}
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  }
  const readShortcut = deps.readShortcut || ((p) => electron.shell.readShortcutLink(p));
  const downloads = deps.downloads || (() => { try { return electron.app.getPath("downloads"); } catch { return path.join(os.homedir(), "Downloads"); } })();

  let pins = (ctx.store.read("pins", { list: [] }).list || []).filter((p) => typeof p === "string");
  const savePins = () => ctx.store.write("pins", { list: pins });

  // Converted files show up in Recent too
  let converted = ctx.store.read("converted", { list: [] }).list || [];
  const noteConverted = (out) => {
    converted = [{ path: out, at: Date.now(), from: "converted" }, ...converted.filter((c) => c.path !== out)].slice(0, 30);
    ctx.store.write("converted", { list: converted });
  };

  // How far a job has got, for the panel's progress ring: "progress" events
  // { job, fraction, estimated }. No job id, no events.
  const progressTo = (jobId) => (jobId == null ? null : (p) => ctx.emit("progress", { job: jobId, ...p }));

  const info = (f) => ({ ...f, name: path.basename(f.path), ext: path.extname(f.path).slice(1).toLowerCase(), pinned: pins.some((p) => p.toLowerCase() === f.path.toLowerCase()) });

  return {
    stop() { converters.stopWarm(); },
    methods: {
      // Pinned files first (kept in your order), then recent ones
      recent(limit = 30) {
        const n = Math.min(Number(limit) || 30, 100);
        const live = converted.filter((c) => fs.existsSync(c.path));
        const recent = mergeRecent([newestIn(downloads, n), windowsRecent(n, readShortcut), live], n)
          .filter((f) => !pins.some((p) => p.toLowerCase() === f.path.toLowerCase()));
        const pinned = pins.filter((p) => fs.existsSync(p)).map((p) => ({ path: p, at: 0, from: "pinned" }));
        return { pinned: pinned.map(info), recent: recent.map(info) };
      },
      pin(file, on) {
        pins = pins.filter((p) => p.toLowerCase() !== String(file).toLowerCase());
        if (on) pins.push(String(file));
        savePins();
        return true;
      },
      reorderPins(list) {
        if (!Array.isArray(list)) throw new Error("reorderPins needs a list");
        const keep = new Set(pins.map((p) => p.toLowerCase()));
        pins = list.map(String).filter((p) => keep.has(p.toLowerCase()));
        savePins();
        return true;
      },
      // Save the page you're on in Chrome or Edge as a PDF in Downloads. It's
      // printed like the browser's own Save as PDF (real, selectable text),
      // after scrolling the page once so lazy images load. The page loads in
      // Ivri's own hidden window, so pages that need you signed in may come
      // out as their signed-out version.
      // Pages that window can't load (the browser's own chrome:// and edge://
      // pages, or a page that fails or times out) are recorded instead from the
      // browser window as you see it, scrolled top to bottom, one screen per PDF
      // page (pictures, no text to select).
      // The ring is estimated: loading, scrolling and printing each get a third.
      async webToPdf(jobId) {
        const tracker = converters.progressTracker(progressTo(jobId), 3);
        let stage = tracker.step();
        stage.estimate(6);
        const next = (seconds) => { stage.end(); stage = tracker.step(); stage.estimate(seconds); };
        const quit = (r) => { stage.end(); return r; };
        const tab = await browser.activeTab();
        if (!tab) return quit({ ok: false, error: "Open the page in Chrome or Edge first" });
        if (browser.isFileAddress(tab.url)) return quit({ ok: false, error: "That page is already a file on this PC" });
        const { BrowserWindow } = electron;
        if (!BrowserWindow) return quit({ ok: false, error: "Not available here" });
        if (!browser.isWebAddress(tab.url)) {
          try { const c = await captureTabPdf(tab); return quit(savePdf(tab, c.pdf, `as you see it (${c.pages} page${c.pages === 1 ? "" : "s"})`)); }
          catch (err) { return quit({ ok: false, error: err.message }); }
        }
        const w = new BrowserWindow({ show: false, width: 1100, height: 1400, webPreferences: { offscreen: false, javascript: true, sandbox: true } });
        try {
          await Promise.race([
            w.loadURL(tab.url),
            new Promise((_, rej) => setTimeout(() => rej(new Error("The page took too long to load")), 45000)),
          ]);
          next(3);
          // Scroll to the bottom in steps so lazy-loaded images and text appear, then back up
          await w.webContents.executeJavaScript(`new Promise((done) => {
            let y = 0; const step = () => { y += innerHeight; scrollTo(0, y);
              if (y < document.documentElement.scrollHeight && y < 60000) setTimeout(step, 150); else { scrollTo(0, 0); setTimeout(done, 600); } };
            step(); })`, true);
          next(2);
          const pdf = await w.webContents.printToPDF({ printBackground: true, pageSize: "Letter", margins: { marginType: "default" } });
          return savePdf(tab, pdf);
        } catch (err) {
          ctx.log.warn("web page to pdf failed, saving what's on screen", { error: err.message });
          try { const c = await captureTabPdf(tab); return savePdf(tab, c.pdf, `as you see it (${c.pages} page${c.pages === 1 ? "" : "s"}), since the page wouldn't load on its own`); }
          catch (err2) {
            ctx.log.warn("screen copy failed too", { error: err2.message });
            return { ok: false, error: err.message || "Couldn't save that page" };
          }
        } finally {
          stage.end();
          try { w.destroy(); } catch {}
        }
      },
      async pick(filters) {
        const files = await ctx.dialog.open({ properties: ["openFile"], filters: filters || [] });
        return files[0] || null;
      },
      targets: (file) => converters.targetsFor(file),
      // jobId (from the panel) tags the "progress" events for its ring
      async convert(file, ext, jobId) {
        const r = await converters.convert(file, ext, { onProgress: progressTo(jobId) });
        if (r.ok) noteConverted(r.out);
        ctx.log.info(r.ok ? "converted" : "conversion failed", { ext, via: r.via, error: r.error });
        if (!open) ctx.notify.set(r.ok ? "conversion done" : "conversion failed");
        return r;
      },
      capabilities: () => converters.capabilities(),
      // One conversion plus quality, size and metadata steps, as one new file
      async process(file, plan, jobId) {
        const r = await converters.processFile(file, plan, { onProgress: progressTo(jobId) });
        if (r.unchanged) { ctx.log.info("nothing to change", { actions: plan && plan.actions, notes: r.notes }); return r; }
        if (r.ok) noteConverted(r.out);
        ctx.log.info(r.ok ? "processed" : "processing failed", { to: plan && plan.to, actions: plan && plan.actions, done: r.done, error: r.error });
        if (!open) ctx.notify.set(r.ok ? "file ready" : "file step failed");
        return r;
      },
      reveal: (file) => ctx.external.reveal(file),
      open: (file) => ctx.external.openPath(file),
      async view(file) {
        const ext = path.extname(file).slice(1).toLowerCase();
        const chrome = findChrome();
        if (chrome && CHROME_CAN_SHOW.has(ext)) {
          spawn(chrome, [pathToFileURL(file).href], { detached: true, stdio: "ignore" }).unref();
          return { ok: true, app: "chrome" };
        }
        const err = await ctx.external.openPath(file);
        return err ? { ok: false, error: err } : { ok: true, app: "default" };
      },
      ...pdfMethods(ctx, { noteConverted, isOpen: () => open }),
    },
  };
}

// ---------- PDF tools ----------
// Merge, split, compress, OCR and the rest, done by Stirling-PDF
// (apps/files/pdf-tools.js). Stirling is held under "files" while a tool
// runs and stays up for its usual quiet spell after, so a second tool is quick.
const STIRLING = "stirling-pdf";
function pdfMethods(ctx, { noteConverted, isOpen }) {
  return {
    // Compress, Rotate, To Word and To images are left off the panel (Shrink size
    // and the format list cover them); their requests still build for scripts
    pdfTools: () => pdfTools.TOOLS.filter((t) => !t.hidden),
    // Opening the tools starts Stirling in the background (7 to 15 seconds)
    async pdfWarm() {
      try { await ctx.servers.start(STIRLING); ctx.servers.release(STIRLING); return true; }
      catch (err) { ctx.log.warn("stirling warm failed", { error: err.message }); return false; }
    },
    async pdfPick(multi) {
      return ctx.dialog.open({ properties: multi ? ["openFile", "multiSelections"] : ["openFile"], filters: [{ name: "PDF", extensions: ["pdf"] }] });
    },
    async pdfRun(tool, files, opts) {
      // Bad input fails before Stirling is started
      try { pdfTools.buildRequest(tool, files, opts || {}); } catch (err) { return { ok: false, error: err.message }; }
      let url;
      try { url = await ctx.servers.start(STIRLING); }
      catch (err) { return { ok: false, error: `Stirling-PDF didn't start: ${err.message}` }; }
      try {
        const r = await pdfTools.runWithRepair(url, tool, files, opts || {});
        if (r.ok && !r.folder) noteConverted(r.out);
        ctx.log.info(r.ok ? "pdf tool done" : "pdf tool failed", { tool, error: r.error, repaired: !!r.repaired });
        if (!isOpen()) ctx.notify.set(r.ok ? "pdf tool done" : "pdf tool failed");
        return r;
      } finally {
        ctx.servers.release(STIRLING);
      }
    },
  };
}

module.exports = create;
module.exports.CHROME_CAN_SHOW = CHROME_CAN_SHOW;
module.exports.findChrome = findChrome;
module.exports.mergeRecent = mergeRecent;
module.exports.safeName = safeName;
