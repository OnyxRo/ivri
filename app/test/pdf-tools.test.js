// PDF tools in the Files panel: the Stirling-PDF requests each tool builds,
// how answers are saved, and how Ivri points Stirling at its helper programs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const T = require("../apps/files/pdf-tools");
const { stirlingTools, stirlingLook, STIRLING_UNUSED } = require("../core/servers");

test("every tool builds a request for Stirling's API", () => {
  const f = "C:\\Docs\\bill.pdf";
  const cases = {
    split: "/api/v1/general/split-pages", compress: "/api/v1/misc/compress-pdf", ocr: "/api/v1/misc/ocr-pdf",
    rotate: "/api/v1/general/rotate-pdf", word: "/api/v1/convert/pdf/word", images: "/api/v1/convert/pdf/img",
    repair: "/api/v1/misc/repair",
  };
  for (const [tool, endpoint] of Object.entries(cases)) {
    const r = T.buildRequest(tool, [f]);
    assert.equal(r.endpoint, endpoint, tool);
    assert.deepEqual(r.files, [f]);
  }
  assert.equal(T.buildRequest("remove", [f], { pages: "2" }).endpoint, "/api/v1/general/remove-pages");
  assert.equal(T.buildRequest("merge", [f, "C:\\Docs\\b.pdf"]).endpoint, "/api/v1/general/merge-pdfs");
  // Every tool in the panel's list has a request
  for (const t of T.TOOLS) assert.ok(T.buildRequest(t.id, t.multi ? [f, f] : [f], { pages: "1" }));
});

test("fields match what Stirling requires", () => {
  const f = "a.pdf";
  assert.deepEqual(T.buildRequest("compress", [f]).fields, { optimizeLevel: "5", grayscale: "false", linearize: "false", normalize: "false" });
  assert.equal(T.buildRequest("compress", [f], { level: 40 }).fields.optimizeLevel, "9");
  assert.equal(T.buildRequest("rotate", [f]).fields.angle, "90");
  assert.equal(T.buildRequest("rotate", [f], { angle: 180 }).fields.angle, "180");
  assert.throws(() => T.buildRequest("rotate", [f], { angle: 45 }), /90, 180 or 270/);
  assert.equal(T.buildRequest("split", [f]).fields.pageNumbers, "all");
  assert.equal(T.buildRequest("split", [f], { pages: "1, 3" }).fields.pageNumbers, "1,3");
  assert.equal(T.buildRequest("ocr", [f]).fields.languages, "eng");
  assert.equal(T.buildRequest("ocr", [f]).fields.ocrType, "skip-text");
  assert.equal(T.buildRequest("word", [f]).fields.outputFormat, "docx");
  assert.equal(T.buildRequest("images", [f]).fields.singleOrMultiple, "multiple");
  assert.equal(T.buildRequest("merge", [f, "b.pdf"]).fields.sortType, "orderProvided");
  assert.deepEqual(T.buildRequest("merge", [f, "b.pdf"]).files, [f, "b.pdf"]);
});

test("bad input is refused with a plain reason", () => {
  assert.throws(() => T.buildRequest("merge", ["a.pdf"]), /two or more/);
  assert.throws(() => T.buildRequest("compress", []), /Pick a PDF/);
  assert.throws(() => T.buildRequest("compress", ["notes.docx"]), /isn't a PDF/);
  assert.throws(() => T.buildRequest("remove", ["a.pdf"]), /pages to remove/);
  assert.throws(() => T.buildRequest("remove", ["a.pdf"], { pages: "two" }), /pages to remove/);
  assert.throws(() => T.buildRequest("split", ["a.pdf"], { pages: "1-" }), /1, 3, 5-7/);
  assert.throws(() => T.buildRequest("shred", ["a.pdf"]), /Unknown/);
});

test("page lists accept spaces and ranges", () => {
  assert.equal(T.cleanPages(" 1, 3 , 5-7 "), "1,3,5-7");
  assert.equal(T.cleanPages(""), null);
  assert.equal(T.cleanPages("1,,2"), null);
  assert.equal(T.cleanPages("a-b"), null);
});

test("results never overwrite a file", () => {
  const taken = new Set([path.join("d", "x merged.pdf"), path.join("d", "x merged (2).pdf")]);
  assert.equal(T.freePath("d", "x merged", "pdf", (p) => taken.has(p)), path.join("d", "x merged (3).pdf"));
  assert.equal(T.freePath("d", "x pages", "", () => false), path.join("d", "x pages"));
});

test("Stirling's errors read plainly", () => {
  assert.match(T.stirlingError(500, JSON.stringify({ message: "boom" })), /Stirling-PDF: boom/);
  assert.match(T.stirlingError(404, ""), /turned off/);
  assert.match(T.stirlingError(400, "PDF is encrypted, password required"), /password/);
  assert.match(T.stirlingError(502, ""), /answered 502/);
});

test("runTool posts the form and saves the answer next to the input", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-pdf-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "bill.pdf");
  fs.writeFileSync(input, "%PDF-1.7 test");
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, form: init.body };
    return new Response(Buffer.from("%PDF-1.7 out"), { status: 200, headers: { "content-type": "application/pdf" } });
  };
  const r = await T.runTool("http://127.0.0.1:8181/", "rotate", [input], { angle: 270 }, { fetchImpl });
  assert.equal(seen.url, "http://127.0.0.1:8181/api/v1/general/rotate-pdf");
  assert.equal(seen.form.get("angle"), "270");
  assert.equal(seen.form.get("fileInput").name, "bill.pdf");
  assert.deepEqual(r, { ok: true, out: path.join(dir, "bill rotated.pdf") });
  assert.equal(fs.readFileSync(r.out, "utf8"), "%PDF-1.7 out");

  // A failure is the reason, and nothing is written
  const bad = await T.runTool("http://x/", "repair", [input], {}, { fetchImpl: async () => new Response("{\"message\":\"broken\"}", { status: 500 }) });
  assert.deepEqual(bad, { ok: false, error: "Stirling-PDF: broken" });
  assert.equal(fs.existsSync(path.join(dir, "bill repaired.pdf")), false);

  // Missing input fails before any request
  let called = false;
  const gone = await T.runTool("http://x/", "repair", [path.join(dir, "gone.pdf")], {}, { fetchImpl: async () => { called = true; } });
  assert.equal(gone.ok, false);
  assert.equal(called, false);
});

