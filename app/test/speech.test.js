const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { EventEmitter } = require("events");
const { Readable, PassThrough } = require("stream");
const Piper = require("../apps/speech/piper");
const T = require("../apps/speech/text");
const createSpeech = require("../apps/speech/service");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ivri-speech-"));

// A tiny 16-bit mono WAV with `n` samples of value v
function wav(n, v = 1) {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0); fmt.writeUInt16LE(1, 2); fmt.writeUInt32LE(22050, 4); fmt.writeUInt32LE(44100, 8); fmt.writeUInt16LE(2, 12); fmt.writeUInt16LE(16, 14);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(v, i * 2);
  return Buffer.concat([Piper.wavHeader(fmt, data.length), data]);
}

test("text is tidied for listening: PDF wraps joined, links and section signs spoken", () => {
  const s = T.forSpeech("SECTION 1. Chapter 66 is amend-\ned by\nstriking § 10.\f\nSee https://malegislature.gov/x for more.\n\n• \n\n");
  assert.equal(s, "SECTION 1. Chapter 66 is amended by striking section 10.\n\nSee (link) for more.");
});

test("long paragraphs are cut at sentence ends, and run-on sentences at a comma", () => {
  const para = "One short sentence. " + "word, ".repeat(200) + "end. Last one.";
  const parts = T.chunks(`Title\n\n${para}`, 300);
  assert.equal(parts[0], "Title");
  assert.ok(parts.every((p) => p.length <= 300), "every piece fits");
  assert.equal(parts.join(" ").replace(/\s+/g, " "), `Title ${para}`.replace(/\s+/g, " ").trim());
});

test("text comes out of .txt, .md, .html and refuses other files", async () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, "a.txt"), "﻿Hello there");
  fs.writeFileSync(path.join(d, "b.md"), "# Title\n\nSome **bold** text");
  fs.writeFileSync(path.join(d, "c.html"), "<p>One</p><script>x()</script><p>Two &amp; three</p>");
  fs.writeFileSync(path.join(d, "d.png"), "x");
  assert.equal(await T.textOf(path.join(d, "a.txt")), "Hello there");
  assert.match(await T.textOf(path.join(d, "b.md")), /Title[\s\S]*Some bold text/);
  assert.equal(T.forSpeech(await T.textOf(path.join(d, "c.html"))), "One\n\nTwo & three");
  await assert.rejects(T.textOf(path.join(d, "d.png")), /Read aloud works on/);
});

test("WAVs join into one with the right header", () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, "1.wav"), wav(10, 1));
  fs.writeFileSync(path.join(d, "2.wav"), wav(5, 2));
  const out = Piper.joinWavs([path.join(d, "1.wav"), path.join(d, "2.wav")], path.join(d, "all.wav"));
  const { data } = Piper.wavParts(fs.readFileSync(out));
  assert.equal(data.length, 30);
  assert.equal(data.readInt16LE(28), 2);
  assert.equal(fs.readFileSync(out).readUInt32LE(4), fs.statSync(out).size - 8);
});

test("install downloads, checks the checksum and unpacks; a bad file is refused", async () => {
  const root = tmp();
  const body = (name) => Buffer.from(`fake ${name}`);
  const assets = Piper.ASSETS.map((a) => ({ ...a, sha256: crypto.createHash("sha256").update(body(a.name)).digest("hex") }));
  const fetch = async (url) => {
    const a = assets.find((x) => x.url === url);
    const buf = body(a.name);
    return { ok: true, status: 200, headers: new Map([["content-length", String(buf.length)]]), body: Readable.from([buf]) };
  };
  // Swap the real checksums for the fake files' ones
  const saved = Piper.ASSETS.map((a) => a.sha256);
  Piper.ASSETS.forEach((a, i) => { a.sha256 = assets[i].sha256; });
  try {
    const extract = async (zip, dir) => { fs.mkdirSync(path.join(dir, "piper"), { recursive: true }); fs.writeFileSync(path.join(dir, "piper", "piper.exe"), "exe"); };
    const p = await Piper.install(root, { fetch, extract });
    assert.ok(Piper.installed(root));
    assert.ok(fs.existsSync(p.model) && fs.existsSync(p.config));
    assert.ok(!fs.existsSync(path.join(root, "piper_windows_amd64.zip")), "the zip is removed after unpacking");

    const root2 = tmp();
    Piper.ASSETS[0].sha256 = "0".repeat(64);
    await assert.rejects(Piper.install(root2, { fetch, extract }), /checksum/);
    assert.deepEqual(fs.readdirSync(root2).filter((f) => f.endsWith(".zip") || f.endsWith(".part")), []);
  } finally {
    Piper.ASSETS.forEach((a, i) => { a.sha256 = saved[i]; });
  }
});

test("the voice answers lines in order, one WAV path each", async () => {
  const d = tmp();
  const written = [];
  const spawnFn = () => {
    const p = new EventEmitter();
    p.stdout = new PassThrough(); p.stderr = new PassThrough();
    let n = 0;
    p.stdin = { write: (b) => { written.push(String(b)); const f = path.join(d, `${++n}.wav`); setTimeout(() => p.stdout.write(f + "\r\n"), 5); }, end() {} };
    p.kill = () => {};
    return p;
  };
  const v = Piper.createVoice({ exe: "piper.exe", model: "m.onnx", outDir: d, spawnFn, idleMs: 50 });
  const [a, b] = await Promise.all([v.speak("First\nline"), v.speak("Second")]);
  assert.equal(path.basename(a), "1.wav");
  assert.equal(path.basename(b), "2.wav");
  assert.deepEqual(written, ["First line\n", "Second\n"]);
  assert.equal(await v.speak("   "), null);
  v.stop();
});

test("readFile saves '<name> (read aloud)' next to the file, and test mode never downloads", async () => {
  const d = tmp();
  const file = path.join(d, "Bill H.1234.txt");
  fs.writeFileSync(file, "An Act relative to public records.\n\nSECTION 1. It takes effect.");
  const spoken = [];
  let n = 0;
  const createVoice = () => ({
    speak: async (text) => { spoken.push(text); const f = path.join(d, `piece${++n}.wav`); fs.writeFileSync(f, wav(4)); return f; },
    stop() {},
  });
  const events = [];
  const ctx = { userData: d, emit: (e, p) => events.push(p), log: { info() {}, warn() {}, debug() {} } };
  // Pretend Piper is installed
  const root = path.join(d, "piper");
  const p = Piper.paths(root);
  for (const f of [p.exe, p.model, p.config]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "x"); }
  const svc = createSpeech(ctx, { createVoice, ffmpeg: path.join(d, "no-ffmpeg-here.exe") });
  const r = await svc.methods.readFile(file);
  assert.equal(r.ok, true, r.error);
  assert.equal(path.basename(r.out), "Bill H.1234 (read aloud).wav");
  assert.equal(r.format, "wav");
  assert.deepEqual(spoken, ["An Act relative to public records.", "SECTION 1. It takes effect."]);
  assert.ok(events.some((e) => e.stage === "speak" && e.done === 2));
  assert.deepEqual(fs.readdirSync(d).filter((f) => f.startsWith("piece")), [], "pieces are cleaned up");

  const fresh = createSpeech({ ...ctx, userData: tmp() }, { testMode: true, fetch: async () => { throw new Error("no downloads in tests"); } });
  const t = await fresh.methods.readFile(file);
  assert.equal(t.ok, false);
  assert.match(t.error, /test mode/);
});
