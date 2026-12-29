// File conversion for the Files panel.
//
// Every format is a node, every converter we can run is an edge. To turn a
// file into any other format we find the cheapest chain of edges (at most
// three steps), run each step into a temp folder, and save the last result
// next to the original. Engines, all local:
//   lo      LibreOffice headless (documents), used whenever it's installed
//   word    Microsoft Word through COM (fallback for documents; images into a .docx; XPS)
//   py      pdf2docx and PyMuPDF (PDF out to Word, text, html, page images; images and XPS into PDF)
//   ffmpeg  images, audio, video
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn, execFileSync } = require("child_process");

// ---------- Catalog ----------
const FORMATS = [
  ["Documents", "pdf", "PDF document"],
  ["Documents", "docx", "Word document"],
  ["Documents", "doc", "Word 97-2003 document"],
  ["Documents", "rtf", "Rich text"],
  ["Documents", "odt", "OpenDocument text"],
  ["Documents", "txt", "Plain text"],
  ["Documents", "html", "Web page"],
  ["Documents", "xps", "XPS document"],
  ["Images", "png", "PNG image"],
  ["Images", "jpg", "JPEG image"],
  ["Images", "webp", "WebP image"],
  ["Images", "avif", "AVIF image"],
  ["Images", "gif", "GIF image"],
  ["Images", "bmp", "Bitmap image"],
  ["Images", "tiff", "TIFF image"],
  ["Images", "ico", "Icon"],
  ["Audio", "mp3", "MP3 audio"],
  ["Audio", "m4a", "AAC audio"],
  ["Audio", "wav", "WAV audio"],
  ["Audio", "flac", "FLAC lossless audio"],
  ["Audio", "ogg", "Ogg Vorbis audio"],
  ["Audio", "opus", "Opus audio"],
  ["Audio", "wma", "Windows Media audio"],
  ["Video", "mp4", "MP4 video"],
  ["Video", "mov", "QuickTime video"],
  ["Video", "mkv", "Matroska video"],
  ["Video", "webm", "WebM video"],
  ["Video", "avi", "AVI video"],
].map(([group, ext, label]) => ({ group, ext, label }));
const GROUP = Object.fromEntries(FORMATS.map((f) => [f.ext, f.group]));

// Other spellings and input-only formats, mapped to a catalog node
const ALIAS = { jpeg: "jpg", jfif: "jpg", tif: "tiff", htm: "html", docm: "docx", dotx: "docx", m4v: "mp4", wmv: "avi", flv: "mp4", aac: "m4a", oga: "ogg", epub: "xps" };
const norm = (ext) => ALIAS[ext] || ext;

const DOCS_WORD = ["docx", "doc", "rtf", "odt", "txt", "html"];
const WORD_OUT = { pdf: 17, docx: 16, doc: 0, rtf: 6, odt: 23, txt: 2, html: 10, xps: 18 };
const IMAGES = ["png", "jpg", "webp", "avif", "gif", "bmp", "tiff", "ico"];
const AUDIO = ["mp3", "m4a", "wav", "flac", "ogg", "opus", "wma"];
const VIDEO = ["mp4", "mov", "mkv", "webm", "avi"];

// LibreOffice output filters. Word on this machine can open documents but its
// headless save/export often never returns, so LibreOffice takes every document
// step it can and Word is only the fallback.
const LO_OUT = { pdf: "pdf:writer_pdf_Export", docx: "docx:MS Word 2007 XML", doc: "doc:MS Word 97", rtf: "rtf:Rich Text Format", odt: "odt:writer8", txt: "txt:Text (encoded):UTF8", html: "html:HTML (StarWriter)" };
const SOFFICE_DIRS = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean).map((d) => path.join(d, "LibreOffice", "program", "soffice.com"));
function findSoffice() {
  if (process.env.IVRI_SOFFICE) return process.env.IVRI_SOFFICE === "none" ? null : process.env.IVRI_SOFFICE;
  return SOFFICE_DIRS.find((p) => fs.existsSync(p)) || null;
}
const SOFFICE = findSoffice();

