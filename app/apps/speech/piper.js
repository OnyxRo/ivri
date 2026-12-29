// Piper (rhasspy/piper): local text to speech. Nothing leaves the computer.
//
// The first time something asks to read aloud, Ivri downloads the Piper
// Windows build (about 22 MB) and one English voice (en_US lessac, medium
// quality, about 63 MB) into userData\piper, checks both against the SHA-256
// below, and unpacks Piper with Windows' own tar. After that it's offline.
//
// One Piper process is kept for a while after use. It reads one line of
// text at a time on stdin and writes one WAV per line into a folder, printing
// each file's path, which is how long documents are read without holding
// hours of audio in memory.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");

const VOICE = "en_US-lessac-medium";
const ASSETS = [
  {
    name: "piper_windows_amd64.zip",
    url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip",
    sha256: "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea",
    label: "Piper",
  },
  {
    name: `${VOICE}.onnx`,
    url: `https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/${VOICE}.onnx`,
    sha256: "5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f",
    label: "the voice",
    dir: "voices",
  },
  {
    name: `${VOICE}.onnx.json`,
    url: `https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/${VOICE}.onnx.json`,
    sha256: "efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0",
    label: "the voice settings",
    dir: "voices",
  },
];

function paths(root) {
  return {
    root,
    exe: path.join(root, "piper", "piper.exe"),
    model: path.join(root, "voices", `${VOICE}.onnx`),
    config: path.join(root, "voices", `${VOICE}.onnx.json`),
  };
}

const installed = (root) => { const p = paths(root); return [p.exe, p.model, p.config].every((f) => fs.existsSync(f)); };

// Streams a download to `dest`, checking its SHA-256 on the way. A file that
// doesn't match is deleted and the download fails.
async function download(asset, dest, { fetch = globalThis.fetch, onProgress, signal } = {}) {
  const res = await fetch(asset.url, { redirect: "follow", signal });
  if (!res.ok || !res.body) throw new Error(`Couldn't download ${asset.label} (${res.status})`);
  const total = Number(res.headers.get("content-length")) || 0;
  const part = dest + ".part";
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(part);
  let got = 0;
  try {
    for await (const chunk of res.body) {
      const buf = Buffer.from(chunk);
      hash.update(buf);
      got += buf.length;
      if (!out.write(buf)) await new Promise((r) => out.once("drain", r));
      onProgress?.({ asset: asset.label, got, total });
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  } catch (err) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw err;
  }
  const sum = hash.digest("hex");
  if (sum !== asset.sha256) {
    fs.rmSync(part, { force: true });
    throw new Error(`${asset.label} didn't match its checksum, so it wasn't installed`);
  }
  fs.renameSync(part, dest);
}

// Windows' own tar (bsdtar) unpacks zips
function unzip(zip, dir) {
  const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  return new Promise((resolve, reject) => {
    execFile(tar, ["-xf", zip, "-C", dir], { windowsHide: true, timeout: 120000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`Couldn't unpack Piper: ${String(stderr || err.message).trim()}`)); else resolve();
    });
  });
}

// Downloads and unpacks whatever is missing. Safe to call every time.
async function install(root, { fetch, extract = unzip, onProgress, log } = {}) {
  if (installed(root)) return paths(root);
  fs.mkdirSync(path.join(root, "voices"), { recursive: true });
  const p = paths(root);
  for (const a of ASSETS) {
    const dest = path.join(root, a.dir || "", a.name);
    const needed = a.name.endsWith(".zip") ? !fs.existsSync(p.exe) : !fs.existsSync(dest);
    if (!needed) continue;
    log?.info("downloading", { what: a.label });
    await download(a, dest, { fetch, onProgress });
    if (a.name.endsWith(".zip")) {
      await extract(dest, root);
      fs.rmSync(dest, { force: true });
    }
  }
  if (!installed(root)) throw new Error("Piper didn't install completely");
  return p;
}

// A running Piper that turns one line into one WAV. speak(text) resolves with
// the WAV's path; lines are answered in order.
function createVoice({ exe, model, outDir, spawnFn = spawn, log, idleMs = 5 * 60 * 1000 }) {
  let proc = null, buf = "", idle = null;
  const waiting = [];
  function startProc() {
    fs.mkdirSync(outDir, { recursive: true });
    proc = spawnFn(exe, ["--model", model, "--output_dir", outDir, "--sentence_silence", "0.35"], { windowsHide: true, cwd: path.dirname(exe) });
    buf = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line && /\.wav$/i.test(line)) waiting.shift()?.resolve(line);
      }
    });
    proc.stderr.on("data", () => {});
    const gone = (why) => {
      proc = null;
      while (waiting.length) waiting.shift().reject(new Error(why));
    };
    proc.on("error", (err) => gone(`Piper didn't start: ${err.message}`));
    proc.on("exit", (code) => { if (waiting.length) log?.warn("piper stopped", { code }); gone("Piper stopped"); });
  }
  function speak(text) {
    // One line per request: Piper reads line by line
    const line = String(text || "").replace(/\s+/g, " ").trim();
    if (!line) return Promise.resolve(null);
    clearTimeout(idle);
    if (!proc) startProc();
    return new Promise((resolve, reject) => {
      waiting.push({ resolve, reject });
      proc.stdin.write(Buffer.from(line + "\n", "utf8"));
    }).finally(() => {
      clearTimeout(idle);
      idle = setTimeout(stop, idleMs);
      idle.unref?.();
    });
  }
  function stop() {
    clearTimeout(idle);
    if (!proc) return;
    try { proc.stdin.end(); } catch {}
    const p = proc;
    setTimeout(() => { try { p.kill(); } catch {} }, 2000).unref?.();
    proc = null;
  }
  return { speak, stop, running: () => !!proc };
}

// ---------- WAV files ----------
// Piper writes 16-bit mono PCM. Finds the "data" chunk of a WAV.
function wavParts(buf) {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error("Not a WAV file");
  let fmt = null, off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4), size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") fmt = buf.subarray(off + 8, off + 8 + size);
    if (id === "data") return { fmt, data: buf.subarray(off + 8, Math.min(buf.length, off + 8 + size)) };
    off += 8 + size + (size % 2);
  }
  throw new Error("WAV file has no audio");
}

function wavHeader(fmt, dataBytes) {
  const h = Buffer.alloc(20 + fmt.length + 8);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(4 + 8 + fmt.length + 8 + dataBytes, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(fmt.length, 16);
  fmt.copy(h, 20);
  h.write("data", 20 + fmt.length, "ascii");
  h.writeUInt32LE(dataBytes, 24 + fmt.length);
  return h;
}

// Joins WAVs (same format) into one file, a file at a time
function joinWavs(files, out) {
  let fmt = null, total = 0;
  const fd = fs.openSync(out, "w");
  try {
    fs.writeSync(fd, Buffer.alloc(44)); // placeholder, rewritten below
    for (const f of files) {
      const parts = wavParts(fs.readFileSync(f));
      fmt = fmt || parts.fmt;
      fs.writeSync(fd, parts.data);
      total += parts.data.length;
    }
    if (!fmt) throw new Error("Nothing was read aloud");
    const head = wavHeader(fmt, total);
    if (head.length !== 44) throw new Error("Unexpected WAV format");
    fs.writeSync(fd, head, 0, head.length, 0);
  } finally { fs.closeSync(fd); }
  return out;
}

module.exports = { VOICE, ASSETS, paths, installed, download, install, createVoice, wavParts, wavHeader, joinWavs };
