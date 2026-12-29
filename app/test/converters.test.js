// The converter graph in convert/converters.js: which chains route() finds,
// and what targetsFor() offers. Nothing is converted here.
const test = require("node:test");
const assert = require("node:assert/strict");
const { route, targetsFor, FORMATS, SOFFICE } = require("../convert/converters");

const chain = (a, b) => route(a, b)?.map((s) => `${s.from}>${s.to}:${s.engine}`);
// LibreOffice handles documents when it's installed, Word otherwise
const DOC = SOFFICE ? "lo" : "word";

test("one-step routes use the cheapest engine", () => {
  assert.deepEqual(chain("docx", "pdf"), [`docx>pdf:${DOC}`]);
  assert.deepEqual(chain("docx", "xps"), ["docx>xps:word"], "only Word writes XPS");
  assert.deepEqual(chain("pdf", "docx"), ["pdf>docx:py"], "pdf2docx, not Word");
  assert.deepEqual(chain("png", "jpg"), ["png>jpg:ff-image"]);
  assert.deepEqual(chain("png", "pdf"), ["png>pdf:py-image"]);
  assert.deepEqual(chain("mp4", "mp3"), ["mp4>mp3:ff-audio"]);
});

test("chains pass through intermediate formats", () => {
  assert.deepEqual(chain("docx", "png"), [`docx>pdf:${DOC}`, "pdf>png:py"]);
  assert.deepEqual(chain("xps", "docx"), ["xps>pdf:py-topdf", "pdf>docx:py"]);
  const webpToPdf = route("webp", "pdf");
  assert.equal(webpToPdf.length, 2);
  assert.equal(webpToPdf.at(-1).to, "pdf");
});

test("same type and impossible pairs have no route", () => {
  assert.equal(route("pdf", "pdf"), null);
  assert.equal(route("txt", "txt"), null);
  assert.equal(route("txt", "nothing"), null);
});

test("routes never exceed three steps", () => {
  for (const a of FORMATS) for (const b of FORMATS) {
    const r = route(a.ext, b.ext);
    if (r) assert.ok(r.length <= 3, `${a.ext} to ${b.ext}`);
  }
});

test("targetsFor marks same, ok (with via) and no, and blocks the nonsense ones", () => {
  const t = Object.fromEntries(targetsFor("C:\\x\\report.docx").map((x) => [x.ext, x]));
  assert.equal(t.docx.status, "same");
  assert.equal(t.pdf.status, "ok");
  assert.deepEqual(t.pdf.via, []);
  assert.deepEqual(t.png.via, ["pdf"]);
  assert.equal(t.mp3.status, "no", "documents never become audio");
  assert.equal(t.gif.status, "no", "or GIFs");
  assert.equal(t.mp4.status, "no", "or video");

  const img = Object.fromEntries(targetsFor("photo.JPEG").map((x) => [x.ext, x]));
  assert.equal(img.jpg.status, "same", "jpeg is an alias of jpg");
  assert.equal(img.txt.status, "no", "no OCR");
  assert.equal(img.mp3.status, "no");
  assert.equal(img.pdf.status, "ok");

  const vid = Object.fromEntries(targetsFor("clip.mov").map((x) => [x.ext, x]));
  assert.equal(vid.gif.status, "ok");
  assert.equal(vid.pdf.status, "no", "video never becomes a document");

  assert.ok(targetsFor("archive.zip").every((x) => x.status === "no"), "unknown types offer nothing");
});

test("progress: tool output parsed, steps share the ring, guesses ease toward 90%", async () => {
  const { progressTracker, ffProgressSeconds, pyProgress } = require("../convert/converters");
  assert.equal(ffProgressSeconds("out_time_us=2500000"), 2.5);
  assert.equal(ffProgressSeconds("out_time_ms=1000000"), 1);
  assert.equal(ffProgressSeconds("progress=continue"), null);
  assert.equal(pyProgress("PROGRESS 3/12"), 0.25);
  assert.equal(pyProgress("PROGRESS 5/0"), null);
  assert.equal(pyProgress("hello"), null);

  let t = 0;
  const seen = [];
  const tr = progressTracker((p) => seen.push(p), 2, { now: () => (t += 200) });
  const a = tr.step();
  a.frac(0.5);
  a.end();
  const b = tr.step();
  b.frac(0.5);
  b.end();
  assert.deepEqual(seen.map((p) => p.fraction), [0.25, 0.5, 0.75, 1]);
  assert.ok(seen.every((p) => !p.estimated));

  // An estimated step creeps up but stays under 90% of its share until it ends
  const est = [];
  const tr2 = progressTracker((p) => est.push(p), 1, { tick: 5 });
  const s = tr2.step();
  s.estimate(0.05);
  await new Promise((r) => setTimeout(r, 120));
  s.end();
  const mid = est.slice(0, -1).map((p) => p.fraction);
  assert.ok(mid.length > 0 && mid.every((f) => f > 0 && f <= 0.9), JSON.stringify(mid));
  assert.equal(est[est.length - 1].fraction, 1);
  assert.ok(est.every((p) => p.estimated));
  // Nobody listening: nothing runs
  const quiet = progressTracker(null, 1).step();
  quiet.estimate(1); quiet.frac(0.5); quiet.end();
});