// ---------- Edges ----------
// cost: Word is slow to start here, so it only wins when nothing else can do the step
const EDGES = [];
const edge = (from, to, engine, cost) => from.forEach((f) => to.forEach((t) => { if (f !== t) EDGES.push({ from: f, to: t, engine, cost }); }));
if (SOFFICE) edge(DOCS_WORD, Object.keys(LO_OUT), "lo", 2);
edge(DOCS_WORD, Object.keys(WORD_OUT), "word", 5);
edge(["png", "jpg", "gif", "bmp", "tiff"], ["docx"], "word-image", 5);
edge(["pdf"], ["docx", "txt", "html", "png", "jpg"], "py", 1);
edge(["png", "jpg", "gif", "bmp", "tiff"], ["pdf"], "py-image", 1);
edge(["xps"], ["pdf"], "py-topdf", 1);
edge(IMAGES, IMAGES, "ff-image", 1);
edge(VIDEO, IMAGES.filter((e) => e !== "gif"), "ff-frame", 1);
edge(VIDEO, ["gif"], "ff-gif", 1);
edge(["gif"], VIDEO, "ff-video", 1);
edge(VIDEO, VIDEO, "ff-video", 2);
edge(VIDEO, AUDIO, "ff-audio", 1);
edge(AUDIO, AUDIO, "ff-audio", 1);
edge(AUDIO, ["png"], "ff-wave", 1);
edge(AUDIO, VIDEO, "ff-wave-video", 2);
edge(IMAGES.filter((e) => e !== "gif"), VIDEO, "ff-still-video", 2);

// Chains that technically work but make no sense to offer:
//   documents never become audio, video, GIFs or icons
//   audio never becomes a document, GIF or icon
//   images never become audio (it would be silence) or text (there's no OCR)
//   video never becomes a document
const BLOCKED = [["Audio", "Documents"], ["Documents", "Video"], ["Documents", "Audio"], ["Images", "Audio"], ["Video", "Documents"]];
const BLOCKED_EXT = { Documents: ["gif", "ico"], Audio: ["gif", "ico"], Images: ["txt", "html"] };
const blocked = (a, b) =>
  BLOCKED.some(([x, y]) => GROUP[a] === x && GROUP[b] === y) || (BLOCKED_EXT[GROUP[a]] || []).includes(b);

// Cheapest chain from one format to another (Dijkstra, max 3 steps)
function route(from, to) {
  if (from === to) return null;
  const best = new Map([[from, { cost: 0, steps: [] }]]);
  const queue = [from];
  while (queue.length) {
    queue.sort((a, b) => best.get(a).cost - best.get(b).cost);
    const node = queue.shift();
    const cur = best.get(node);
    if (node === to) return cur.steps;
    if (cur.steps.length >= 3) continue;
    for (const e of EDGES) {
      if (e.from !== node) continue;
      const cost = cur.cost + e.cost;
      if (!best.has(e.to) || best.get(e.to).cost > cost) {
        best.set(e.to, { cost, steps: [...cur.steps, e] });
        if (!queue.includes(e.to)) queue.push(e.to);
      }
    }
  }
  return null;
}

const extOf = (file) => path.extname(file).slice(1).toLowerCase();
const an = (ext) => ("AEFHILMNORSX".includes(ext[0].toUpperCase()) ? "an " : "a ") + ext.toUpperCase();

// Every format, marked as the file's own format, reachable (with the formats
// it passes through), or not possible.
function targetsFor(file) {
  const raw = extOf(file), src = norm(raw);
  const known = !!GROUP[src];
  return FORMATS.map((f) => {
    if (f.ext === src) return { ...f, status: "same" };
    const steps = known && !blocked(src, f.ext) ? route(src, f.ext) : null;
    if (!steps) return { ...f, status: "no" };
    return { ...f, status: "ok", via: steps.slice(0, -1).map((s) => s.to) };
  });
}

// ---------- Running ----------
function outputPath(file, ext, label = "") {
  const dir = path.dirname(file), base = path.basename(file, path.extname(file)) + label;
  let out = path.join(dir, `${base}.${ext}`);
  for (let n = 2; fs.existsSync(out); n++) out = path.join(dir, `${base} (${n}).${ext}`);
  return out;
}

const found = {};
function which(cmd) {
  if (found[cmd]) return found[cmd];
  try {
    const lines = execFileSync("where", [cmd], { encoding: "utf8" }).split("\n").map((l) => l.trim());
    found[cmd] = lines.find((l) => l && !l.includes("WindowsApps")) || cmd;
  } catch {
    found[cmd] = cmd;
  }
  return found[cmd];
}

