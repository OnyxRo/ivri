// PDF tools for the Files panel, done by Stirling-PDF's API (the server Home
// opens as Stirling-PDF, core/servers.js). Each tool is one POST with the
// file(s) as multipart form data; the answer is a PDF, a Word file or a zip
// of pages or images, saved next to the first input.
//
// buildRequest() is plain data so the tests can check every tool without a
// server. runTool() sends it and saves the result.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");

// Page lists as people type them: "1, 3, 5-7". Stirling takes the same
// shape without spaces.
function cleanPages(text) {
  const s = String(text || "").replace(/\s+/g, "");
  if (!s) return null;
  if (!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(s)) return null;
  return s;
}

const TOOLS = [
  { id: "merge", label: "Merge", icon: "stack-plus", multi: true, title: "Join PDFs into one, in the order picked" },
  { id: "split", label: "Split", icon: "scissors", ask: "pages", optional: true, title: "One PDF per page, or split after the pages you list", hidden: true },
  { id: "compress", label: "Compress", icon: "arrows-in-simple", title: "Make the PDF smaller", hidden: true },
  { id: "ocr", label: "OCR", icon: "text-aa", title: "Make scanned pages searchable and copyable" },
  { id: "rotate", label: "Rotate", icon: "arrow-clockwise", title: "Turn every page a quarter turn clockwise", hidden: true },
  { id: "word", label: "To Word", icon: "file-doc", title: "PDF to an editable Word file", hidden: true },
  { id: "images", label: "To images", icon: "image", title: "Each page as a PNG, in a folder", hidden: true },
  { id: "remove", label: "Remove pages", icon: "trash", ask: "pages", title: "Take out the pages you list" },
  // Not a button: a tool that fails on a damaged PDF repairs it and tries again (runWithRepair)
  { id: "repair", label: "Repair", icon: "first-aid-kit", title: "Fix a PDF that won't open or shows errors", hidden: true },
];

// tool: an id from TOOLS. files: paths (merge takes two or more). opts:
// { pages, angle, level }. Returns { endpoint, fields, files, out } or throws
// with a message meant for the panel.
function buildRequest(tool, files, opts = {}) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean).map(String);
  if (!list.length) throw new Error("Pick a PDF first");
  const notPdf = list.find((f) => path.extname(f).toLowerCase() !== ".pdf");
  if (notPdf) throw new Error(`${path.basename(notPdf)} isn't a PDF`);
  const one = (endpoint, fields, out) => ({ endpoint, fields, files: [list[0]], out });
  switch (tool) {
    case "merge":
      if (list.length < 2) throw new Error("Merge needs two or more PDFs");
      return { endpoint: "/api/v1/general/merge-pdfs", fields: { sortType: "orderProvided", removeCertSign: "false", generateToc: "false" }, files: list, out: { ext: "pdf", label: " merged" } };
    case "split": {
      const pages = opts.pages ? cleanPages(opts.pages) : "all";
      if (!pages) throw new Error("Pages look like 1, 3, 5-7");
      return one("/api/v1/general/split-pages", { pageNumbers: pages }, { ext: "zip", label: " pages", unzip: true });
    }
    case "compress": {
      const level = Math.min(9, Math.max(1, Number(opts.level) || 5));
      return one("/api/v1/misc/compress-pdf", { optimizeLevel: String(level), grayscale: "false", linearize: "false", normalize: "false" }, { ext: "pdf", label: " compressed" });
    }
    case "ocr":
      return one("/api/v1/misc/ocr-pdf", { languages: "eng", ocrType: "skip-text", ocrRenderType: "hocr", sidecar: "false", deskew: "false", clean: "false", cleanFinal: "false", removeImagesAfter: "false" }, { ext: "pdf", label: " searchable" });
    case "rotate": {
      const angle = Number(opts.angle ?? 90);
      if (![90, 180, 270].includes(angle)) throw new Error("Rotate by 90, 180 or 270 degrees");
      return one("/api/v1/general/rotate-pdf", { angle: String(angle) }, { ext: "pdf", label: " rotated" });
    }
    case "word":
      return one("/api/v1/convert/pdf/word", { outputFormat: "docx" }, { ext: "docx", label: "" });
    case "images":
      return one("/api/v1/convert/pdf/img", { imageFormat: "png", singleOrMultiple: "multiple", colorType: "color", dpi: "150" }, { ext: "zip", label: " images", unzip: true });
    case "remove": {
      const pages = cleanPages(opts.pages);
      if (!pages) throw new Error("List the pages to remove, like 2, 4-6");
      return one("/api/v1/general/remove-pages", { pageNumbers: pages }, { ext: "pdf", label: " trimmed" });
    }
    case "repair":
      return one("/api/v1/misc/repair", {}, { ext: "pdf", label: " repaired" });
    default:
      throw new Error(`Unknown PDF tool ${tool}`);
  }
}

