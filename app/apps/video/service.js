// Video, main process side: download the video on the tab you're on (or a
// pasted link) with yt-dlp, and make a faster or slower copy of a video with
// ffmpeg. Downloads land in Downloads; a speed copy lands next to its file.
// Videos with no link to download are recorded: the Chrome helper records
// the tab and sends it here, and it lands in Downloads as an MP4.
//
// Single click on the capsule icon opens the panel; double click downloads
// what you're on right away with the quality last picked. Downloads always
// keep their normal speed; live speed while watching is the Ivri Video
// Chrome helper (extension/ivri-video), which also talks to bridge.js.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const browser = require("../../core/browser");
const testmode = require("../../core/testmode");
const V = require("./video");
const { createBridge } = require("./bridge");

const HELPER_DIR = path.join(__dirname, "..", "..", "extension", "ivri-video");

const found = {};
function which(cmd) {
  if (cmd in found) return found[cmd];
  try {
    const lines = execFileSync("where", [cmd], { encoding: "utf8", windowsHide: true }).split("\n").map((l) => l.trim());
    found[cmd] = lines.find((l) => l && !l.includes("WindowsApps")) || null;
  } catch { found[cmd] = null; }
  return found[cmd];
}

// Node for yt-dlp's YouTube challenges, when it's installed (Electron's own
// binary isn't node, so it has to be found on PATH)
function nodeRuntime() {
  const node = which("node");
  return node ? `node:${node}` : null;
}

// yt-dlp as an exe, or the Python module when only that is installed
function ytCommand() {
  const exe = which("yt-dlp");
  if (exe) return { cmd: exe, pre: [] };
  const py = which("python");
  return py ? { cmd: py, pre: ["-m", "yt_dlp"] } : null;
}

// Cancel stops the whole process tree: yt-dlp.exe is a launcher for Python,
// which runs ffmpeg, and killing only the launcher leaves the rest going
function killTree(p, run) {
  if (!p) return;
  if (process.platform === "win32" && p.pid) {
    try {
      const k = run("taskkill", ["/PID", String(p.pid), "/T", "/F"], { windowsHide: true });
      // A spawn error with no listener would be thrown in the main process
      if (k && k.on) k.on("error", () => { try { p.kill(); } catch {} });
      return;
    } catch {}
  }
  try { p.kill(); } catch {}
}

