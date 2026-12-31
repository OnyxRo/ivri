// Downloads Beacon's databases ready made from this project's GitHub page.
// The manifest says what there is. A database whose hash differs from the one
// here is downloaded next to the live folder, checked against that hash,
// unpacked, and swapped in with one rename, so a page reading it never sees
// half a file. A download that breaks off carries on where it stopped.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { Transform } = require("stream");
const { pipeline } = require("stream/promises");

// The project's "data" release, by the project's number on GitHub, so it is
// still found if the project or its owner is renamed
const RELEASE = "https://api.github.com/repositories/1517302285/releases/tags/data";
const NAME = /^[a-z][a-z0-9_]{1,40}$/;
const FILE = /^[a-z][a-z0-9_-]{1,60}\.db\.zst$/;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function renameRetry(from, to) {
  for (let i = 1; ; i++) {
    try { fs.renameSync(from, to); return; }
    catch (err) { if (i >= 10 || !["EBUSY", "EPERM", "EACCES"].includes(err.code)) throw err; await sleep(500); }
  }
}

async function sha256(file) {
  const h = crypto.createHash("sha256");
  for await (const b of fs.createReadStream(file, { highWaterMark: 1 << 20 })) h.update(b);
  return h.digest("hex");
}

function createFeed({ dir, base = null, fetch: get = fetch, log, swap = (fn) => fn(), retries = 5, waitMs = 3000 }) {
  const work = path.join(dir, ".download"), stateFile = path.join(dir, ".feed.json");
  const have = () => readJson(stateFile, { files: {} }).files;
  let progress = null, running = null;

  // The small lookups, tried again when the connection drops
  async function ask(url, opts) {
    for (let i = 1; ; i++) {
      try { return await get(url, opts); }
      catch (err) {
        if (opts.signal?.aborted) throw err;
        if (i >= retries) throw new Error("Couldn't reach GitHub. Check the connection and try again");
        await sleep(waitMs * i);
      }
    }
  }
  // Where the files are: the folder manifest.json is in
  async function findBase(signal) {
    const r = await ask(RELEASE, { signal, headers: { Accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`GitHub didn't say where the data is (${r.status}). Try again in a while`);
    const url = ((await r.json()).assets || []).find((a) => a.name === "manifest.json")?.browser_download_url || "";
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/data\/manifest\.json$/.test(url)) throw new Error("There is no data to download yet");
    return url.slice(0, -"/manifest.json".length);
  }
  let from = base;
  async function manifest(signal) {
    if (!base) from = await findBase(signal);
    const r = await ask(`${from}/manifest.json`, { signal, cache: "no-store" });
    if (!r.ok) throw new Error(`The data list couldn't be read (${r.status})`);
    const m = await r.json();
    if (m?.v !== 1 || !m.files || typeof m.files !== "object") throw new Error("This version can't read the data list. Update the app");
    for (const [n, f] of Object.entries(m.files)) {
      if (!NAME.test(n) || !FILE.test(f.file) || !/^[0-9a-f]{64}$/.test(f.sha256) || !(f.bytes > 0) || !(f.rawBytes > 0)) throw new Error("The data list is damaged");
    }
    return m;
  }
  const todo = (m) => { const h = have(); return Object.entries(m.files).filter(([n, f]) => h[n]?.sha256 !== f.sha256 || !fs.existsSync(path.join(dir, `${n}.db`))); };

  async function download(f, part, signal) {
    for (let i = 1; ; i++) {
      let at = 0;
      try { at = fs.statSync(part).size; } catch {}
      if (at > f.bytes) { fs.rmSync(part); at = 0; }
      const start = progress.done;
      try {
        if (at < f.bytes) {
          const r = await get(`${from}/${f.file}`, { signal, headers: at ? { Range: `bytes=${at}-` } : {} });
          if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
          if (at && r.status !== 206) { fs.rmSync(part); at = 0; }
          progress.done = start + at;
          const count = new Transform({ transform(b, _e, cb) { progress.done += b.length; cb(null, b); } });
          await pipeline(r.body, count, fs.createWriteStream(part, { flags: at ? "a" : "w" }), { signal });
        }
        if ((await sha256(part)) !== f.sha256) { fs.rmSync(part, { force: true }); throw new Error("The download was damaged"); }
        progress.done = start + f.bytes;
        return;
      } catch (err) {
        progress.done = start;
        if (signal?.aborted) throw err;
        if (i >= retries) throw err.message === "The download was damaged" ? err : new Error("The download kept breaking off. Try again and it carries on from here");
        log?.warn("beacon data: trying again", { file: f.file, error: err.message });
        await sleep(waitMs * i);
      }
    }
  }

  async function run({ signal } = {}) {
    const m = await manifest(signal);
    const list = todo(m);
    if (!list.length) return { updated: [] };
    fs.mkdirSync(work, { recursive: true });
    const wanted = new Set(list.map(([, f]) => f.file));
    for (const x of fs.readdirSync(work)) if (!wanted.has(x)) fs.rmSync(path.join(work, x), { recursive: true, force: true });
    const need = list.reduce((s, [, f]) => s + f.rawBytes + f.bytes, 0) + 2e8;
    const free = fs.statfsSync(dir);
    if (free.bavail * free.bsize < need) throw new Error(`Needs ${(need / 1e9).toFixed(1)} GB free on this drive`);
    progress = { done: 0, total: list.reduce((s, [, f]) => s + f.bytes, 0) };
    // The main database last: the page counts as set up once it's there
    list.sort((a, b) => (a[0] === "ma_politics") - (b[0] === "ma_politics") || a[1].bytes - b[1].bytes);
    for (const [name, f] of list) {
      const part = path.join(work, f.file), db = path.join(work, `${name}.db`), live = path.join(dir, `${name}.db`);
      await download(f, part, signal);
      await pipeline(fs.createReadStream(part, { highWaterMark: 1 << 20 }), zlib.createZstdDecompress(), fs.createWriteStream(db), { signal });
      if (fs.statSync(db).size !== f.rawBytes) throw new Error(`${name} didn't unpack whole`);
      await swap(async () => {
        await renameRetry(db, live);
        for (const x of ["-wal", "-shm"]) fs.rmSync(live + x, { force: true });
      }, name);
      fs.writeFileSync(stateFile, JSON.stringify({ files: { ...have(), [name]: { sha256: f.sha256, dataFrom: f.dataFrom } } }));
      fs.rmSync(part, { force: true });
      log?.info("beacon data: in place", { db: name });
    }
    fs.rmSync(work, { recursive: true, force: true });
    return { updated: list.map(([n]) => n) };
  }

  return {
    ready: () => fs.existsSync(path.join(dir, "ma_politics.db")),
    progress: () => progress,
    running: () => !!running,
    // How much a first download is, for the page's button
    async size() { const list = todo(await manifest()); return { bytes: list.reduce((s, [, f]) => s + f.bytes, 0), rawBytes: list.reduce((s, [, f]) => s + f.rawBytes, 0) }; },
    // One at a time: a second caller waits for the first one's result
    update(opts) { fs.mkdirSync(dir, { recursive: true }); running = running || run(opts).finally(() => { running = null; progress = null; }); return running; },
  };
}

module.exports = { createFeed, RELEASE };
