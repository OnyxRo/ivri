// Beacon's data for the public copy: downloading it (feed.js) from a local
// server that breaks off, sends damaged files and ranges.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const http = require("http");
const zlib = require("zlib");
const crypto = require("crypto");
const { createFeed } = require("../apps/beacon/feed");
const { tmpdir } = require("./helpers");

const ZSTD = !!zlib.zstdCompressSync; // Node 22.15 or newer; Ivri's own Electron has it
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

async function serve(t, dbs) {
  const files = {}, manifest = { v: 1, files: {} }, seen = [];
  for (const [n, raw] of Object.entries(dbs)) {
    const z = zlib.zstdCompressSync(raw), f = `${n}-${sha(z).slice(0, 12)}.db.zst`;
    files[f] = z; manifest.files[n] = { file: f, sha256: sha(z), bytes: z.length, rawBytes: raw.length, dataFrom: "2026-12-29" };
  }
  const state = { cutOnce: false, manifest, files, seen };
  const s = http.createServer((req, res) => {
    const f = req.url.slice(1);
    seen.push([f, req.headers.range || ""]);
    if (f === "manifest.json") return res.end(JSON.stringify(state.manifest));
    const b = files[f];
    if (!b) { res.statusCode = 404; return res.end(); }
    const at = Number(/bytes=(\d+)-/.exec(req.headers.range || "")?.[1] || 0);
    if (at) res.statusCode = 206;
    res.setHeader("Content-Length", b.length - at);
    if (state.cutOnce) { state.cutOnce = false; res.write(b.subarray(at, at + (b.length >> 1))); return setTimeout(() => res.destroy(), 50); }
    res.end(b.subarray(at));
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  return { ...state, state, base: `http://127.0.0.1:${s.address().port}` };
}
const big = () => crypto.randomBytes(400000);

test("a first download carries on after breaking off, then only changes come down", { skip: !ZSTD }, async (t) => {
  const dir = path.join(tmpdir(t), "datasette"), a = big(), b = big();
  const srv = await serve(t, { ma_politics: a, boston: b });
  const swaps = [];
  const feed = createFeed({ dir, base: srv.base, waitMs: 1, swap: (fn, n) => { swaps.push(n); return fn(); } });
  assert.equal(feed.ready(), false);
  assert.ok((await feed.size()).rawBytes === a.length + b.length);
  srv.state.cutOnce = true;
  const [r, same] = await Promise.all([feed.update(), feed.update()]);
  assert.equal(r, same, "one download at a time");
  assert.deepEqual(swaps, ["boston", "ma_politics"], "the main database goes in last");
  assert.ok(srv.seen.some(([, range]) => range), "carried on with a range");
  assert.ok(fs.readFileSync(path.join(dir, "ma_politics.db")).equals(a) && fs.readFileSync(path.join(dir, "boston.db")).equals(b));
  assert.equal(fs.existsSync(path.join(dir, ".download")), false);
  assert.deepEqual((await feed.update()).updated, []);
  const c = big(), srv2 = await serve(t, { ma_politics: a, boston: c });
  assert.deepEqual((await createFeed({ dir, base: srv2.base }).update()).updated, ["boston"]);
  assert.ok(fs.readFileSync(path.join(dir, "boston.db")).equals(c));
});

test("a damaged file never replaces what's here, and odd names are refused", { skip: !ZSTD }, async (t) => {
  const dir = path.join(tmpdir(t), "datasette"); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "boston.db"), "old");
  const srv = await serve(t, { boston: big() });
  srv.manifest.files.boston.sha256 = "0".repeat(64);
  await assert.rejects(createFeed({ dir, base: srv.base, waitMs: 1, retries: 2 }).update(), /damaged/);
  assert.equal(fs.readFileSync(path.join(dir, "boston.db"), "utf8"), "old");
  srv.manifest.files = { "../evil": srv.manifest.files.boston };
  await assert.rejects(createFeed({ dir, base: srv.base }).update(), /damaged/);
});

test("a dropped lookup is tried again, and giving up says so plainly", { skip: !ZSTD }, async (t) => {
  const dir = path.join(tmpdir(t), "datasette"), srv = await serve(t, { boston: big() });
  let drops = 2;
  const flaky = (...a) => (drops-- > 0 ? Promise.reject(new TypeError("fetch failed")) : fetch(...a));
  assert.deepEqual((await createFeed({ dir, base: srv.base, waitMs: 1, fetch: flaky }).update()).updated, ["boston"]);
  drops = 99;
  await assert.rejects(createFeed({ dir, base: srv.base, waitMs: 1, fetch: flaky }).update(), /reach GitHub/);
});
