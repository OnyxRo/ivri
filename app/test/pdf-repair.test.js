const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const T = require("../apps/files/pdf-tools");

test("Split and Repair are off the panel's tool list", () => {
  const shown = T.TOOLS.filter((t) => !t.hidden).map((t) => t.id);
  assert.equal(shown.includes("split"), false);
  assert.equal(shown.includes("repair"), false);
  assert.ok(shown.includes("merge"));
});

test("what counts as a damaged PDF", () => {
  assert.equal(T.looksDamaged("Stirling-PDF: Error: End-of-File, expected line at offset 1203"), true);
  assert.equal(T.looksDamaged("Stirling-PDF answered 500"), true);
  assert.equal(T.looksDamaged("That PDF has a password"), false);
  assert.equal(T.looksDamaged("Stirling-PDF didn't start: java missing"), false);
  assert.equal(T.looksDamaged("Couldn't reach Stirling-PDF (refused)"), false);
});

test("a tool that fails on a damaged PDF repairs a copy, runs again and leaves the original alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-repair-test-"));
  const input = path.join(dir, "bill.pdf");
  fs.writeFileSync(input, "broken");
  const calls = [];
  const runTool = async (_s, tool, files) => {
    const f = [].concat(files)[0];
    calls.push([tool, path.basename(path.dirname(f)) === "fixed" ? "fixed copy" : f === input ? "original" : "copy"]);
    if (tool === "repair") { const out = path.join(path.dirname(f), "bill repaired.pdf"); fs.writeFileSync(out, "fine"); return { ok: true, out }; }
    if (fs.readFileSync(f, "utf8") === "broken") return { ok: false, error: "Stirling-PDF: Missing root object specification in trailer" };
    const out = path.join(path.dirname(f), "bill ocr.pdf"); fs.writeFileSync(out, "done"); return { ok: true, out };
  };
  try {
    const r = await T.runWithRepair("http://x/", "ocr", [input], {}, { runTool });
    assert.equal(r.ok, true);
    assert.equal(r.repaired, true);
    assert.equal(r.out, path.join(dir, "bill ocr.pdf"));
    assert.equal(fs.readFileSync(r.out, "utf8"), "done");
    assert.equal(fs.readFileSync(input, "utf8"), "broken");
    assert.deepEqual(calls, [["ocr", "original"], ["repair", "copy"], ["ocr", "fixed copy"]]);

    const pw = await T.runWithRepair("http://x/", "ocr", [input], {}, { runTool: async () => ({ ok: false, error: "That PDF has a password" }) });
    assert.equal(pw.error, "That PDF has a password");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A 3-page PDF with its xref and trailer cut off, like a download stopped short
function cutPdf(dir) {
  const { execFileSync } = require("child_process");
  const full = path.join(dir, "full.pdf"), cut = path.join(dir, "cut.pdf");
  try {
    execFileSync("python", ["-W", "ignore", "-c",
      "import sys, pymupdf\nd = pymupdf.open()\nfor i in range(3): d.new_page().insert_text((72, 72), 'Page %d' % (i + 1))\nd.save(sys.argv[1])", full], { windowsHide: true, stdio: "ignore" });
  } catch { return null; }
  const b = fs.readFileSync(full);
  fs.writeFileSync(cut, b.subarray(0, b.lastIndexOf("xref")));
  return cut;
}

test("PyMuPDF reads all pages of a cut-off PDF and writes a clean copy", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-pdfcheck-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cut = cutPdf(dir);
  if (!cut) return t.skip("Python with PyMuPDF isn't installed");
  const r = await T.checkPdfs([cut], path.join(dir, "clean"));
  assert.equal(r.files[0].pages, 3);
  assert.equal(r.files[0].repaired, true);
  assert.ok(fs.existsSync(r.files[0].clean));
  const again = await T.checkPdfs([r.files[0].clean], "-");
  assert.deepEqual([again.files[0].pages, again.files[0].repaired, again.files[0].clean], [3, false, null]);
});

test("no Python: the check gives up quietly and the tool runs as before", async () => {
  assert.equal(await T.checkPdfs(["x.pdf"], "-", { python: "no-such-python-here" }), null);
});

test("a cut-off PDF goes to Stirling as PyMuPDF's rebuilt copy; the result lands next to the original", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-rebuild-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = path.join(dir, "a.pdf"), b = path.join(dir, "b.pdf");
  fs.writeFileSync(a, "cut"); fs.writeFileSync(b, "fine");
  const checkPdfs = async (files, out) => {
    if (out === "-") return { files: [{ pages: 5 }] };
    const clean = path.join(out, "0", "a.pdf");
    fs.mkdirSync(path.dirname(clean), { recursive: true });
    fs.writeFileSync(clean, "rebuilt");
    return { files: [{ file: a, pages: 3, repaired: true, clean }, { file: b, pages: 2, repaired: false, clean: null }] };
  };
  let sent = null;
  const runTool = async (_s, tool, files) => {
    sent = files.map((f) => fs.readFileSync(f, "utf8"));
    const out = path.join(path.dirname(files[0]), "a merged.pdf"); fs.writeFileSync(out, "merged"); return { ok: true, out };
  };
  const r = await T.runWithRepair("http://x/", "merge", [a, b], {}, { runTool, checkPdfs });
  assert.deepEqual(sent, ["rebuilt", "fine"]);
  assert.equal(r.out, path.join(dir, "a merged.pdf"));
  assert.equal(r.repaired, true);
  assert.match(r.note, /rebuilt a copy/);
  assert.equal(r.warning, undefined);
  assert.equal(fs.readFileSync(a, "utf8"), "cut", "original untouched");
});

test("a result with fewer pages than went in comes back with a warning", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-pages-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = path.join(dir, "a.pdf"), b = path.join(dir, "b.pdf");
  fs.writeFileSync(a, "x"); fs.writeFileSync(b, "y");
  const checkPdfs = async (_f, out) => (out === "-" ? { files: [{ pages: 4 }] } : { files: [{ pages: 3, repaired: false, clean: null }, { pages: 2, repaired: false, clean: null }] });
  const runTool = async () => { const out = path.join(dir, "a merged.pdf"); fs.writeFileSync(out, "m"); return { ok: true, out }; };
  const r = await T.runWithRepair("http://x/", "merge", [a, b], {}, { runTool, checkPdfs });
  assert.equal(r.ok, true);
  assert.match(r.warning, /4 of 5 pages/);
  // Remove pages is meant to shrink: no warning
  const rm = await T.runWithRepair("http://x/", "remove", [a], { pages: "2" }, { runTool, checkPdfs });
  assert.equal(rm.warning, undefined);
});