// ---------- Progress ----------
// A job reports how far along it is as { fraction, estimated } through
// onProgress. A chain or a plan splits the ring evenly between its steps.
// Inside a step the fraction is real where the tool says how far it got
// (ffmpeg's -progress against the input's length, PDF pages) and estimated
// from the time a step like it usually takes otherwise (Word, LibreOffice,
// web pages): it eases toward 90% and never claims to be finished.
function progressTracker(onProgress, total = 1, { now = Date.now, tick = 250 } = {}) {
  let done = 0, last = -1, lastAt = 0, estimated = false;
  const send = (f, force) => {
    if (!onProgress) return;
    f = Math.max(0, Math.min(1, f));
    const t = now();
    if (f === last || (!force && (f < last + 0.005 || t - lastAt < 120))) return;
    last = f; lastAt = t;
    try { onProgress({ fraction: Math.round(f * 1000) / 1000, estimated }); } catch {}
  };
  return {
    // One step: frac(f) for real progress, estimate(seconds) for a guess.
    // Real progress replaces a running guess. end() moves on to the next step.
    step() {
      const base = done;
      let timer = null, ended = false;
      const at = (f) => send((base + Math.max(0, Math.min(1, f))) / total);
      const stopGuess = () => { clearInterval(timer); timer = null; };
      return {
        frac(f) { if (!ended) { stopGuess(); at(f); } },
        estimate(seconds) {
          if (!onProgress || ended) return;
          estimated = true;
          const start = now(), tau = Math.max(0.5, seconds) / 2;
          stopGuess();
          timer = setInterval(() => at(0.9 * (1 - Math.exp(-(now() - start) / 1000 / tau))), tick);
          if (timer.unref) timer.unref();
        },
        end() { if (ended) return; ended = true; stopGuess(); done = Math.min(total, base + 1); send(done / total, done === total); },
      };
    },
    get estimated() { return estimated; },
  };
}

// "out_time_us=12345678" lines from ffmpeg -progress, as seconds
function ffProgressSeconds(line) {
  const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
  return m ? Number(m[1]) / 1e6 : null;
}

// "PROGRESS 3/12" lines that pdf_convert.py prints, as a fraction
function pyProgress(line) {
  const m = /^PROGRESS (\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)/.exec(line);
  return m && Number(m[2]) > 0 ? Math.min(1, Number(m[1]) / Number(m[2])) : null;
}

// How long the file plays, in seconds, or null (ffprobe missing, a still image)
function mediaSeconds(file) {
  return new Promise((resolve) => {
    let out = "";
    let p;
    try { p = spawn(which("ffprobe"), ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { windowsHide: true }); }
    catch { return resolve(null); }
    const timer = setTimeout(() => { try { p.kill(); } catch {} resolve(null); }, 10000);
    p.stdout.on("data", (d) => { out += d; });
    p.on("error", () => { clearTimeout(timer); resolve(null); });
    p.on("close", () => { clearTimeout(timer); const s = parseFloat(out); resolve(Number.isFinite(s) && s > 0 ? s : null); });
  });
}

function run(cmd, args, { timeout = 5 * 60 * 1000, timeoutMsg, onLine } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let err = "", stdout = "", partial = "";
    p.stdout.on("data", (d) => {
      stdout += d; if (stdout.length > 20000) stdout = stdout.slice(-20000);
      if (!onLine) return;
      partial += d;
      const lines = partial.split(/\r?\n/);
      partial = lines.pop();
      for (const l of lines) { try { onLine(l.trim()); } catch {} }
    });
    // A stuck converter is killed (with its children) once the timeout passes
    const timer = setTimeout(() => {
      err = timeoutMsg || `Timed out after ${Math.round(timeout / 60000)} minutes`;
      try { execFileSync("taskkill", ["/pid", String(p.pid), "/t", "/f"]); } catch {}
    }, timeout);
    p.stderr.on("data", (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    p.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    p.on("close", (code) => {
      clearTimeout(timer);
      const msg = err.trim().split("\n").map((l) => l.trim()).filter(Boolean).slice(-2).join(" ");
      resolve(code === 0 ? { ok: true, code, stdout } : { ok: false, code, stdout, error: msg || `Exit code ${code}` });
    });
  });
}

