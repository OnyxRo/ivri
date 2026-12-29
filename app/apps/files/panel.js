// Files panel: one-click DOCX to PDF, PDF to DOCX and web page to PDF, an
// "any file" picker listing every format, and your files below it: pinned
// ones first, then recent downloads, recently opened and converted files.
// Drag any of them up into "Any file" to convert it. Formats the file can become are
// clickable (chained conversions say what they pass through); its own format
// and impossible ones shake with a short message instead.
//
// Increase quality, Shrink size and Strip metadata work on their own or
// together: shift-click buttons (and formats) to build a list of steps, then
// Run. Steps that clash (two conversions, sharper and smaller, a step the file
// type can't take) shake with the reason instead of joining the list.
//
// Runs in the renderer. Talks to apps/files/service.js through
// ivri.apps.call("files", ...).
(() => {
const call = (method, ...args) => window.ivri.apps.call("files", method, ...args);
const FILES_API = {
  pick: (filters) => call("pick", filters),
  targets: (file) => call("targets", file),
  convert: (file, ext, job) => call("convert", file, ext, job),
  reveal: (file) => call("reveal", file),
  open: (file) => call("open", file),
  view: (file) => call("view", file),
  recent: (n) => call("recent", n),
  pin: (file, on) => call("pin", file, on),
  webToPdf: (job) => call("webToPdf", job),
  process: (file, plan, job) => call("process", file, plan, job),
  capabilities: () => call("capabilities"),
  pathFor: (fileObj) => window.ivri.pathForFile(fileObj),
};
const api = () => FILES_API;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const baseName = (p) => p.split(/[\\/]/).pop();
const extOf = (p) => (baseName(p).includes(".") ? baseName(p).split(".").pop().toLowerCase() : "");
const SAME = { jpeg: "jpg", jfif: "jpg", tif: "tiff", htm: "html" };
const sameType = (file, ext) => (SAME[extOf(file)] || extOf(file)) === ext;
const an = (ext) => ("AEFHILMNORSX".includes(ext[0].toUpperCase()) ? "an " : "a ") + ext.toUpperCase();
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

const CHROME_CAN_SHOW = new Set(["pdf", "png", "jpg", "jpeg", "webp", "avif", "gif", "bmp", "ico", "svg", "txt", "html", "htm", "mp3", "m4a", "wav", "flac", "ogg", "opus", "mp4", "webm", "mov"]);
const GROUP_ICON = { "Same format": "copy", Documents: "file-text", Images: "image", Audio: "music-note", Video: "film-strip" };

// Recent conversions survive closing the panel (and restarts, best effort).
// Failures don't: they show once, then clear themselves after FAIL_MS, so an
// old error never sits in the list.
const FAIL_MS = 8000;
let jobs = [];
try { jobs = JSON.parse(localStorage.getItem("ivri.files.jobs") || "[]").filter((j) => j.state === "done"); } catch {}
// Progress rings: the service reports { job, fraction, estimated } while a
// job runs. The ring is updated in place, so the list isn't redrawn (and a
// drag in progress isn't broken) several times a second.
const RING_C = 2 * Math.PI * 8;
const ringHtml = (j) => {
  const f = Math.max(0, Math.min(1, j.progress || 0));
  const tip = j.progress == null ? "Starting" : `${j.estimated ? "About " : ""}${Math.round(f * 100)}%`;
  return `<svg class="pring${j.progress == null ? " wait" : ""}${j.estimated ? " est" : ""}" viewBox="0 0 20 20" role="img" aria-label="${tip}"><title>${tip}</title><circle class="trk" cx="10" cy="10" r="8"/><circle class="bar" cx="10" cy="10" r="8" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${(RING_C * (1 - f)).toFixed(2)}"/></svg>`;
};
window.ivri?.apps.on("files", "progress", (p) => {
  const job = p && jobs.find((j) => j.id === p.job && j.state === "working");
  if (!job) return;
  job.progress = p.fraction; job.estimated = !!p.estimated;
  for (const el of document.querySelectorAll(".files .job.working[data-job]")) {
    if (el.dataset.job === String(job.id)) { const icon = el.querySelector(".ficon"); if (icon) icon.innerHTML = ringHtml(job); }
  }
});
const saveJobs = () => { try { localStorage.setItem("ivri.files.jobs", JSON.stringify(jobs.filter((j) => j.state === "done").slice(0, 12))); } catch {} };
saveJobs(); // drops failures older versions kept

const RECENT_TYPE = "application/x-ivri-path"; // drag payload for rows in Recent
let picked = null;   // { path, targets }
let files = { pinned: [], recent: [] }; // from the service: pinned and recent files
const FILE_ICON = (ext) => ({ pdf: "file-pdf", doc: "file-doc", docx: "file-doc", xls: "file-xls", xlsx: "file-xls", csv: "file-csv", ppt: "file-ppt", pptx: "file-ppt",
  png: "file-image", jpg: "file-image", jpeg: "file-image", webp: "file-image", gif: "file-image", svg: "file-svg", zip: "file-zip",
  mp3: "file-audio", wav: "file-audio", m4a: "file-audio", mp4: "file-video", mov: "file-video", mkv: "file-video", txt: "file-text", md: "file-text", html: "file-html" }[ext] || "file");
function ago(ms) {
  if (!ms) return "";
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}
let query = "";

// Steps chosen with shift-click: at most one conversion plus any actions
let caps = null; // from the service: which actions work on which formats, and what clashes
let plan = { conv: null, actions: [] };
const ACTIONS = [
  { id: "enhance", icon: "magic-wand", short: "Increase quality", title: "Increase quality and DPI" },
  { id: "shrink", icon: "arrows-in-simple", short: "Shrink size", title: "Shrink file size" },
  { id: "strip", icon: "eraser", short: "Strip metadata", title: "Strip metadata" },
];
const QUICK = {
  "docx:pdf": { key: "docx:pdf", from: "docx", to: "pdf", label: "DOCX to PDF" },
  "pdf:docx": { key: "pdf:docx", from: "pdf", to: "docx", label: "PDF to DOCX" },
  web: { key: "web", web: true, to: "pdf", label: "Web page to PDF" },
};
const normExt = (e) => SAME[e] || e;
// Strip metadata is a switch, on unless you turn it off: every conversion and
// step also strips metadata when the file type allows it
let stripOn = true;
try { stripOn = localStorage.getItem("ivri.files.strip") !== "0"; } catch {}
const titleOf = (id) => ACTIONS.find((a) => a.id === id).title;

// A small horizontal shake for something that can't be done
function shake(el) {
  if (!el) return;
  el.classList.remove("nope");
  void el.offsetWidth;
  el.classList.add("nope");
  if (!reduced) el.animate([
    { transform: "none" }, { transform: "translateX(-5px)" }, { transform: "translateX(5px)" },
    { transform: "translateX(-3px)" }, { transform: "translateX(3px)" }, { transform: "none" },
  ], { duration: 320, easing: "cubic-bezier(.36,.07,.19,.97)" });
  setTimeout(() => el.classList.remove("nope"), 700);
}

function mount(body, hooks) {
  body.classList.add("files");

  async function choose(filters) {
    hooks.beforeDialog();
    try { return await api().pick(filters); }
    finally { hooks.afterDialog(); }
  }

  // Short note under the search box (or the quick rows) explaining a refusal
  function say(where, text) {
    const note = body.querySelector(where);
    if (!note) return;
    note.textContent = text;
    note.classList.add("on");
    clearTimeout(note._t);
    note._t = setTimeout(() => note.classList.remove("on"), 2600);
  }

  const hasPlan = () => !!plan.conv || plan.actions.length > 0;
  const clearPlan = () => { plan = { conv: null, actions: [] }; };
  const finalExt = () => (plan.conv ? plan.conv.to : picked ? normExt(extOf(picked.path)) : null);
  const works = (a, ext) => !caps || caps.supports[a].includes(ext);
  const cantWork = (a, ext) => `${titleOf(a)} works on ${caps ? caps.worksOn[a] : "other files"}, not ${an(ext)}`;
  // The actions to run on a file that ends up as ext, with Strip metadata
  // added when the switch is on and that file type can take it
  const withStrip = (actions, ext) => (stripOn && ext && caps && caps.supports.strip.includes(ext) && !actions.includes("strip") ? [...actions, "strip"] : actions);
  const isSelected = (item) => item.type === "conv" ? plan.conv && plan.conv.key === item.conv.key : plan.actions.includes(item.id);

  // Why this item can't join the steps already chosen, or null if it can
  function clash(item) {
    if (item.type === "conv") {
      const c = plan.conv, n = item.conv;
      if (n.web && picked) return "Web page to PDF uses the page you're on, not the chosen file";
      if (n.from && picked) {
        const own = normExt(extOf(picked.path));
        if (own !== n.from && !(n.from === "docx" && own === "doc")) return `${baseName(picked.path)} isn't ${an(n.from)}`;
      }
      if (c && c.key !== n.key) {
        if (c.from && n.from && c.from === n.to && c.to === n.from) return `${c.label} and ${n.label} undo each other`;
        return "One conversion at a time";
      }
      for (const a of plan.actions) if (!works(a, n.to)) return cantWork(a, n.to);
      return null;
    }
    const a = item.id;
    for (const [x, y, why] of (caps ? caps.conflicts : [])) {
      if ((a === x && plan.actions.includes(y)) || (a === y && plan.actions.includes(x))) return why;
    }
    const fin = finalExt();
    if (fin && !works(a, fin)) return cantWork(a, fin);
    return null;
  }

  const noteFor = (el) => (el && el.closest(".any") ? ".fmt-note" : ".quick-note");

  // Shift-click: add to the steps, or take it back out
  function toggle(item, el) {
    if (isSelected(item)) {
      if (item.type === "conv") plan.conv = null; else plan.actions = plan.actions.filter((x) => x !== item.id);
      return render();
    }
    const why = clash(item);
    if (why) { shake(el); say(noteFor(el), why); return; }
    if (item.type === "conv") plan.conv = item.conv; else plan.actions.push(item.id);
    render();
  }

  // A plain click while steps are chosen: add this one too and run them all
  function addAndRun(item, el) {
    if (!isSelected(item)) {
      const why = clash(item);
      if (why) { shake(el); say(noteFor(el), why); return; }
      if (item.type === "conv") plan.conv = item.conv; else plan.actions.push(item.id);
    }
    runPlan();
  }

  function describe(p) {
    const order = caps ? caps.order : ACTIONS.map((a) => a.id);
    const parts = [];
    if (p.conv) parts.push(p.conv.label);
    for (const a of order) if (p.actions.includes(a)) parts.push(titleOf(a));
    return parts.map((t, i) => (i ? t[0].toLowerCase() + t.slice(1) : t)).join(", then ");
  }

  async function runPlan() {
    const order = caps ? caps.order : ACTIONS.map((a) => a.id);
    const p = { conv: plan.conv, actions: order.filter((a) => plan.actions.includes(a)) };
    const what = describe(p);
    clearPlan();
    render();
    if (p.conv && p.conv.web) return webPdf(body.querySelector("[data-web]"), p.actions);
    if (!p.conv && !p.actions.length) return;
    let file = picked && picked.path;
    if (!file) {
      const filters = p.conv && p.conv.from ? [{ name: p.conv.from.toUpperCase(), extensions: p.conv.from === "docx" ? ["docx", "doc"] : [p.conv.from] }] : [];
      file = await choose(filters);
      if (!file) return;
      if (p.conv && sameType(file, p.conv.to)) {
        shake(body.querySelector(`[data-quick="${p.conv.key}"]`));
        say(".quick-note", `${baseName(file)} is already ${an(p.conv.to)}`);
        return;
      }
    }
    const fin = p.conv ? p.conv.to : normExt(extOf(file));
    runProcess(file, { to: p.conv ? p.conv.to : null, actions: withStrip(p.actions, fin), quiet: ["strip"] }, what);
  }

  // A failed job shows its reason for a moment, then leaves the list
  function failJob(job, error) {
    Object.assign(job, { state: "failed", error });
    setTimeout(() => { jobs = jobs.filter((j) => j !== job); render(); }, FAIL_MS);
  }

  async function runProcess(file, pl, what) {
    const job = { id: Date.now() + Math.random(), input: file, ext: pl.to || normExt(extOf(file)), what, state: "working" };
    jobs.unshift(job);
    render();
    const r = await api().process(file, pl, job.id);
    if (r.ok && r.unchanged) {
      // Nothing to improve: a short note, not a failure in the list
      jobs = jobs.filter((j) => j !== job);
      render();
      say(picked ? ".fmt-note" : ".quick-note", `${baseName(file)}: ${r.notes[0]}`);
      return;
    }
    if (r.ok) Object.assign(job, { state: "done", out: r.out, via: r.via || [], notes: r.notes || [] });
    else failJob(job, r.error);
    saveJobs();
    await loadFiles();
    render();
    if (r.ok && r.notes && r.notes.length) say(picked ? ".fmt-note" : ".quick-note", r.notes[0]);
  }

  // Increase quality, Shrink size, Strip metadata (twice: on their own, and for a chosen file)
  function tidyButtons() {
    const fin = finalExt();
    return `<div class="tidy">${ACTIONS.map((a) => {
      const sel = a.id === "strip" ? stripOn : plan.actions.includes(a.id), off = fin && !works(a.id, fin);
      const title = a.id === "strip" ? (stripOn ? "Strip metadata is on for everything you convert. Click to turn it off" : "Strip metadata is off. Click to turn it on") : a.title;
      return `<button class="tbtn${sel ? " sel" : ""}${off ? " off" : ""}" data-act="${a.id}" title="${title}" ${a.id === "strip" ? `aria-pressed="${stripOn}"` : ""}><i class="ph-light ph-${a.icon}"></i><span>${a.short}</span></button>`;
    }).join("")}</div>`;
  }

  function planBar() {
    if (!hasPlan()) return "";
    const n = (plan.conv ? 1 : 0) + plan.actions.length;
    return `<div class="planbar"><div class="txt"><div class="nm">${n} ${n === 1 ? "step" : "steps"}</div><div class="sc" title="${esc(describe(plan))}">${esc(describe(plan))}</div></div>
      <button class="ibtn" data-plan-clear aria-label="Clear steps" title="Clear"><i class="ph-light ph-x"></i></button>
      <button class="run-btn" data-plan-run>Run</button></div>`;
  }

  async function run(file, ext) {
    if (withStrip([], ext).length) return runProcess(file, { to: ext, actions: ["strip"], quiet: ["strip"] });
    const job = { id: Date.now() + Math.random(), input: file, ext, state: "working" };
    jobs.unshift(job);
    render();
    const r = await api().convert(file, ext, job.id);
    if (r.ok) Object.assign(job, { state: "done", out: r.out, via: r.via || [] });
    else failJob(job, r.error);
    saveJobs();
    await loadFiles();
    render();
  }

  async function quick(row, fromExt, toExt) {
    const file = await choose([{ name: fromExt.toUpperCase(), extensions: fromExt === "docx" ? ["docx", "doc"] : [fromExt] }]);
    if (!file) return;
    if (sameType(file, toExt)) {
      shake(body.querySelector(`[data-quick="${fromExt}:${toExt}"]`) || row);
      say(".quick-note", `${baseName(file)} is already ${an(toExt)}`);
      return;
    }
    run(file, toExt);
  }

  async function pickAny(file) {
    if (!file) file = await choose([]);
    if (!file) return;
    picked = { path: file, targets: await api().targets(file) };
    query = "";
    clearPlan();
    render();
    body.querySelector(".fmt-search input")?.focus();
  }

  function pickFormat(btn, shift) {
    const t = picked.targets.find((x) => x.ext === btn.dataset.ext);
    if (!t) return;
    const item = { type: "conv", conv: { key: `fmt:${t.ext}`, to: t.ext, label: `To ${t.ext.toUpperCase()}` } };
    const can = t.status === "ok" || t.status === "same";
    if (can && shift) return toggle(item, btn);
    if (can && hasPlan()) return addAndRun(item, btn);
    if (can) return run(picked.path, t.ext);
    shake(btn);
    say(".fmt-note", t.status === "same"
      ? `It's already ${an(t.ext)}`
      : `Can't make ${an(t.ext)} from ${an(extOf(picked.path))}`);
  }

  function formatList() {
    const q = query.trim().toLowerCase();
    // Formats this file can actually become, its own format first (a copy in
    // the same format, handy with Strip metadata or Shrink size)
    const possible = [...picked.targets.filter((t) => t.status === "same").map((t) => ({ ...t, group: "Same format", via: [] })), ...picked.targets.filter((t) => t.status === "ok")];
    if (!possible.length) return `<p class="empty">.${esc(extOf(picked.path))} files can't be converted here yet</p>`;
    const hits = possible.filter((t) => !q || t.ext.includes(q) || t.label.toLowerCase().includes(q) || t.group.toLowerCase().includes(q));
    if (!hits.length) return `<p class="empty">No format matches "${esc(query)}"</p>`;
    let html = "", group = "";
    for (const t of hits) {
      if (t.group !== group) { group = t.group; html += `<div class="fmt-group"><i class="ph-light ph-${GROUP_ICON[group] || "file"}"></i>${group}</div>`; }
      const note = t.status === "same" ? "a copy, same format" : t.via.length ? `via ${t.via.map((v) => v.toUpperCase()).join(", ")}` : "";
      const sel = plan.conv && plan.conv.key === `fmt:${t.ext}`;
      html += `<button class="fmt ok${sel ? " sel" : ""}" data-ext="${t.ext}"><b>${t.ext.toUpperCase()}</b><span>${esc(t.label)}</span>${note ? `<em>${note}</em>` : ""}</button>`;
    }
    return html;
  }

  function bindFormats() {
    body.querySelectorAll(".fmt").forEach((b) => b.onclick = (e) => pickFormat(b, e.shiftKey));
  }

  // Web page to PDF: the tab you're on in Chrome or Edge, saved to Downloads
  async function webPdf(row, actions = []) {
    const job = { id: Date.now() + Math.random(), input: "Web page", ext: "pdf", state: "working", web: true };
    jobs.unshift(job);
    render();
    // Only with other steps: on its own it would leave a second copy of the page
    if (actions.length) actions = withStrip(actions, "pdf");
    const r = await api().webToPdf(job.id);
    if (r.ok) jobs = jobs.filter((j) => j !== job);
    else failJob(job, r.error);
    saveJobs();
    await loadFiles();
    render();
    if (!r.ok) { shake(body.querySelector("[data-web]") || row); say(".quick-note", r.error); }
    else if (actions.length) runProcess(r.out, { actions, quiet: ["strip"] }, describe({ conv: null, actions }));
    else say(".quick-note", r.note || `Saved ${baseName(r.out)} to Downloads`);
  }

  async function loadFiles() {
    try { files = await api().recent(40); } catch { files = { pinned: [], recent: [] }; }
  }

  function fileRow(f) {
    const sc = f.from === "converted" ? `Converted ${ago(f.at)}` : f.from === "downloads" ? `Downloaded ${ago(f.at)}` : f.from === "pinned" ? "Pinned" : `Opened ${ago(f.at)}`;
    const pin = f.pinned ? `<i class="ph ph-push-pin"></i>` : `<i class="ph-light ph-push-pin"></i>`;
    return `<div class="row file${f.pinned ? " pinned" : ""}" role="button" tabindex="0" draggable="true" data-view="${esc(f.path)}" title="${esc(f.path)}">
      <i class="ph-light ph-dots-six-vertical grip"></i><div class="ficon"><i class="ph-light ph-${FILE_ICON(f.ext)}"></i></div>
      <div class="txt"><div class="nm">${esc(f.name)}</div><div class="sc">${esc(sc)}</div></div>
      <div class="acts"><button class="ibtn pin-btn${f.pinned ? " on" : ""}" data-pin="${esc(f.path)}" data-on="${f.pinned ? 1 : 0}" aria-label="${f.pinned ? "Unpin" : "Pin"}" title="${f.pinned ? "Unpin" : "Pin for quick access"}">${pin}</button><button class="ibtn" data-reveal="${esc(f.path)}" aria-label="Show in folder" title="Show in folder"><i class="ph-light ph-folder-open"></i></button></div></div>`;
  }

  function jobRow(j) {
    const name = esc(baseName(j.out || j.input));
    const icon = j.state === "done" && !j.note ? "check-circle" : "warning-circle";
    const sc = j.state === "working" ? (j.what ? `${j.what}` : `Converting to ${j.ext.toUpperCase()}`)
      : j.state === "done" ? (j.note ? esc(j.note) : CHROME_CAN_SHOW.has(extOf(j.out)) ? "Click to open in Chrome" : "Click to open")
      : esc(j.error || "Conversion failed");
    const acts = j.state === "done"
      ? `<div class="acts"><button class="ibtn" data-reveal="${esc(j.out)}" aria-label="Show in folder" title="Show in folder"><i class="ph-light ph-folder-open"></i></button></div>`
      : "";
    // Finished files can be clicked to open, or dragged up into "Any file" to convert again
    const attrs = j.state === "done" ? ` role="button" tabindex="0" draggable="true" data-view="${esc(j.out)}" title="Drag up to convert this file again"` : "";
    const mark = j.state === "working" ? ringHtml(j) : `<i class="ph-light ph-${icon}"></i>`;
    return `<div class="row job ${j.state}"${attrs}${j.state === "working" ? ` data-job="${j.id}"` : ""}${j.read && j.state === "working" ? " data-reading" : ""}>${j.state === "done" ? `<i class="ph-light ph-dots-six-vertical grip"></i>` : ""}<div class="ficon">${mark}</div><div class="txt"><div class="nm">${name}</div><div class="sc" title="${sc}">${sc}</div></div>${acts}</div>`;
  }

  async function view(row) {
    const r = await api().view(row.dataset.view);
    if (!r.ok) { shake(row); row.querySelector(".sc").textContent = "That file is gone or can't be opened"; }
  }

  // ---------- PDF tools (Stirling-PDF) ----------
  // Merge, split, compress, OCR, rotate, to Word, to images, remove pages and
  // repair. A tool works on the PDF chosen under "Any file", or asks for one
  // (Merge asks for the others to add). Split and Remove pages ask which
  // pages first. Results land next to the original and show in the list.
  let pdfList = [];
  let pdfAsk = null; // { tool, files } while the pages box is showing
  let pdfWarmed = false;
  const pdfPicked = () => (picked && extOf(picked.path) === "pdf" ? picked.path : null);

  function pdfHtml() {
    if (!pdfList.length) return "";
    const ask = pdfAsk && pdfList.find((t) => t.id === pdfAsk.tool);
    return `<div class="section">PDF tools</div>
      <div class="tidy pdf-tools">${pdfList.map((t) => `<button class="tbtn${pdfAsk && pdfAsk.tool === t.id ? " sel" : ""}" data-pdf="${t.id}" title="${esc(t.title)}"><i class="ph-light ph-${t.icon}"></i><span>${esc(t.label)}</span></button>`).join("")}</div>
      ${ask ? `<div class="pdf-ask"><label class="field"><i class="ph-light ph-hash"></i><input data-pdf-pages placeholder="${ask.optional ? "Split after pages, or Enter for every page" : "Pages, like 2, 4-6"}" spellcheck="false" autocomplete="off"></label><button class="run-btn" data-pdf-go>Run</button></div>` : ""}
      <div class="pdf-hint">${pdfPicked() ? `Works on ${esc(baseName(pdfPicked()))}` : "Asks for a PDF, or uses the one chosen below"}</div>
      <div class="note pdf-note" aria-live="polite"></div>`;
  }

  async function pdfChoose(multi) {
    hooks.beforeDialog();
    try { return (await window.ivri.apps.call("files", "pdfPick", !!multi)) || []; }
    finally { hooks.afterDialog(); }
  }

  async function pdfStart(id, btn) {
    const tool = pdfList.find((t) => t.id === id);
    if (!tool) return;
    if (pdfAsk && pdfAsk.tool === id) { pdfAsk = null; return render(); }
    let files = pdfPicked() ? [pdfPicked()] : [];
    if (tool.multi) {
      const more = await pdfChoose(true);
      if (!more.length) return;
      files = [...files, ...more.filter((f) => !files.includes(f))];
      if (files.length < 2) { shake(btn); say(".pdf-note", "Pick two or more PDFs to merge"); return; }
    } else if (!files.length) {
      files = (await pdfChoose(false)).slice(0, 1);
      if (!files.length) return;
    }
    if (tool.ask) {
      pdfAsk = { tool: id, files };
      render();
      body.querySelector("[data-pdf-pages]")?.focus();
      return;
    }
    pdfRun(tool, files, {});
  }

  async function pdfRun(tool, files, opts) {
    pdfAsk = null;
    const job = { id: Date.now() + Math.random(), input: files[0], ext: "pdf", what: `${tool.label} with Stirling-PDF`, state: "working" };
    jobs.unshift(job);
    render();
    const r = await window.ivri.apps.call("files", "pdfRun", tool.id, files, opts).catch((err) => ({ ok: false, error: err.message }));
    // Pages missing from the result stay on its row, not just in the 2.6s note
    if (r.ok) Object.assign(job, { state: "done", out: r.out, via: [] }, r.warning ? { note: r.warning } : {});
    else failJob(job, r.error);
    saveJobs();
    await loadFiles();
    render();
    if (r.ok && (r.warning || r.note)) say(".pdf-note", r.warning || r.note);
  }

  function bindPdf() {
    body.querySelectorAll("[data-pdf]").forEach((b) => b.onclick = () => {
      // The first press starts Stirling while the file picker is open
      if (!pdfWarmed) { pdfWarmed = true; window.ivri.apps.call("files", "pdfWarm").catch(() => {}); }
      pdfStart(b.dataset.pdf, b);
    });
    const input = body.querySelector("[data-pdf-pages]");
    const go = () => {
      const tool = pdfList.find((t) => t.id === (pdfAsk && pdfAsk.tool));
      if (!tool) return;
      const pages = input.value.trim();
      if (!pages && !tool.optional) { shake(input.closest(".field")); say(".pdf-note", "List the pages first"); return; }
      pdfRun(tool, pdfAsk.files, pages ? { pages } : {});
    };
    if (input) input.onkeydown = (e) => {
      if (e.key === "Enter") go();
      if (e.key === "Escape") { e.stopPropagation(); pdfAsk = null; render(); }
    };
    body.querySelector("[data-pdf-go]")?.addEventListener("click", go);
  }

  function render() {
    const any = picked
      ? `<div class="picked"><div class="ficon"><i class="ph-light ph-file"></i></div><div class="txt"><div class="nm">${esc(baseName(picked.path))}</div><div class="sc">Pick a format</div></div><button class="ibtn" data-clear aria-label="Choose another file"><i class="ph-light ph-x"></i></button></div>
         ${tidyButtons()}
         <label class="field fmt-search"><i class="ph-light ph-magnifying-glass"></i><input placeholder="Search formats" value="${esc(query)}"></label>
         <div class="note fmt-note" aria-live="polite"></div>
         <div class="fmt-list">${formatList()}</div>`
      : `<button class="drop" data-any><div><i class="ph-light ph-arrow-down"></i>Drop a file or click to choose<span>Then pick any format it can become</span></div></button>`;
    body.innerHTML = `
      <div class="quick">
        <button class="qrow${plan.conv && plan.conv.key === "docx:pdf" ? " sel" : ""}" data-quick="docx:pdf"><i class="ph-light ph-file-doc"></i><span class="nm">DOCX to PDF</span><i class="ph-light ph-arrow-right go"></i></button>
        <button class="qrow${plan.conv && plan.conv.key === "pdf:docx" ? " sel" : ""}" data-quick="pdf:docx"><i class="ph-light ph-file-pdf"></i><span class="nm">PDF to DOCX</span><i class="ph-light ph-arrow-right go"></i></button>
        <button class="qrow${plan.conv && plan.conv.key === "web" ? " sel" : ""}" data-web title="Saves the page you're on in Chrome or Edge to Downloads"><i class="ph-light ph-globe-simple"></i><span class="nm">Web page to PDF</span><i class="ph-light ph-arrow-right go"></i></button>
        ${picked ? "" : tidyButtons()}
        <div class="hint">Shift-click to combine steps</div>
        <div class="note quick-note" aria-live="polite"></div>
        ${planBar()}
      </div>
      ${pdfHtml()}
      <div class="section">Any file</div>
      <div class="any">${any}</div>
      <div class="jobs">
        ${jobs.filter((j) => j.state !== "done").slice(0, 3).map(jobRow).join("")}
        ${picked ? "" : `${files.pinned.length ? `<div class="section">Pinned</div>${files.pinned.map(fileRow).join("")}` : ""}
        <div class="section">Recent</div>
        ${files.recent.length ? files.recent.map(fileRow).join("") : `<p class="empty">Downloads and files you open show up here</p>`}`}
      </div>`;

    body.querySelectorAll("[data-quick]").forEach((b) => b.onclick = (e) => {
      const item = { type: "conv", conv: QUICK[b.dataset.quick] };
      if (e.shiftKey) return toggle(item, b);
      if (hasPlan()) return addAndRun(item, b);
      const [a, z] = b.dataset.quick.split(":"); quick(b, a, z);
    });
    body.querySelector("[data-web]").onclick = (e) => {
      const b = e.currentTarget, item = { type: "conv", conv: QUICK.web };
      if (e.shiftKey) return toggle(item, b);
      if (hasPlan()) return addAndRun(item, b);
      webPdf(b);
    };
    body.querySelectorAll("[data-act]").forEach((b) => b.onclick = (e) => {
      if (b.dataset.act === "strip") {
        stripOn = !stripOn;
        try { localStorage.setItem("ivri.files.strip", stripOn ? "1" : "0"); } catch {}
        render();
        say(noteFor(b), stripOn ? "Metadata will be stripped from everything you convert" : "Metadata will be kept");
        return;
      }
      const item = { type: "action", id: b.dataset.act };
      if (e.shiftKey) return toggle(item, b);
      addAndRun(item, b); // on its own this is a one-step list
    });
    body.querySelector("[data-plan-run]")?.addEventListener("click", runPlan);
    body.querySelector("[data-plan-clear]")?.addEventListener("click", () => { clearPlan(); render(); });
    body.querySelectorAll("[data-pin]").forEach((b) => b.onclick = async (e) => {
      e.stopPropagation();
      await api().pin(b.dataset.pin, b.dataset.on !== "1");
      await loadFiles();
      render();
    });
    body.querySelector("[data-any]")?.addEventListener("click", () => pickAny());
    body.querySelector("[data-clear]")?.addEventListener("click", () => { picked = null; clearPlan(); render(); });
    bindFormats();
    body.querySelectorAll("[data-view]").forEach((row) => {
      row.onclick = (e) => { if (!e.target.closest("[data-reveal], [data-pin]")) view(row); };
      row.onkeydown = (e) => { if (e.key === "Enter") view(row); };
      row.ondragstart = (e) => {
        e.dataTransfer.setData(RECENT_TYPE, row.dataset.view);
        e.dataTransfer.effectAllowed = "copy";
        body.classList.add("dragging", "from-recent");
      };
      row.ondragend = () => body.classList.remove("dragging", "from-recent");
    });
    body.querySelectorAll("[data-reveal]").forEach((b) => b.onclick = (e) => { e.stopPropagation(); api().reveal(b.dataset.reveal); });
    bindPdf();
    const input = body.querySelector(".fmt-search input");
    if (input) {
      input.oninput = () => {
        query = input.value;
        body.querySelector(".fmt-list").innerHTML = formatList();
        bindFormats();
      };
      // Enter converts to the top match that's possible
      input.onkeydown = (e) => {
        if (e.key !== "Enter") return;
        const first = body.querySelector(".fmt.ok") || body.querySelector(".fmt");
        if (first) pickFormat(first, e.shiftKey);
      };
    }
  }

  // Drop a file (from Explorer, or a finished one from Recent) anywhere above
  // Recent to start the "any file" flow with it
  const overTarget = (e) => !e.target.closest(".jobs");
  body.ondragover = (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = overTarget(e) ? "copy" : "none";
    body.classList.add("dragging");
    body.classList.toggle("drop-here", overTarget(e));
  };
  body.ondragleave = (e) => { if (!body.contains(e.relatedTarget)) body.classList.remove("dragging", "drop-here"); };
  body.ondrop = (e) => {
    e.preventDefault();
    body.classList.remove("dragging", "drop-here", "from-recent");
    if (!overTarget(e)) return;
    const fromRecent = e.dataTransfer.getData(RECENT_TYPE);
    if (fromRecent) return pickAny(fromRecent);
    const f = e.dataTransfer.files[0];
    if (f) pickAny(api().pathFor(f));
  };

  render();
  loadFiles().then(render);
  api().capabilities().then((c) => { caps = c; render(); }).catch(() => {});
  window.ivri.apps.call("files", "pdfTools").then((t) => { pdfList = t || []; render(); }).catch(() => {});
  const handle = {
    pickAny, run, runPlan,
    plan: () => JSON.parse(JSON.stringify(plan)),
    press: (sel, shift = false) => { const b = body.querySelector(sel); if (b) b.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: shift })); },
    search: (q) => { const i = body.querySelector(".fmt-search input"); if (i) { i.value = q; i.oninput(); } },
    click: (ext) => { const b = body.querySelector(`.fmt[data-ext="${ext}"]`); if (b) pickFormat(b); },
  };
  window.FilesPanel.current = handle;
  return handle;
}

window.FilesPanel = { mount, current: null };

window.IvriApps.define("files", {
  mount(body, ctx) {
    return mount(body, { beforeDialog: ctx.beforeDialog, afterDialog: ctx.afterDialog, on: ctx.on });
  },
  unmount(h) { h?.off?.(); window.FilesPanel.current = null; },
});
})();