// Where the answer goes: next to the first input, never over a file
function freePath(dir, base, ext, exists = fs.existsSync) {
  const name = (n) => path.join(dir, ext ? `${base}${n}.${ext}` : `${base}${n}`);
  let out = name("");
  for (let n = 2; exists(out); n++) out = name(` (${n})`);
  return out;
}

// Stirling's errors come back as JSON ({ message } or { error }) or plain text
function stirlingError(status, text) {
  let msg = "";
  try { const j = JSON.parse(text); msg = j.message || j.detail || j.error || ""; } catch { msg = String(text || "").slice(0, 200); }
  if (status === 404 || /disabled|not available|endpoint.*(off|removed)/i.test(msg)) return "Stirling-PDF has that tool turned off (a helper program may be missing)";
  if (/password/i.test(msg)) return "That PDF has a password";
  return msg ? `Stirling-PDF: ${msg}` : `Stirling-PDF answered ${status}`;
}

// Windows' own tar.exe opens zips
function unzip(zip, dir) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(dir, { recursive: true });
    const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    const p = spawn(fs.existsSync(tar) ? tar : "tar", ["-xf", zip, "-C", dir], { windowsHide: true });
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve(dir) : reject(new Error(`Couldn't open the zip (code ${code})`))));
  });
}

// base: Stirling's address ("http://127.0.0.1:8181/"). Returns { ok, out } or { ok: false, error }.
async function runTool(server, tool, files, opts = {}, { fetchImpl = fetch, timeoutMs = 10 * 60 * 1000 } = {}) {
  let req;
  try { req = buildRequest(tool, files, opts); } catch (err) { return { ok: false, error: err.message }; }
  const gone = req.files.find((f) => !fs.existsSync(f));
  if (gone) return { ok: false, error: `${path.basename(gone)} is gone` };
  const form = new FormData();
  for (const f of req.files) {
    form.append("fileInput", new Blob([fs.readFileSync(f)], { type: "application/pdf" }), path.basename(f));
  }
  for (const [k, v] of Object.entries(req.fields)) form.append(k, v);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(server.replace(/\/$/, "") + req.endpoint, { method: "POST", body: form, signal: ctl.signal });
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, error: err.name === "AbortError" ? "Stirling-PDF took too long" : `Couldn't reach Stirling-PDF (${err.message})` };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  clearTimeout(timer);
  if (!res.ok) return { ok: false, error: stirlingError(res.status, buf.toString("utf8")) };
  // Split and images answer with one file instead of a zip when there's only one page
  const type = String(res.headers.get("content-type") || "");
  const isZip = buf.length > 3 && buf[0] === 0x50 && buf[1] === 0x4b;
  const ext = req.out.unzip && !isZip ? (type.includes("pdf") ? "pdf" : type.includes("png") ? "png" : req.out.ext) : req.out.ext;
  const first = req.files[0];
  const dir = path.dirname(first), base = path.basename(first, path.extname(first)) + req.out.label;
  if (req.out.unzip && isZip) {
    const zip = freePath(dir, base, "zip");
    fs.writeFileSync(zip, buf);
    const folder = freePath(dir, base, "");
    try { await unzip(zip, folder); } catch (err) { return { ok: true, out: zip, note: err.message }; }
    try { fs.unlinkSync(zip); } catch {}
    return { ok: true, out: folder, folder: true };
  }
  const out = freePath(dir, base, ext);
  fs.writeFileSync(out, buf);
  return { ok: true, out };
}