const ps = (script, args, opts) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, script), ...args], opts);

// Word either finishes in well under a minute or hangs for good, so give up early
const WORD_OPTS = { timeout: 90 * 1000, timeoutMsg: "Word didn't finish in 90 seconds. Installing LibreOffice makes document conversion fast and reliable" };

// LibreOffice writes <input name>.<ext> into a folder, so convert into a private
// folder and move the result. Its own profile keeps it from colliding with a
// LibreOffice window the user has open.
const LO_PROFILE = "file:///" + path.join(os.tmpdir(), "ivri-lo-profile").split(path.sep).join("/");
// The warm copy (convert/lo-warm.js) has its own profile, so the plain
// command can still run next to it
const office = require("./lo-warm").createWarmOffice({
  soffice: SOFFICE,
  profile: "file:///" + path.join(os.tmpdir(), "ivri-lo-warm-profile").split(path.sep).join("/"),
});
async function loStep(e, input, out) {
  const [, filter, options = ""] = LO_OUT[e.to].split(":");
  const warm = await office.convert(path.resolve(input), path.resolve(out), filter, options);
  if (warm && warm.ok && fs.existsSync(out)) return warm;
  // Not available, or it failed on this file: the plain command decides
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-lo-"));
  try {
    const r = await run(SOFFICE, [`-env:UserInstallation=${LO_PROFILE}`, "--headless", "--norestore", "--nologo", "--nodefault", "--convert-to", LO_OUT[e.to], "--outdir", dir, input], { timeout: 2 * 60 * 1000 });
    if (!r.ok) return r;
    const made = fs.readdirSync(dir).find((f) => extOf(f) === e.to);
    if (!made) return { ok: false, error: "LibreOffice didn't write a file" };
    fs.copyFileSync(path.join(dir, made), out);
    return { ok: true };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const IMG_OUT = {
  png: {}, gif: {}, bmp: {}, tiff: {},
  jpg: { args: ["-q:v", "2"] },
  webp: { args: ["-c:v", "libwebp", "-quality", "90"] },
  avif: { args: ["-c:v", "libaom-av1", "-still-picture", "1", "-crf", "30"] },
  ico: { vf: "scale=256:256:force_original_aspect_ratio=decrease" },
};
const AUDIO_OUT = {
  mp3: ["-c:a", "libmp3lame", "-b:a", "192k"],
  m4a: ["-c:a", "aac", "-b:a", "192k"],
  wav: ["-c:a", "pcm_s16le"],
  flac: ["-c:a", "flac"],
  ogg: ["-c:a", "libvorbis", "-q:a", "5"],
  opus: ["-c:a", "libopus", "-b:a", "128k"],
  wma: ["-c:a", "wmav2", "-b:a", "192k"],
};
const VIDEO_OUT = {
  mp4: ["-c:v", "libx264", "-crf", "23", "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"],
  mov: ["-c:v", "libx264", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k"],
  mkv: ["-c:v", "libx264", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k"],
  webm: ["-c:v", "libvpx-vp9", "-crf", "33", "-b:v", "0", "-deadline", "good", "-cpu-used", "4", "-row-mt", "1", "-c:a", "libopus", "-b:a", "128k"],
  avi: ["-c:v", "mpeg4", "-q:v", "4", "-c:a", "libmp3lame", "-b:a", "192k"],
};
const EVEN = "scale=trunc(iw/2)*2:trunc(ih/2)*2";

function ffArgs(e, input, out) {
  const head = ["-hide_banner", "-loglevel", "error", "-y"];
  const img = IMG_OUT[e.to] || {};
  const vf = (...f) => { const all = f.filter(Boolean); return all.length ? ["-vf", all.join(",")] : []; };
  const still = ["-frames:v", "1", "-update", "1"];
  switch (e.engine) {
    case "ff-image": return [...head, "-i", input, ...still, ...vf(img.vf), ...(img.args || []), out];
    case "ff-frame": return [...head, "-i", input, ...still, ...vf("thumbnail", img.vf), ...(img.args || []), out];
    case "ff-gif": return [...head, "-i", input, "-vf", "fps=12,scale=480:-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse", "-an", out];
    case "ff-video": return [...head, "-i", input, ...vf(EVEN), ...VIDEO_OUT[e.to], out];
    case "ff-audio": return [...head, "-i", input, "-vn", ...AUDIO_OUT[e.to], out];
    case "ff-wave": return [...head, "-i", input, "-filter_complex", "showwavespic=s=1600x400:colors=0x796cbf", "-frames:v", "1", "-update", "1", out];
    case "ff-wave-video": return [...head, "-i", input, "-filter_complex", "[0:a]showwaves=s=1280x720:mode=cline:colors=0x796cbf,format=yuv420p[v]", "-map", "[v]", "-map", "0:a", ...VIDEO_OUT[e.to], "-shortest", out];
    case "ff-still-video": return [...head, "-loop", "1", "-t", "5", "-framerate", "30", "-i", input, ...vf(EVEN), ...VIDEO_OUT[e.to], "-an", out];
  }
  return null;
}

// A step's progress when nobody is listening
const NO_PROGRESS = { frac() {}, estimate() {}, end() {} };

// Usual seconds for steps whose tools don't say how far they got
const GUESS = { lo: 4, word: 20, "word-image": 20, "py-image": 2, "py-topdf": 3 };
// Engines that write one frame, which ffmpeg finishes in about a second
const ONE_FRAME = new Set(["ff-image", "ff-frame", "ff-wave"]);

// ffmpeg with -progress on stdout, measured against how long the output plays
async function ffRun(args, p, seconds) {
  if (!seconds) p.estimate(8);
  const onLine = seconds ? (l) => { const s = ffProgressSeconds(l); if (s != null) p.frac(s / seconds); } : undefined;
  return run(which("ffmpeg"), ["-progress", "pipe:1", "-nostats", ...args], { onLine });
}

async function step(e, input, out, final, p = NO_PROGRESS) {
  if (GUESS[e.engine]) p.estimate(GUESS[e.engine]);
  if (e.engine === "lo") return loStep(e, input, out);
  if (e.engine === "word") return ps("word-convert.ps1", ["-In", input, "-Out", out, "-Format", String(WORD_OUT[e.to])], WORD_OPTS);
  if (e.engine === "word-image") return ps("word-convert.ps1", ["-In", input, "-Out", out, "-Format", "16", "-Image"], WORD_OPTS);
  // pdf_convert.py prints "PROGRESS page/pages"; until the first one arrives
  // (pdf2docx takes a moment to open the file) the ring guesses
  const onLine = (l) => { const f = pyProgress(l); if (f != null) p.frac(f); };
  if (e.engine === "py") { p.estimate(e.to === "docx" ? 10 : 3); return run(which("python"), [path.join(__dirname, "pdf_convert.py"), e.to, input, out, final ? "all" : "first"], { onLine }); }
  if (e.engine === "py-image" || e.engine === "py-topdf") return run(which("python"), [path.join(__dirname, "pdf_convert.py"), "topdf", input, out]);
  const args = ffArgs(e, input, out);
  if (!args) return { ok: false, error: `No converter for ${e.engine}` };
  if (ONE_FRAME.has(e.engine)) { p.estimate(1.5); return run(which("ffmpeg"), args); }
  const seconds = e.engine === "ff-still-video" ? 5 : p === NO_PROGRESS ? null : await mediaSeconds(input);
  return ffRun(args, p, seconds);
}

// opts.onProgress({ fraction, estimated }) hears how far along it is
async function convert(file, toExt, { onProgress } = {}) {
  const src = norm(extOf(file));
  if (!fs.existsSync(file)) return { ok: false, error: "File not found" };
  if (src === toExt) return resave(file, src, outputPath(file, extOf(file), " (copy)"));
  const steps = GROUP[src] && !blocked(src, toExt) ? route(src, toExt) : null;
  if (!steps) return { ok: false, error: `Can't make ${an(toExt)} from ${an(extOf(file))}` };

  return runChain(file, steps, outputPath(file, toExt), onProgress ? progressTracker(onProgress, steps.length) : null);
}

// Same format in, same format out: a PDF is rebuilt page by page (PyMuPDF),
// which also drops broken leftovers; anything else is copied as it is. With
// Strip metadata or Shrink size picked too, those do the real work.
async function resave(file, src, out) {
  if (src === "pdf") {
    const r = await run(which("python"), [path.join(__dirname, "pdf_convert.py"), "topdf", file, out]);
    if (r.ok && fs.existsSync(out)) return { ok: true, out, via: [] };
  }
  fs.copyFileSync(file, out);
  return { ok: true, out, via: [] };
}

// Run a chain of conversion steps, the last one writing `out`
async function runChain(file, steps, out, tracker = null) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-convert-"));
  let input = file;
  try {
    for (let i = 0; i < steps.length; i++) {
      const last = i === steps.length - 1;
      const target = last ? out : path.join(tmp, `step${i + 1}.${steps[i].to}`);
      const p = tracker ? tracker.step() : NO_PROGRESS;
      const r = await step(steps[i], input, target, last, p);
      p.end();
      if (!r.ok) return { ok: false, error: r.error };
      if (!fs.existsSync(target)) return { ok: false, error: "No output was written" };
      input = target;
    }
    return { ok: true, out, via: steps.slice(0, -1).map((s) => s.to) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}


// ---------- Quality, size and metadata ----------
// Steps that change a file without changing its format. They can be combined
// with one conversion and always run in this order: convert, then quality or
// size, then metadata last (so nothing a later step writes is left behind).
const ACTION_ORDER = ["enhance", "shrink", "strip"];
const ACTION_LABEL = { enhance: "Increase quality and DPI", shrink: "Shrink file size", strip: "Strip metadata" };
const ACTION_SUFFIX = { enhance: "sharper", shrink: "smaller", strip: "no metadata" };
const TIDY_IMAGES = ["png", "jpg", "webp", "bmp", "tiff"];
const SHRINK_VIDEO = ["mp4", "mov", "mkv"];
const SHRINK_AUDIO = { mp3: ["-c:a", "libmp3lame", "-b:a", "96k"], m4a: ["-c:a", "aac", "-b:a", "96k"], ogg: ["-c:a", "libvorbis", "-q:a", "2"], opus: ["-c:a", "libopus", "-b:a", "48k"] };
const SUPPORTS = {
  // Audio and video can't get detail back, and Word files have nothing to sharpen
  enhance: [...TIDY_IMAGES, "pdf"],
  shrink: [...TIDY_IMAGES, "pdf", "docx", ...SHRINK_VIDEO, ...Object.keys(SHRINK_AUDIO)],
  strip: [...TIDY_IMAGES, "gif", "pdf", "docx", "mp3", "m4a", "flac", "ogg", "opus", "mp4", "mov", "mkv", "webm"],
};
// Pairs that work against each other
const CONFLICTS = [["enhance", "shrink", "Increasing quality and shrinking the file work against each other"]];
const WORKS_ON = {
  enhance: "pictures and PDFs",
  shrink: "pictures, PDFs, Word files, MP4, MOV, MKV and compressed audio",
  strip: "pictures, PDFs, Word files, audio and video",
};

// Is this combination possible for a file of this type?
function checkPlan(srcExt, { to = null, actions = [] } = {}) {
  const src = norm(srcExt);
  if (to != null && typeof to !== "string") return { ok: false, error: "One conversion at a time" };
  if (to && to === src) return { ok: false, error: `It's already ${an(to)}` };
  if (to && (!GROUP[src] || blocked(src, to) || !route(src, to))) return { ok: false, error: `Can't make ${an(to)} from ${an(srcExt)}` };
  for (const [a, b, why] of CONFLICTS) if (actions.includes(a) && actions.includes(b)) return { ok: false, error: why };
  const final = to || src;
  for (const a of actions) {
    if (!SUPPORTS[a]) return { ok: false, error: `Unknown step ${a}` };
    if (!SUPPORTS[a].includes(final)) return { ok: false, error: `${ACTION_LABEL[a]} works on ${WORKS_ON[a]}, not ${an(final)}` };
  }
  return { ok: true, final };
}

// What the panel needs to check combinations as you pick them
function capabilities() {
  return { order: ACTION_ORDER, labels: ACTION_LABEL, supports: SUPPORTS, conflicts: CONFLICTS, worksOn: WORKS_ON };
}

const tidyKind = (ext) => (ext === "pdf" ? "pdf" : ext === "docx" ? "docx" : TIDY_IMAGES.includes(ext) || ext === "gif" ? "image" : null);

async function tidyStep(action, ext, input, out, p = NO_PROGRESS) {
  const kind = tidyKind(ext);
  if (kind) {
    p.estimate(kind === "pdf" ? 8 : kind === "docx" ? 3 : 2);
    const r = await run(which("python"), [path.join(__dirname, "tidy.py"), action, kind, input, out]);
    if (r.code === 3) return { skip: true, note: (r.stdout || "").trim() || "Nothing to change" };
    return r;
  }
  const head = ["-hide_banner", "-loglevel", "error", "-y", "-i", input];
  const seconds = p === NO_PROGRESS ? null : await mediaSeconds(input);
  if (action === "strip") return ffRun([...head, "-map", "0", "-map_metadata", "-1", "-map_chapters", "-1", "-c", "copy", "-fflags", "+bitexact", out], p, seconds);
  if (action === "shrink" && SHRINK_VIDEO.includes(ext)) {
    return ffRun([...head, "-map", "0:v:0", "-map", "0:a?", "-vf", "scale='min(1280,iw)':-2",
      "-c:v", "libx264", "-crf", "28", "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
      ...(ext === "mp4" ? ["-movflags", "+faststart"] : []), out], p, seconds);
  }
  if (action === "shrink" && SHRINK_AUDIO[ext]) return ffRun([...head, "-vn", ...SHRINK_AUDIO[ext], out], p, seconds);
  return { ok: false, error: `${ACTION_LABEL[action]} isn't available for ${an(ext)}` };
}

// One conversion (optional) plus any of the steps above, saved as one new
// file next to the original, e.g. "report (sharper, no metadata).pdf"
async function processFile(file, plan = {}, { onProgress } = {}) {
  if (!fs.existsSync(file)) return { ok: false, error: "File not found" };
  const raw = extOf(file), src = norm(raw);
  const actions = ACTION_ORDER.filter((a) => (plan.actions || []).includes(a));
  // Picking the file's own format with other steps just means "keep the format"
  const to = plan.to && norm(plan.to) !== src ? plan.to : null;
  if (!to && !actions.length) return plan.to ? convert(file, norm(plan.to), { onProgress }) : { ok: false, error: "Pick something to do" };
  const check = checkPlan(raw, { to, actions });
  if (!check.ok) return check;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-tidy-"));
  let input = file, via = [];
  const ext = to || raw, done = [], notes = [];
  const chain = to ? route(src, to) : [];
  // The ring splits evenly between the conversion's steps and each action
  const tracker = onProgress ? progressTracker(onProgress, chain.length + actions.length) : null;
  try {
    if (to) {
      const target = path.join(tmp, `converted.${to}`);
      const r = await runChain(file, chain, target, tracker);
      if (!r.ok) return r;
      input = target; via = r.via;
    }
    for (const a of actions) {
      const target = path.join(tmp, `${a}.${ext}`);
      const p = tracker ? tracker.step() : NO_PROGRESS;
      const r = await tidyStep(a, norm(ext), input, target, p);
      p.end();
      if (r.skip) { notes.push(r.note); continue; }
      if (!r.ok) return { ok: false, error: `${ACTION_LABEL[a]}: ${r.error}` };
      if (!fs.existsSync(target)) return { ok: false, error: `${ACTION_LABEL[a]}: no output was written` };
      if (a === "shrink" && fs.statSync(target).size >= fs.statSync(input).size) { notes.push("It was already about as small as it gets"); continue; }
      input = target; done.push(a);
    }
    // Every step found nothing to improve (already sharp, already small): not a
    // failure, and no copy of the file is made
    if (!to && !done.length) return { ok: true, unchanged: true, notes: notes.length ? notes : ["Nothing to change"] };
    // plan.quiet: steps left out of the new name (Strip metadata when it's
    // the panel's always-on default, so every file doesn't say "no metadata")
    const named = done.filter((a) => !(plan.quiet || []).includes(a));
    const label = named.length ? ` (${named.map((a) => ACTION_SUFFIX[a]).join(", ")})` : "";
    const out = outputPath(file, ext, label);
    fs.copyFileSync(input, out);
    return { ok: true, out, via, done, notes };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Get the slow engines ready before a conversion is picked (Files opened)
const warm = () => office.warm();
const stopWarm = () => office.stop();

module.exports = { targetsFor, convert, route, checkPlan, capabilities, processFile, warm, stopWarm, FORMATS, SOFFICE, progressTracker, ffProgressSeconds, pyProgress };