test("Stirling's PATH gets the helper programs, and gs.exe is made from gswin64c", (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-ud-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const local = path.join("L", "Programs");
  const have = new Set([
    path.join(local, "Ghostscript", "bin", "gswin64c.exe"),
    path.join(local, "Tesseract-OCR", "tesseract.exe"),
    path.join("PF", "qpdf 12.4.2", "bin", "qpdf.exe"),
    path.join("Py", "Scripts", "ocrmypdf.exe"),
  ]);
  const copies = [];
  const r = stirlingTools({
    userData, env: { LOCALAPPDATA: "L", ProgramFiles: "PF", Path: `${path.join("Py", "Scripts")};C:\\Windows` },
    exists: (p) => have.has(p), readdir: (d) => (d === "PF" ? ["qpdf 12.4.2", "Other"] : []), copy: (a, b) => copies.push([a, b]),
  });
  const shim = path.join(userData, "stirling-pdf", "bin");
  assert.equal(r.gs, shim);
  assert.deepEqual(copies.map(([, b]) => path.basename(b)), ["gs.exe", "gsdll64.dll"]);
  assert.equal(r.qpdf, path.join("PF", "qpdf 12.4.2", "bin"));
  assert.deepEqual(r.missing, []);
  // Same key as the parent's (Windows spells it Path), helpers first
  assert.equal(r.env.PATH, undefined);
  assert.ok(r.env.Path.startsWith(`${shim};${path.join(local, "Tesseract-OCR")};`));
  assert.equal(r.env.SYSTEM_TESSDATADIR, path.join(local, "Tesseract-OCR", "tessdata"));
  assert.equal(r.env.SYSTEM_CUSTOMPATHS_OPERATIONS_OCRMYPDF, path.join("Py", "Scripts", "ocrmypdf.exe"));

  const none = stirlingTools({ userData, env: { LOCALAPPDATA: "L", ProgramFiles: "PF", PATH: "" }, exists: () => false, readdir: () => [] });
  assert.deepEqual(none.missing, ["Ghostscript", "Tesseract", "qpdf", "OCRmyPDF"]);
});

test("the trimmed Stirling look turns off and back on", () => {
  const on = stirlingLook(true), off = stirlingLook(false);
  assert.deepEqual(Object.keys(on), Object.keys(off), "the same keys either way, so turning it off resets them");
  assert.equal(on.UI_APPNAMENAVBAR, "Ivri PDF");
  assert.equal(off.UI_APPNAMENAVBAR, "");
  assert.equal(on.SYSTEM_ENABLEDESKTOPINSTALLSLIDE, "false");
  assert.equal(off.SYSTEM_ENABLEDESKTOPINSTALLSLIDE, "true");
  assert.equal(on.ENDPOINTS_TOREMOVE, STIRLING_UNUSED.join(","));
  assert.equal(off.ENDPOINTS_TOREMOVE, "");
  // The panel's own tools are never switched off
  for (const ep of ["merge-pdfs", "split-pages", "compress-pdf", "ocr-pdf", "rotate-pdf", "pdf-to-word", "pdf-to-img", "remove-pages", "repair"]) {
    assert.ok(!STIRLING_UNUSED.includes(ep), ep);
  }
});

test("Home's app skins: Ivri colors and Inter for Actual and Stirling, nothing for other apps", () => {
  const { skinFor, IVRI } = require("../core/app-skins");
  const appDir = path.join(__dirname, "..");
  const st = skinFor("stirling-pdf", appDir), ac = skinFor("actual", appDir);
  assert.match(st, new RegExp(`--c-primary: ${IVRI.light.accent}`));
  assert.match(st, /prefers-color-scheme: dark/);
  assert.match(st, /data-testid="docs-button"/);
  assert.match(ac, new RegExp(`--color-pageBackground: ${IVRI.light.bg}`));
  assert.match(ac, /help-menu-button/);
  for (const css of [st, ac]) assert.match(css, /font-family: "Inter"/);
  assert.equal(skinFor("paperless", appDir), null);
});