function create(ctx, deps = {}) {
  const activeTab = deps.activeTab || browser.activeTab;
  // A function: the folder is looked up each time (it used to be read once and then called, which broke every download)
  const downloads = deps.downloads || (() => { try { return require("electron").app.getPath("downloads"); } catch { return path.join(os.homedir(), "Downloads"); } });
  const run = deps.spawn || spawn;
  // Downloads are 1080p unless a caller asks for another quality. The panel
  // with the quality picker is gone, so an old stored pick no longer applies
  const prefs = () => ({ speed: 1, ...ctx.store.read("prefs", {}), quality: "1080" });
  let jobs = (ctx.store.read("jobs", { list: [] }).list || []).filter((j) => j.state === "done" && j.out && fs.existsSync(j.out));
  const procs = new Map();
  let nextId = Date.now();

  const saveJobs = () => ctx.store.write("jobs", { list: jobs.filter((j) => j.state === "done").slice(0, 12) });
  const changed = () => ctx.emit("jobs", jobs);
  const progress = (j) => ctx.emit("progress", { id: j.id, fraction: j.fraction, stage: j.stage });

  function addJob(fields) {
    const j = { id: String(nextId++), state: "working", fraction: null, stage: null, at: Date.now(), ...fields };
    jobs.unshift(j);
    changed();
    return j;
  }
  function finish(j, patch) {
    if (j.state !== "working") return;
    Object.assign(j, patch);
    procs.delete(j.id);
    if (j.state === "done") ctx.notify.set(`Saved ${path.basename(j.out)}`);
    saveJobs();
    changed();
  }

  // The video you're on: the active browser tab, otherwise a link on the clipboard
  async function current() {
    const tab = await activeTab().catch(() => null);
    let url = tab && V.isWeb(tab.url) ? tab.url : null, title = tab && tab.title, from = tab ? tab.browser : null;
    if (!url) {
      const clip = String(ctx.clipboard.readText() || "").trim();
      if (V.isWeb(clip)) { url = clip; title = ""; from = "clipboard"; }
    }
    if (!url) return null;
    const site = V.siteOf(url);
    return { url, title: title || site.name, from, site: site.name, icon: site.icon, noVideo: V.knownNoVideo(url) };
  }

  // Speed up or slow down a file with ffmpeg; resolves with the new file
  function changeSpeed(j, file, speed) {
    const ffmpeg = which("ffmpeg");
    if (!ffmpeg) throw new Error("ffmpeg isn't installed");
    const { out, args } = V.speedJob(file, speed);
    let seconds = 0;
    try {
      const probe = which("ffprobe");
      if (probe) seconds = +execFileSync(probe, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { encoding: "utf8", windowsHide: true }).trim() || 0;
    } catch {}
    const length = seconds / speed;
    return new Promise((resolve, reject) => {
      const p = run(ffmpeg, ["-progress", "pipe:1", "-nostats", ...args, out], { windowsHide: true });
      procs.set(j.id, p);
      let err = "";
      p.stdout.on("data", (d) => {
        const m = String(d).match(/out_time_us=(\d+)/g);
        if (m && length > 0) { j.fraction = Math.min(1, +m.pop().split("=")[1] / 1e6 / length); progress(j); }
      });
      p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
      p.on("error", reject);
      p.on("close", (code) => {
        if (j.cancelled) return reject(new Error("Cancelled"));
        if (code === 0 && fs.existsSync(out)) resolve(out);
        else { try { fs.unlinkSync(out); } catch {} reject(new Error((err.trim().split(/\r?\n/).pop() || "ffmpeg stopped").slice(0, 140))); }
      });
    });
  }

  // A link straight to a video file: saved as it is, no yt-dlp
  async function directDownload(j, url, probed) {
    const ac = new AbortController();
    procs.set(j.id, { abort: () => ac.abort() });
    const fetcher = deps.fetch || fetch;
    try {
      const res = probed || await fetcher(url, { signal: ac.signal, redirect: "follow", headers: { "user-agent": V.BROWSER_UA } });
      if (!res.ok) throw new Error(`The site answered ${res.status}`);
      const total = +res.headers.get("content-length") || 0;
      const out = V.uniquePath(downloads(), V.fileNameFor(res.url || url, res.headers.get("content-disposition"), res.headers.get("content-type")));
      const tmp = out + ".part";
      const w = fs.createWriteStream(tmp);
      let got = 0, last = 0;
      try {
        for await (const chunk of res.body) {
          if (j.cancelled) throw new Error("Cancelled");
          got += chunk.length;
          if (!w.write(chunk)) await new Promise((r) => w.once("drain", r));
          if (total && Date.now() - last > 250) { last = Date.now(); j.fraction = Math.min(1, got / total); progress(j); }
        }
        await new Promise((r, x) => w.end((e) => (e ? x(e) : r())));
        fs.renameSync(tmp, out);
      } catch (e) { w.destroy(); try { fs.unlinkSync(tmp); } catch {} throw e; }
      j.title = path.basename(out, path.extname(out));
      finish(j, { state: "done", out });
    } catch (e) {
      finish(j, { state: "failed", error: j.cancelled || e.name === "AbortError" ? "Cancelled" : e.message });
    }
  }

  // Does this link answer with a video file? (for links with no .mp4 in them)
  async function probeFile(url) {
    if (testmode.on) return null;
    try {
      const res = await (deps.fetch || fetch)(url, { redirect: "follow", headers: { "user-agent": V.BROWSER_UA }, signal: AbortSignal.timeout(8000) });
      if (res.ok && V.isMediaType(res.headers.get("content-type"))) return res;
      try { if (res.body) res.body.cancel(); } catch {}
    } catch {}
    return null;
  }

  async function download(opts = {}) {
    const url = String(opts.url || "").trim();
    if (!V.isWeb(url)) throw new Error("That isn't a web address");
    const quality = V.QUALITIES.includes(opts.quality) ? opts.quality : prefs().quality;
    const site = V.siteOf(url);
    const j = addJob({ kind: "download", url, title: opts.title || site.name, site: site.name, icon: site.icon, quality, speed: 1 });
    if (testmode.on) { finish(j, { state: "failed", error: "Downloads are off in test mode" }); return { ok: true, id: j.id }; }
    if (V.isFileLink(url) && quality !== "audio") { j.command = `Direct download: ${url}`; directDownload(j, url); return { ok: true, id: j.id }; }
    const yt = ytCommand();
    if (!yt) { finish(j, { state: "failed", error: "yt-dlp isn't installed. Run: pip install yt-dlp" }); return { ok: true, id: j.id }; }
    if (V.xNotAPost(url)) { finish(j, { state: "failed", error: "That's the X feed, not a post. Open the post (click its time) and download from there" }); return { ok: true, id: j.id }; }
    // Chrome's own cookie file can't be read any more, so yt-dlp only gets a
    // sign-in when the Chrome helper sends one with the download
    const cookies = !!opts.cookies;
    const jarText = V.wantsCookies(url) ? V.cookieText(opts.cookieJar, url) : "";
    let jar = null;
    if (jarText) {
      jar = path.join(os.tmpdir(), `ivri-video-${j.id}-${require("crypto").randomBytes(4).toString("hex")}.txt`);
      try { fs.writeFileSync(jar, jarText, { mode: 0o600 }); } catch { jar = null; }
    }
    j.signedIn = !!jar;
    j.command = V.commandLine(url, { cookies, cookieJar: !!jar, quality });
    changed();
    runYt(j, url, quality, cookies, yt, jar);
    return { ok: true, id: j.id };
  }

  function runYt(j, url, quality, cookies, yt, jar = null) {
    const ff = which("ffmpeg");
    const args = [...yt.pre, ...V.ytArgs(url, { quality, dir: downloads(), ffmpegDir: ff ? path.dirname(ff) : null, cookies, cookieFile: jar, jsRuntime: nodeRuntime() })];
    ctx.log.info("video download", { site: j.site, quality, cookies, signedIn: !!jar });
    const dropJar = () => { if (jar) { try { fs.unlinkSync(jar); } catch {} jar = null; } };
    const p = run(yt.cmd, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } });
    procs.set(j.id, p);
    let file = null, errText = "", buf = "";
    const onLine = (line) => {
      const r = V.readYtLine(line);
      if (!r) return;
      if (r.file) file = r.file;
      // The number only goes up: yt-dlp's estimates wobble, and the audio part
      // starts again from 0 after the video part, which looked like going backwards
      if (r.fraction != null) {
        const f = Math.max(j.fraction || 0, r.fraction);
        const moved = Math.floor(f * 100) !== Math.floor((j.fraction || 0) * 100) || j.fraction == null || j.stage;
        j.fraction = f; j.stage = null;
        if (moved) progress(j);
      }
      if (r.stage) { j.stage = r.stage; progress(j); }
    };
    p.stdout.on("data", (d) => { buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop(); lines.forEach(onLine); });
    p.stderr.on("data", (d) => { errText = (errText + d).slice(-6000); });
    p.on("error", (e) => { dropJar(); finish(j, { state: "failed", error: e.message }); });
    p.on("close", async (code) => {
      dropJar();
      if (buf) onLine(buf);
      if (j.cancelled) return finish(j, { state: "failed", error: "Cancelled" });
      // Chrome's cookies couldn't be read: try once more without them
      if (code !== 0 && cookies && V.cookieTrouble(errText)) {
        j.command = V.commandLine(url, { cookies: false, quality });
        j.stage = "Chrome's sign-in couldn't be read, trying without it"; j.fraction = null; progress(j); changed();
        j.noCookies = true;
        return runYt(j, url, quality, false, yt);
      }
      if (code !== 0 || !file || !fs.existsSync(file)) {
        // yt-dlp doesn't know the page: maybe the link is a video file anyway
        if (/Unsupported URL|No video formats/i.test(errText)) {
          j.stage = "Trying the link as a file"; progress(j);
          const res = await probeFile(url);
          if (res) { j.stage = null; return directDownload(j, url, res); }
        }
        let error = V.ytError(errText);
        const raw = (String(errText).split(/\r?\n/).filter((l) => /ERROR/.test(l)).pop() || "").slice(0, 300);
        ctx.log.warn("video download failed", { site: j.site, code, error: raw || error });
        if (/sign-in/i.test(error) && V.wantsCookies(url) && !j.signedIn) error = "That one needs you signed in. Download it with the Ivri button on the video in Chrome, which brings your sign-in along";
        return finish(j, { state: "failed", error, canUpdate: true });
      }
      j.title = path.basename(file, path.extname(file)).replace(/ \[[^\]]+\]$/, "");
      finish(j, { state: "done", out: file });
    });
  }

  // Recording a tab (videos with no link to download). The Chrome helper
  // records with chrome.tabCapture and sends the WebM a second at a time;
  // it's written to a temporary file, then made into an MP4 in Downloads
  const recs = new Map();
  const tmpDir = deps.tmpDir || os.tmpdir();
  const failWith = (message, status) => Object.assign(new Error(message), { status });

  function recordStart({ title = "", page = "" } = {}) {
    if (testmode.on) throw failWith("Recording is off in test mode", 403);
    if ([...recs.values()].some((r) => !r.ended)) throw failWith("A recording is already running. Stop it first", 409);
    const site = V.siteOf(page) || { name: "Tab" };
    const j = addJob({ kind: "record", title: title || `${site.name} recording`, site: site.name, icon: "record", stage: "Recording 0:00" });
    const rec = { id: j.id, j, title, tmp: path.join(tmpDir, `ivri-recording-${j.id}.webm`), bytes: 0, seq: 0, started: Date.now(), last: Date.now(), shown: 0, chain: Promise.resolve() };
    fs.writeFileSync(rec.tmp, "");
    recs.set(j.id, rec);
    procs.set(j.id, { abort: () => { j.cancelled = true; recordStop(j.id); } });
    // The helper went quiet (Chrome closed, the tab crashed): keep what came
    rec.watch = setInterval(() => { if (Date.now() - rec.last > V.RECORD_STALE_MS) recordStop(j.id); }, 5000);
    if (rec.watch.unref) rec.watch.unref();
    ctx.log.info("tab recording started", { site: site.name });
    return { id: j.id, maxSeconds: V.RECORD_MAX_SECONDS };
  }

  async function recordChunk(id, seq, buf) {
    const rec = recs.get(id);
    if (!rec) throw jobs.some((x) => x.id === id && x.kind === "record") ? failWith("The recording has stopped", 410) : failWith("No such recording", 404);
    if (rec.ended) throw failWith(rec.j.cancelled ? "The recording was cancelled in Ivri" : "The recording has stopped", 410);
    const why = V.chunkCheck(rec, seq, buf.length);
    if (why === "again") return { seconds: Math.round((Date.now() - rec.started) / 1000) };
    if (why === "limit") { recordStop(id); throw failWith(`Recordings stop at ${V.RECORD_MAX_SECONDS / 60} minutes`, 410); }
    if (why) throw failWith(why, 400);
    rec.seq = seq + 1; rec.bytes += buf.length; rec.last = Date.now();
    rec.chain = rec.chain.then(() => fs.promises.appendFile(rec.tmp, buf));
    await rec.chain;
    const seconds = Math.floor((Date.now() - rec.started) / 1000);
    if (seconds !== rec.shown) { rec.shown = seconds; rec.j.stage = `Recording ${V.clock(seconds)}`; progress(rec.j); }
    return { seconds };
  }

  // Keeps the raw WebM when the MP4 can't be made, so nothing recorded is lost
  function keepWebm(rec, why) {
    const out = V.uniquePath(downloads(), V.recordName(rec.title).replace(/\.mp4$/, ".webm"));
    try { fs.renameSync(rec.tmp, out); } catch { fs.copyFileSync(rec.tmp, out); try { fs.unlinkSync(rec.tmp); } catch {} }
    rec.j.title = path.basename(out, ".webm");
    finish(rec.j, { state: "done", out, note: why });
  }

  async function recordStop(id) {
    const rec = recs.get(id);
    if (!rec) throw failWith("No such recording", 404);
    if (rec.ended) return { id };
    rec.ended = true;
    clearInterval(rec.watch);
    await rec.chain.catch(() => {});
    const j = rec.j, seconds = Math.max(1, (rec.last - rec.started) / 1000);
    const drop = () => { try { fs.unlinkSync(rec.tmp); } catch {} recs.delete(id); };
    ctx.log.info("tab recording stopped", { seconds: Math.round(seconds), mb: Math.round(rec.bytes / 1e6), cancelled: !!j.cancelled });
    if (j.cancelled) { drop(); finish(j, { state: "failed", error: "Cancelled" }); return { id }; }
    if (!rec.bytes) { drop(); finish(j, { state: "failed", error: "Nothing was recorded" }); return { id }; }
    const ffmpeg = deps.ffmpeg !== undefined ? deps.ffmpeg : which("ffmpeg");
    if (!ffmpeg) { keepWebm(rec, "Saved as WebM: ffmpeg isn't installed (winget install ffmpeg)"); recs.delete(id); return { id }; }
    const out = V.uniquePath(downloads(), V.recordName(rec.title, new Date(rec.started)));
    j.stage = "Making the MP4"; j.fraction = 0; progress(j); changed();
    const p = run(ffmpeg, ["-progress", "pipe:1", "-nostats", ...V.recordArgs(rec.tmp, out)], { windowsHide: true });
    procs.set(id, p);
    let err = "";
    p.stdout.on("data", (d) => {
      const m = String(d).match(/out_time_us=(\d+)/g);
      if (m) { j.fraction = Math.min(1, +m.pop().split("=")[1] / 1e6 / seconds); progress(j); }
    });
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    const done = (ok) => {
      if (j.state !== "working") return;
      if (j.cancelled) { try { fs.unlinkSync(out); } catch {} drop(); return finish(j, { state: "failed", error: "Cancelled" }); }
      if (ok) { drop(); j.title = path.basename(out, ".mp4"); return finish(j, { state: "done", out, note: `Recorded ${V.clock(seconds)}. Click to open` }); }
      try { fs.unlinkSync(out); } catch {}
      ctx.log.warn("tab recording: MP4 failed", { error: err.trim().split(/\r?\n/).pop() || "ffmpeg stopped" });
      procs.delete(id);
      keepWebm(rec, "Saved as WebM: the MP4 couldn't be made");
      recs.delete(id);
    };
    p.on("error", () => done(false));
    p.on("close", (code) => done(code === 0 && fs.existsSync(out)));
    return { id };
  }

  // The Chrome helper: when it last said hello, and the listener it uses
  const helperInfo = () => ({ ...ctx.store.read("helper", {}), folder: HELPER_DIR });
  function sawHelper(info = {}) {
    const prev = ctx.store.read("helper", {});
    if (prev.at && Date.now() - prev.at < 60000 && !info.version) return;
    ctx.store.write("helper", { at: Date.now(), version: info.version || prev.version || null });
    ctx.emit("helper", helperInfo());
  }
  // What's playing in Chrome, as the helper reports it
  let live = null;
  function onState(st) {
    if (!st || typeof st !== "object") return;
    const next = { title: String(st.title || "").slice(0, 200), speed: +st.speed || 1, playing: !!st.playing, page: String(st.page || "").slice(0, 500), at: Date.now() };
    // A playing video beats a paused one in another frame or tab
    if (live && Date.now() - live.at < 2000 && live.playing && !next.playing && live.page !== next.page) return;
    const changedNow = !live || live.title !== next.title || live.speed !== next.speed || live.playing !== next.playing;
    live = next;
    if (changedNow) ctx.emit("live", live);
  }
  const bridge = (deps.createBridge || createBridge)({
    onHello: sawHelper,
    onState,
    onDownload: ({ url, title, cookies }) => download({ url, title, cookieJar: cookies, from: "chrome helper" }),
    onRecordStart: recordStart,
    onRecordChunk: recordChunk,
    onRecordStop: recordStop,
    // The helper's badge follows its download until it's saved or fails
    onJob: (id) => {
      const j = jobs.find((x) => x.id === id);
      return j && { state: j.state, fraction: j.fraction, stage: j.stage, error: j.error || null, name: j.out ? path.basename(j.out) : null };
    },
    log: ctx.log,
  });

  return {
    start() {
      if (testmode.on) return;
      bridge.start().catch((e) => ctx.log.warn("video helper listener could not start", { error: e.message }));
    },
    stop() {
      bridge.stop();
      // A recording still going (or still becoming an MP4) is kept as the raw WebM
      for (const rec of recs.values()) {
        rec.ended = true;
        clearInterval(rec.watch);
        const p = procs.get(rec.id);
        procs.delete(rec.id);
        if (p && !p.abort) killTree(p, run);
        if (rec.bytes && rec.j.state === "working") { try { keepWebm(rec, "Saved as WebM: Ivri closed during the recording"); } catch {} }
      }
      recs.clear();
      // Quitting Ivri stops downloads and speed copies still running; on Windows
      // child processes outlive the app otherwise
      for (const [id, p] of procs) {
        const j = jobs.find((x) => x.id === id);
        if (j) j.cancelled = true;
        try { if (p.abort) p.abort(); else killTree(p, run); } catch {}
      }
      procs.clear();
    },
    methods: {
      current,
      jobs: () => jobs,
      prefs,
      setPrefs(p = {}) {
        const next = { ...prefs() };
        if (V.validSpeed(p.speed)) next.speed = +p.speed;
        ctx.store.write("prefs", next);
        return next;
      },
      tools: () => ({ ytdlp: testmode.on ? true : !!ytCommand(), ffmpeg: testmode.on ? true : !!which("ffmpeg") }),
      download,
      // Double click on the capsule icon
      async quickDownload() {
        const c = await current();
        if (!c) return { ok: false, message: "Nothing to download. Click a browser tab first" };
        if (c.noVideo) return { ok: false, message: `No video to download on ${c.site}` };
        await download({ url: c.url, title: c.title, from: "double click" });
        return { ok: true, message: `Downloading from ${c.site}` };
      },
      // A faster or slower copy of a file you pick (or one given)
      async speedFile(file, speed) {
        if (!file) {
          const picked = await ctx.dialog.open({ title: "Pick a video or audio file", defaultPath: downloads(), properties: ["openFile"],
            filters: [{ name: "Video and audio", extensions: ["mp4", "mov", "mkv", "webm", "avi", "m4v", "mp3", "m4a", "wav", "flac", "ogg", "opus", "aac"] }] });
          file = picked[0];
          if (!file) return { ok: true, cancelled: true };
        }
        if (!fs.existsSync(file)) throw new Error("That file is gone");
        if (!V.validSpeed(speed) || +speed === 1) throw new Error("Pick a speed other than 1x");
        const j = addJob({ kind: "speed", title: path.basename(file), icon: "gauge", speed: +speed, source: file });
        // changeSpeed throws straight away when ffmpeg is missing; that has to fail the job, not leave it spinning
        Promise.resolve().then(() => changeSpeed(j, file, +speed)).then((out) => finish(j, { state: "done", out }), (e) => finish(j, { state: "failed", error: e.message }));
        return { ok: true, id: j.id };
      },
      helper: helperInfo,
      // The recording the Chrome helper is making, if any
      recording() {
        const rec = [...recs.values()].find((r) => !r.ended);
        return rec ? { id: rec.id, title: rec.j.title, seconds: Math.floor((Date.now() - rec.started) / 1000), maxSeconds: V.RECORD_MAX_SECONDS } : null;
      },
      stopRecording(id) { return recordStop(String(id || "")); },
      live: () => (live && Date.now() - live.at < 4000 ? live : null),
      // The panel's speed buttons, for the video playing in Chrome
      liveSpeed(value) {
        if (!(Number.isFinite(+value) && +value >= 0.1 && +value <= 16)) throw new Error("Pick a speed from 0.1x to 16x");
        bridge.command({ type: "speed", value: Math.round(+value * 100) / 100 });
        return { ok: true, playing: !!(live && Date.now() - live.at < 4000) };
      },
      liveNudge(by) { bridge.command({ type: "nudge", by: Math.max(-1, Math.min(1, +by || 0)) }); return { ok: true }; },
      liveToggle() { bridge.command({ type: "toggle" }); return { ok: true }; },
      liveSkip(by) { bridge.command({ type: "skip", by: Math.max(-600, Math.min(600, +by || 0)) }); return { ok: true }; },
      // Opens Chrome's extensions page and the helper's folder, with the
      // folder's path on the clipboard for "Load unpacked"
      setupHelper() {
        try { require("electron").clipboard.writeText(HELPER_DIR); } catch {}
        ctx.external.reveal(path.join(HELPER_DIR, "manifest.json"));
        const chrome = (deps.findChrome || require("../files/service").findChrome)();
        if (chrome && !testmode.on) {
          try { run(chrome, ["chrome://extensions"], { detached: true, stdio: "ignore" }).unref?.(); } catch {}
        }
        return { ok: true, folder: HELPER_DIR, chrome: !!chrome };
      },
      cancel(id) {
        const j = jobs.find((x) => x.id === id), p = procs.get(id);
        if (j) j.cancelled = true;
        if (p) { if (p.abort) p.abort(); else killTree(p, run); }
        // If the process never reports back, the row still says Cancelled
        const t = setTimeout(() => { if (j && j.state === "working") finish(j, { state: "failed", error: "Cancelled" }); }, 3000);
        if (t.unref) t.unref();
        return true;
      },
      clearFailed() { jobs = jobs.filter((x) => x.state !== "failed"); changed(); return true; },
      remove(id) {
        const j = jobs.find((x) => x.id === id);
        if (j && j.state === "working") { j.cancelled = true; const p = procs.get(id); if (p) { if (p.abort) p.abort(); else killTree(p, run); } procs.delete(id); }
        jobs = jobs.filter((x) => x.id !== id); saveJobs(); changed(); return true;
      },
      open: (file) => ctx.external.openPath(file),
      reveal: (file) => ctx.external.reveal(file),
      // Sites change often; a newer yt-dlp usually fixes a failed download
      async updateDownloader() {
        if (testmode.on) return { ok: true, message: "Skipped in test mode" };
        const py = which("python"), exe = which("yt-dlp");
        const viaPip = !!py && (!exe || /[\\/]Scripts[\\/]/i.test(exe));
        const [cmd, args] = viaPip ? [py, ["-m", "pip", "install", "-U", "yt-dlp"]] : exe ? [exe, ["-U"]] : [null, null];
        if (!cmd) return { ok: false, message: "yt-dlp isn't installed. Run: pip install yt-dlp" };
        return new Promise((resolve) => {
          const p = run(cmd, args, { windowsHide: true });
          let out = "";
          p.stdout && p.stdout.on("data", (d) => { out += d; });
          p.stderr && p.stderr.on("data", (d) => { out += d; });
          p.on("error", (e) => resolve({ ok: false, message: e.message }));
          p.on("close", (code) => resolve(code === 0 ? { ok: true, message: /already|up to date|satisfied/i.test(out) ? "The downloader is up to date" : "Downloader updated. Try again" } : { ok: false, message: "Couldn't update the downloader" }));
        });
      },
    },
  };
}

module.exports = create;