// An error that means the PDF itself is damaged, as opposed to a password,
// a missing helper, Stirling not answering or Stirling refusing the tool
// (Forbidden: a repaired copy would be refused the same way)
function looksDamaged(error) {
  const e = String(error || "");
  if (/password|turned off|didn't start|couldn't reach|took too long|isn't a PDF|is gone|pick a pdf|pages|forbidden|unauthori[sz]ed/i.test(e)) return false;
  return /damaged|corrupt|malformed|broken|repair|xref|trailer|startxref|header|end of file|EOF|unexpected|could not (read|load|parse|open)|cannot (read|load|parse|open)|failed to (read|load|parse|open)|invalid|not a valid|error reading|IOException|COSStream|PDFParse|Stirling-PDF answered 5\d\d|Stirling-PDF: /i.test(e);
}

// Asks PyMuPDF (pdfcheck.py) how many pages each PDF has and whether it had
// to rebuild the file to read it; rebuilt files get a clean copy in outDir
// ("-" for none). Resolves { files: [{ file, pages, repaired, clean, error }] },
// or null when Python or PyMuPDF isn't there (the tools then run as before).
function checkPdfs(files, outDir, { python = "python", execImpl, timeoutMs = 2 * 60 * 1000 } = {}) {
  const exec = execImpl || require("child_process").execFile;
  const script = path.join(__dirname, "pdfcheck.py");
  return new Promise((resolve) => {
    try {
      exec(python, ["-W", "ignore", "-X", "utf8", script, outDir, ...files], { windowsHide: true, timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, stdout) => {
        if (err) return resolve(null);
        try {
          const j = JSON.parse(String(stdout).trim().split(/\r?\n/).pop());
          resolve(Array.isArray(j.files) ? j : null);
        } catch { resolve(null); }
      });
    } catch { resolve(null); }
  });
}

// Tools whose result should hold every page they were given: Merge all of
// them together, the rest the one file's
const KEEPS_PAGES = { merge: "sum", ocr: "same", compress: "same", rotate: "same", repair: "same" };

// Moves a result made from copies in a temporary folder next to the original,
// under the name it would have had
function moveHome(r, original) {
  const home = path.dirname(original);
  // Already there: the first input was the original (only a later one was rebuilt)
  if (path.resolve(path.dirname(r.out)) === path.resolve(home)) return r.out;
  const name = path.basename(r.out);
  const ext = path.extname(name).slice(1);
  const dest = r.folder ? freePath(home, name, "") : freePath(home, name.slice(0, name.length - ext.length - 1), ext);
  try { fs.renameSync(r.out, dest); }
  catch { if (r.folder) fs.cpSync(r.out, dest, { recursive: true }); else fs.copyFileSync(r.out, dest); }
  return dest;
}

// Runs a tool so a damaged PDF still comes out whole. The originals are never
// changed; anything rebuilt is a copy in a temporary folder, and the result
// lands next to the original as if nothing happened.
//   1. PyMuPDF reads each input first. A cut-off file Stirling would read as
//      one page without complaint gets rebuilt, and the copy goes to Stirling.
//   2. A tool that still fails on a damaged PDF repairs a copy of each input
//      with Stirling's Repair and tries again.
//   3. The result's pages are counted; fewer than went in comes back as a
//      warning instead of passing silently.
async function runWithRepair(server, tool, files, opts = {}, deps = {}) {
  const run = deps.runTool || runTool;
  const check = deps.checkPdfs === undefined ? checkPdfs : deps.checkPdfs;
  const list = (Array.isArray(files) ? files : [files]).map(String);
  const os = require("os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-pdf-fix-"));
  try {
    const before = check && list.every((f) => /\.pdf$/i.test(f) && fs.existsSync(f)) ? await check(list, path.join(tmp, "clean")) : null;
    const rows = before && before.files.length === list.length ? before.files : null;
    let inputs = list, rebuilt = false;
    if (rows && rows.some((r) => r.clean)) {
      inputs = list.map((f, i) => rows[i].clean || f);
      rebuilt = true;
    }
    let r = await run(server, tool, rebuilt ? inputs : files, opts, deps);
    let repaired = false;
    if (!r.ok && tool !== "repair" && looksDamaged(r.error)) {
      const first = r;
      const fixed = [];
      for (const [i, f] of inputs.entries()) {
        const work = path.join(tmp, String(i));
        fs.mkdirSync(work);
        const copy = path.join(work, path.basename(f));
        fs.copyFileSync(f, copy);
        const fix = await run(server, "repair", copy, {}, deps);
        if (!fix.ok) return { ...first, error: `${first.error} (Ivri tried to repair it, but that didn't work either)` };
        const same = path.join(work, "fixed", path.basename(f));
        fs.mkdirSync(path.dirname(same));
        fs.renameSync(fix.out, same);
        fixed.push(same);
      }
      r = await run(server, tool, fixed, opts, deps);
      if (!r.ok) return { ...r, error: `${r.error} (after repairing the PDF)` };
      repaired = true;
    }
    if (!r.ok) return r;
    if (rebuilt || repaired) r = { ...r, out: moveHome(r, list[0]), repaired: true, note: rebuilt ? "The PDF was cut off or damaged, so Ivri rebuilt a copy first" : "The PDF was damaged, so Ivri repaired a copy first" };

    // Did every page make it?
    const want = KEEPS_PAGES[tool];
    if (want && check && rows && rows.every((x) => Number.isInteger(x.pages)) && !r.folder && /\.pdf$/i.test(r.out)) {
      const expected = want === "sum" ? rows.reduce((n, x) => n + x.pages, 0) : rows[0].pages;
      const after = await check([r.out], "-");
      const got = after && after.files[0] && after.files[0].pages;
      if (Number.isInteger(got) && got < expected) {
        r = { ...r, warning: `The result has ${got} of ${expected} pages. Some pages didn't come through; check it before using it` };
      }
    }
    return r;
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

module.exports = { TOOLS, buildRequest, cleanPages, freePath, stirlingError, runTool, runWithRepair, looksDamaged, checkPdfs };
