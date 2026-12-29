// Read aloud: turns text, Markdown, Word, PDF and web page files (and the
// teleprompter's script) into speech with Piper, all on this computer.
//
// readFile(path) saves "<name> (read aloud).mp3" next to the file (no button
// calls it since Files dropped Read aloud). MP3 needs ffmpeg on PATH; without
// it you get a WAV.
// Prompter: readText(text, title) saves an MP3 in Documents\Read aloud, and
// speak(text) returns one short WAV (base64) for listening along in the view.
//
// Piper and its voice are downloaded the first time (piper.js); test mode
// never downloads.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const Piper = require("./piper");
const T = require("./text");

function outputPath(dir, base, ext) {
  let out = path.join(dir, `${base}.${ext}`);
  for (let n = 2; fs.existsSync(out); n++) out = path.join(dir, `${base} (${n}).${ext}`);
  return out;
}

const safeName = (s) => String(s || "").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Read aloud";

function create(ctx, deps = {}) {
  const root = deps.root || path.join(ctx.userData || os.tmpdir(), "piper");
  const testMode = deps.testMode ?? process.env.IVRI_TEST === "1";
  const pdfScript = path.join(__dirname, "..", "..", "convert", "pdf_convert.py");
  let installing = null, progress = null, voice = null, jobs = 0;

  function documents() {
    if (deps.documents) return deps.documents;
    try { return require("electron").app.getPath("documents"); } catch { return path.join(os.homedir(), "Documents"); }
  }

  async function ready() {
    if (Piper.installed(root)) return Piper.paths(root);
    if (testMode) throw new Error("Read aloud isn't set up in test mode");
    if (!installing) {
      ctx.emit("progress", { stage: "download", text: "Getting Piper and a voice ready (about 85 MB, once)" });
      installing = Piper.install(root, {
        fetch: deps.fetch,
        extract: deps.extract,
        log: ctx.log,
        onProgress: (p) => {
          const pct = p.total ? Math.round((p.got / p.total) * 100) : null;
          if (progress && progress.asset === p.asset && progress.pct === pct) return;
          progress = { asset: p.asset, pct };
          ctx.emit("progress", { stage: "download", text: `Downloading ${p.asset}${pct != null ? ` ${pct}%` : ""}` });
        },
      }).finally(() => { installing = null; progress = null; });
    }
    const p = await installing;
    ctx.log.info("piper ready", { root });
    return p;
  }

  async function getVoice() {
    const p = await ready();
    if (!voice) voice = (deps.createVoice || Piper.createVoice)({ exe: p.exe, model: p.model, outDir: path.join(root, "tmp"), log: ctx.log });
    return voice;
  }

  // Reads the pieces into one WAV, then MP3 when asked and ffmpeg is there
  async function render(pieces, out, { format = "mp3", label } = {}) {
    if (!pieces.length) throw new Error("There's no text to read");
    const v = await getVoice();
    const wavs = [];
    let tmp = null;
    jobs++;
    try {
      for (let i = 0; i < pieces.length; i++) {
        const f = await v.speak(pieces[i]);
        if (f) wavs.push(f);
        ctx.emit("progress", { stage: "speak", label, done: i + 1, total: pieces.length, text: `Reading ${label || "aloud"}: ${Math.round(((i + 1) / pieces.length) * 100)}%` });
      }
      const wav = format === "wav" ? out : out.replace(/\.[^.]+$/, ".wav.tmp");
      if (wav !== out) tmp = wav;
      Piper.joinWavs(wavs, wav);
      if (format === "wav") return { out, format: "wav" };
      const ok = await toMp3(wav, out);
      if (ok) { fs.rmSync(wav, { force: true }); return { out, format: "mp3" }; }
      const asWav = out.replace(/\.mp3$/i, ".wav");
      fs.renameSync(wav, asWav);
      tmp = null;
      return { out: asWav, format: "wav", note: "Saved as WAV; install ffmpeg for MP3" };
    } finally {
      jobs--;
      for (const f of wavs) fs.rmSync(f, { force: true });
      if (tmp) fs.rmSync(tmp, { force: true });
    }
  }

  function toMp3(wav, out) {
    const ffmpeg = deps.ffmpeg || "ffmpeg";
    return new Promise((resolve) => {
      execFile(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", wav, "-c:a", "libmp3lame", "-b:a", "64k", "-ac", "1", out], { windowsHide: true, timeout: 30 * 60 * 1000 }, (err) => {
        if (err) { ctx.log.warn("mp3 failed, keeping WAV", { error: err.message }); fs.rmSync(out, { force: true }); resolve(false); } else resolve(true);
      });
    });
  }

  const fail = (err) => ({ ok: false, error: String(err && err.message || err) });

  return {
    stop() { voice?.stop(); },
    methods: {
      status: () => ({ installed: Piper.installed(root), installing: !!installing, voice: Piper.VOICE, busy: jobs > 0 }),
      // Downloads Piper now (normally it happens on first use)
      async setup() { try { await ready(); return { ok: true }; } catch (err) { return fail(err); } },
      // A file to "<name> (read aloud).mp3" next to it
      async readFile(file, format = "mp3") {
        try {
          if (!file || !fs.existsSync(file)) throw new Error("File not found");
          const text = await T.textOf(file, { script: pdfScript, python: deps.python || "python" });
          const pieces = T.chunks(text);
          const base = path.basename(file, path.extname(file));
          const out = outputPath(path.dirname(file), `${base} (read aloud)`, format === "wav" ? "wav" : "mp3");
          const r = await render(pieces, out, { format, label: base });
          ctx.log.info("read aloud", { pieces: pieces.length, format: r.format });
          return { ok: true, ...r };
        } catch (err) { return fail(err); }
      },
      // The teleprompter's script to Documents\Read aloud\<title>.mp3
      async readText(text, title, format = "mp3") {
        try {
          const pieces = T.chunks(text);
          const dir = path.join(documents(), "Read aloud");
          fs.mkdirSync(dir, { recursive: true });
          const out = outputPath(dir, safeName(title), format === "wav" ? "wav" : "mp3");
          return { ok: true, ...(await render(pieces, out, { format, label: safeName(title) })) };
        } catch (err) { return fail(err); }
      },
      // One short piece as a WAV, base64, for playing in the overlay
      async speak(text) {
        const v = await getVoice();
        const f = await v.speak(String(text || "").slice(0, 2000));
        if (!f) return null;
        try { return fs.readFileSync(f).toString("base64"); } finally { fs.rmSync(f, { force: true }); }
      },
      // Pieces the way speak and readText cut them (the prompter follows along)
      pieces: (text) => T.chunks(text, 400),
      async reveal(file) { if (ctx.external) await ctx.external.reveal(file); return true; },
      quiet() { voice?.stop(); voice = null; return true; },
    },
  };
}

module.exports = create;
