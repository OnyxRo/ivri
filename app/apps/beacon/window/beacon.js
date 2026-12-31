// Beacon Hill Data window. Five tabs over the MA political database, a list
// on the left and the selected item on the right. Every query goes through
// window.beacon.q (a worker thread in the main process).
"use strict";

const api = window.beacon;
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fdate = (iso) => {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return m ? `${MON[m - 1]} ${d}, ${y}` : String(iso);
};
// "222" is a room in the State House; anything with letters stays as written
const room = (loc) => (!loc ? "" : /^[A-Z]?-?\d+[A-Z]?$/i.test(String(loc).trim()) ? `Room ${String(loc).trim()}, State House` : String(loc));
const ftime = (t) => (t && /T\d\d:\d\d/.test(t) ? new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "");
const fmonth = (ym) => { const [y, m] = ym.split("-").map(Number); return `${MON[m - 1]} ${String(y).slice(2)}`; };
const money = (n) => (n == null ? "" : "$" + Math.round(n).toLocaleString());
const kmoney = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n || 0)}`);
const partyCode = (p) => (/^Dem/i.test(p || "") ? "D" : /^Rep/i.test(p || "") ? "R" : "I");
const partyDot = (p) => `<span class="party ${partyCode(p)}" title="${esc(p || "Unenrolled")}"></span>`;
const loading = (msg = "Loading") => `<div class="loading"><span class="spin"></span>${esc(msg)}</div>`;
const today = new Date().toISOString().slice(0, 10);
const debounce = (fn, ms = 220) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const STAGE_ORDER = ["filed", "committee", "hearing", "reported", "first", "second", "enacted", "law"];
const STOPPED = ["study", "draft", "unfavorable", "withdrawn", "vetoed"];
const SHORT = {
  filed: "Filed", committee: "In committee", hearing: "Heard", reported: "Reported out", first: "Passed one branch",
  second: "Passed both", enacted: "Governor's desk", law: "Law", study: "Study order", draft: "New draft",
  unfavorable: "Unfavorable", withdrawn: "Withdrawn", vetoed: "Vetoed",
};
const pill = (stage, label) => (stage ? `<span class="pill s-${esc(stage)}">${esc(label || SHORT[stage] || stage)}</span>` : "");
const ALL_STAGES = [...STAGE_ORDER, ...STOPPED];
const PARTIES = [["D", "Democrats"], ["R", "Republicans"], ["O", "Other party"], ["N", "Not a legislator"]];
const toggle = (arr, v) => { const i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); else arr.push(v); return arr; };

// ---------- Multi-select pieces ----------
// A dropdown with a search box and a checkbox per option. selected is an
// array the picker edits in place; onChange runs after every change.
function picker(id) {
  return `<div class="pick" id="${id}"><button class="pick-btn" type="button"><span class="pick-sum"></span><i class="ph-light ph-caret-down"></i></button>
    <div class="pick-pop" hidden><label class="field"><i class="ph-light ph-magnifying-glass"></i><input placeholder="Filter"></label>
    <div class="pick-list"></div><div class="pick-foot"><span class="pick-n"></span><button class="btn" data-clear type="button">Clear</button></div></div></div>`;
}
function wirePicker(id, { allLabel, noun, options: opts, selected, onChange }) {
  const root = $(`#${id}`);
  if (!root) return;
  // options may be a function, for lists that finish loading after the first draw
  let options = [];
  const refresh = () => { options = typeof opts === "function" ? opts() : opts; };
  refresh();
  const pop = $(".pick-pop", root), list = $(".pick-list", root), input = $("input", pop);
  const sum = () => {
    const n = selected.length;
    $(".pick-sum", root).textContent = !n ? allLabel : n === 1 ? (options.find((o) => o[0] === selected[0])?.[1] || selected[0]) : `${n} ${noun}`;
    root.classList.toggle("on", n > 0);
    $(".pick-n", root).textContent = n ? `${n} picked` : "Pick as many as you like";
  };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    list.innerHTML = options.filter(([, l]) => !q || l.toLowerCase().includes(q)).map(([v, l, extra]) => `
      <label class="pick-opt"><input type="checkbox" value="${esc(v)}" ${selected.includes(v) ? "checked" : ""}><span>${esc(l)}</span>${extra ? `<span class="sub">${esc(extra)}</span>` : ""}</label>`).join("") || `<div class="d-sub" style="padding:8px">No match</div>`;
  };
  $(".pick-btn", root).onclick = () => {
    const open = pop.hidden;
    document.querySelectorAll(".pick-pop").forEach((p) => { p.hidden = true; });
    pop.hidden = !open;
    if (open) { refresh(); input.value = ""; draw(); input.focus(); }
  };
  input.oninput = draw;
  list.onchange = (e) => { const v = e.target.value; toggle(selected, v); sum(); onChange(); };
  $("[data-clear]", pop).onclick = () => { selected.length = 0; draw(); sum(); onChange(); };
  sum();
}
document.addEventListener("mousedown", (e) => {
  if (!e.target.closest(".pick")) document.querySelectorAll(".pick-pop").forEach((p) => { p.hidden = true; });
});

// Buttons that each switch on and off; none on means no filter
const multiSeg = (id, opts, selected, anyLabel) => `<div class="seg multi" id="${id}"><button data-v="" class="${selected.length ? "" : "on"}">${esc(anyLabel)}</button>${opts.map(([v, l]) => `<button data-v="${esc(v)}" class="${selected.includes(v) ? "on" : ""}">${esc(l)}</button>`).join("")}</div>`;
function wireMultiSeg(id, selected, onChange) {
  $(`#${id}`).onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (!b.dataset.v) selected.length = 0; else toggle(selected, b.dataset.v);
    $(`#${id}`).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.v ? selected.includes(x.dataset.v) : !selected.length));
    onChange();
  };
}

// Removable chips for what a picker holds
const pickedChips = (kind, values, nameOf) => values.map((v) => `<span class="chip">${esc(nameOf(v))}<button data-unpick="${kind}:${esc(v)}" title="Remove"><i class="ph-light ph-x"></i></button></span>`).join("");
const committeeName = (code) => (S.committees || []).find((c) => c.code === code)?.full_name || code;
const committeeOptions = () => (S.committees || []).map((c) => [c.code, c.full_name, c.branch]);

const S = {
  tab: "bills",
  overview: null,
  tracked: {},
  committees: null,
  history: [], // detail stack for Back
  current: null,
  // preset is "active", "stopped" or "all" for a whole group; null means the
  // stages list holds the labels picked one by one.
  bills: { q: "", branch: "", preset: "active", stages: [], committees: [], parties: [], since: "", sponsor: "", sponsorName: "", sponsorRole: "", type: "law", sort: "recent", trackedOnly: false, limit: 60 },
  people: { mode: "committees", q: "", branch: "", parties: [], cBranches: [], cStages: [], cHearing: false, cPending: false, cSort: "name" },
  hearings: { when: "upcoming", committees: [], q: "", mine: false },
  ocpf: { mode: "stats", q: "", year: "", st: blankStats(), metric: "amount", show: {} },
  rollcalls: { q: "", branch: "" },
};

const listEl = $("#list");
const detailEl = $("#detail");

// ---------- Compact top ----------
// The header and tab bar shrink to one slim bar for more room. Applies to
// every tab and is remembered per viewer (this window and Home's Beacon page
// share the same file origin, so both read it)
const COMPACT_KEY = "beacon.compactTop";
function setCompact(on, save = true) {
  document.body.classList.toggle("compact", on);
  const b = $("#toptoggle");
  if (b) {
    b.title = on ? "Show the full top bar" : "Shrink the top bar";
    b.innerHTML = `<i class="ph-light ${on ? "ph-caret-down" : "ph-caret-up"}"></i>`;
  }
  if (save) { try { localStorage.setItem(COMPACT_KEY, on ? "1" : "0"); } catch {} }
  window.dispatchEvent(new Event("resize")); // the network canvas and charts refit
}
(() => {
  let on = false;
  try { on = localStorage.getItem(COMPACT_KEY) === "1"; } catch {}
  setCompact(on, false);
  $("#toptoggle")?.addEventListener("click", () => setCompact(!document.body.classList.contains("compact")));
})();

// ---------- Boot ----------
async function boot() {
  if (await window.needData()) return; // no data here yet: that page takes over, then reloads this one
  listEl.innerHTML = loading("Opening the database. The first open takes a few seconds");
  detailEl.innerHTML = blank("scroll", "Pick a bill to see where it is on the way to becoming law");
  try {
    [S.overview, S.tracked] = await Promise.all([api.q("overview"), api.tracked(), loadMine()]);
  } catch (err) {
    listEl.innerHTML = `<div class="err">Could not open the Massachusetts database: ${esc(err.message)}.<br>Build it with app/servers/datasette/ma-politics/load.py</div>`;
    return;
  }
  const o = S.overview;
  $("#court").textContent = `${o.session.court}th General Court`;
  if (o.loadedAt) $("#fresh").textContent = `Data from ${fdate(o.loadedAt)}`;
  api.q("committees").then((c) => { S.committees = c; });
  for (const el of [listEl, detailEl, $("#gresults"), $("#board")]) faceWatch.observe(el, { childList: true, subtree: true });
  // A public data tab may already be open (reopened where you left off). With
  // your reps picked, Beacon opens on them; otherwise on Bills.
  if (!window.Atlas?.current()) showTab(hasMine() ? "mine" : "bills");
  booted();
}

// Opened from elsewhere at a tab or a page ({ tab } or { kind, id }), for
// example by Home's tour. Waits until the database is open.
let booted;
const ready = new Promise((r) => { booted = r; });
api.onGoto?.(async (t) => {
  await ready;
  if (t && t.kind) open(t.kind, String(t.id));
  else if (t && t.tab) showTab(t.tab);
});

function blank(icon, text) {
  return `<div class="blank"><div><i class="ph-light ph-${icon}"></i>${esc(text)}</div></div>`;
}

// ---------- Tabs ----------
const TAB_OF = { bill: "bills", committee: "people", member: "people", hearing: "hearings", filer: "ocpf", rollcall: "rollcalls", stats: "ocpf", donor: "ocpf", employer: "ocpf" };
const BLANKS = {
  mine: ["star", "Pick your representative and senator on the left"],
  bills: ["scroll", "Pick a bill to see where it is on the way to becoming law"],
  people: ["users-three", "Pick a committee or a member"],
  hearings: ["calendar-dots", "Pick a hearing to see the bills on its agenda"],
  ocpf: ["currency-circle-dollar", "Pick a campaign committee to see who gives and where it goes"],
  rollcalls: ["check-square-offset", "Pick a roll call to see how each member voted"],
  network: ["graph", "Building the map"],
};

document.getElementById("tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (b) showTab(b.dataset.tab);
});

function showTab(tab, keepDetail = false) {
  if (S.tab === "network" && tab !== "network" && NET.graph) { NET.resize?.disconnect(); try { NET.graph._destructor(); } catch {} NET.graph = null; NET.sel = null; NET.selSet = null; NET.focusCluster = null; $("#tip").hidden = true; }
  S.tab = tab;
  window.Atlas?.leave(); // back from a public data tab
  document.querySelector("main.split").classList.toggle("net", tab === "network");
  document.querySelector("main.split").classList.toggle("wide", tab === "ocpf" && S.ocpf.mode === "stats");
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  if (!keepDetail) {
    S.history = []; S.current = null;
    detailEl.innerHTML = blank(...BLANKS[tab]);
  }
  ({ mine: renderMyReps, bills: renderBills, people: renderPeople, hearings: renderHearings, ocpf: renderOcpf, rollcalls: renderRollCalls, network: renderNetwork })[tab]();
}

// Links anywhere: data-go="kind:id"
document.addEventListener("click", (e) => {
  const star = e.target.closest("[data-star]");
  if (star) { e.stopPropagation(); toggleTrack(star.dataset.star); return; }
  const copy = e.target.closest("[data-copy]");
  if (copy) { e.preventDefault(); e.stopPropagation(); copyText(copy.dataset.copy, copy.dataset.copyLabel); return; }
  const cal = e.target.closest("[data-hcal]");
  if (cal) { e.preventDefault(); e.stopPropagation(); hearingAction(cal.dataset.hcal, cal.dataset.how || "google"); return; }
  const ext = e.target.closest("[data-ext]");
  if (ext) { e.preventDefault(); api.external(ext.dataset.ext); return; }
  const go = e.target.closest("[data-go]");
  if (go) {
    e.preventDefault();
    const i = go.dataset.go.indexOf(":");
    open(go.dataset.go.slice(0, i), go.dataset.go.slice(i + 1));
    $("#gresults").hidden = true;
  }
});

function open(kind, id, { push = true } = {}) {
  // Members opened from My reps stay in that tab
  const tab = kind === "member" && S.tab === "mine" ? "mine" : TAB_OF[kind];
  if (push && S.current && !(S.current.kind === kind && S.current.id === id)) S.history.push(S.current);
  S.current = { kind, id };
  $("#tip").hidden = true;
  if (tab !== S.tab) showTab(tab, true);
  markSelected();
  const fn = { bill: billDetail, committee: committeeDetail, member: memberDetail, hearing: hearingDetail, filer: filerDetail, rollcall: rollCallDetail, stats: statsDetail, donor: donorDetail, employer: employerDetail }[kind];
  detailEl.scrollTop = 0;
  fn(id);
}

function backLink() {
  const prev = S.history[S.history.length - 1];
  return prev ? `<button class="back" id="back"><i class="ph-light ph-arrow-left"></i>Back</button>` : "";
}
detailEl.addEventListener("click", (e) => {
  if (!e.target.closest("#back")) return;
  const prev = S.history.pop();
  if (prev) open(prev.kind, prev.id, { push: false });
});

function markSelected() {
  const key = S.current ? `${S.current.kind}:${S.current.id}` : "";
  listEl.querySelectorAll("[data-go]").forEach((r) => r.classList.toggle("sel", r.dataset.go === key));
}

async function load(el, fn, msg) {
  el.innerHTML = loading(msg);
  try { return await fn(); } catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return null; }
}

// ---------- Global search ----------
const gq = $("#gq"), gres = $("#gresults");
let gToken = 0;
gq.addEventListener("input", debounce(async () => {
  const q = gq.value.trim();
  if (q.length < 2) { gres.hidden = true; return; }
  const token = ++gToken;
  const [r, towns] = await Promise.all([api.q("search", { q }).catch(() => null),
    window.atlasHost ? window.atlasHost.q("districts.townReps", { q }).catch(() => []) : []]);
  if (!r || token !== gToken) return;
  const parts = [];
  const sec = (title, items) => { if (items.length) parts.push(`<h6>${title}</h6>` + items.join("")); };
  sec("Bills", r.bills.map((b) => `<button data-go="bill:${esc(b.id)}"><b>${esc(b.number)}</b><span>${esc(b.title)}</span>${pill(b.stage)}</button>`));
  // A town name: who represents it in the House and Senate
  sec("Who represents this town", (towns || []).filter((t) => t.member).map((t) => `<button class="withface" data-go="member:${esc(t.member)}">${faceHTML(t.member, t.rep, 30)}<b>${esc(t.rep)}</b><span class="d-sub">${esc(t.town)}${t.whole === false ? " (part)" : ""} · ${t.chamber === "house" ? "Rep." : "Sen."}, ${esc(t.district)}</span>${mineBadge(t.member)}</button>`));
  sec("Members", r.legislators.map((l) => `<button class="withface" data-go="member:${esc(l.member_code)}">${faceHTML(l.member_code, l.name, 30)}<b>${esc(l.name)}</b><span class="d-sub">${partyDot(l.party)}${esc(l.branch)}, ${esc(l.district)}</span>${mineBadge(l.member_code)}</button>`));
  sec("Committees", r.committees.map((c) => `<button data-go="committee:${esc(c.code)}"><b>${esc(c.full_name)}</b><span class="d-sub">${esc(c.branch)}</span></button>`));
  sec("Hearings", r.hearings.map((h) => `<button data-go="hearing:${esc(h.event_id)}"><b>${esc(fdate(h.event_date))}</b><span>${esc(h.name)}</span></button>`));
  sec("OCPF committees", r.filers.map((f) => `<button data-go="filer:${esc(f.cpf_id)}"><b>${esc(f.comm_name)}</b><span class="d-sub">${esc([f.candidate_first_name, f.candidate_last_name].filter(Boolean).join(" "))}</span></button>`));
  gres.innerHTML = parts.join("") || `<div class="empty">Nothing matches "${esc(q)}"</div>`;
  gres.hidden = false;
}, 180));
gq.addEventListener("keydown", (e) => {
  const items = [...gres.querySelectorAll("button")];
  if (!items.length) return;
  let i = items.findIndex((b) => b.classList.contains("sel"));
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items.forEach((b) => b.classList.remove("sel"));
    i = e.key === "ArrowDown" ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
    items[i].classList.add("sel"); items[i].scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") { (items[i] || items[0]).click(); gq.blur(); }
});
document.addEventListener("click", (e) => { if (!e.target.closest(".gsearch")) gres.hidden = true; });
gq.addEventListener("focus", () => { if (gres.innerHTML && gq.value.trim().length > 1) gres.hidden = false; });
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === "k") { e.preventDefault(); gq.focus(); gq.select(); }
  if (e.key === "Escape") gres.hidden = true;
  if (e.altKey && e.key === "ArrowLeft") $("#back")?.click();
});

// ---------- Tracking ----------
async function toggleTrack(id) {
  const on = !S.tracked[id];
  S.tracked = await api.track(id, on);
  document.querySelectorAll(`[data-star="${CSS.escape(id)}"]`).forEach((b) => {
    b.classList.toggle("on", on);
    b.innerHTML = starIcon(on);
    b.title = on ? "Stop tracking" : "Track this bill";
  });
  const note = $("#billnote");
  if (note) note.closest(".sec").hidden = !on;
  if (S.tab === "bills" && S.bills.trackedOnly) renderBillRows();
  updateTrackedCard();
}
const starIcon = (on) => `<i class="${on ? "ph-fill" : "ph-light"} ph-star"></i>`;
const starBtn = (id) => `<button class="star ${S.tracked[id] ? "on" : ""}" data-star="${esc(id)}" title="${S.tracked[id] ? "Stop tracking" : "Track this bill"}">${starIcon(!!S.tracked[id])}</button>`;

// =====================================================================
// Bills
// =====================================================================
function renderBills() {
  const f = S.bills;
  const o = S.overview;
  const c = o.stages;
  const formalOver = today > o.session.formalEnd;
  // Filters you rarely need sit under "More filters", open when one is in use
  const extra = [f.committees.length, f.parties.length, f.since, f.type !== "law", f.sort !== "recent", f.sponsor && !mineSponsor(f)].filter(Boolean).length;
  listEl.innerHTML = `
    <div class="filters">
      <label class="field grow"><i class="ph-light ph-magnifying-glass"></i><input id="bq" placeholder="Title words, sponsor, or a number like H4716" value="${esc(f.q)}"></label>
      <div class="seg" id="bbranch">${["", "House", "Senate"].map((b) => `<button data-v="${b}" class="${f.branch === b ? "on" : ""}">${b || "Both"}</button>`).join("")}</div>
      <button class="btn ${f.trackedOnly ? "on" : ""}" id="btracked" title="Only the bills you starred"><i class="${f.trackedOnly ? "ph-fill" : "ph-light"} ph-star"></i>Tracked <span id="trackedN">${Object.keys(S.tracked).length}</span></button>
    </div>
    ${hasMine() ? `<div class="filters tight" id="bmine"></div>` : ""}
    ${formalOver ? `<div class="note small"><i class="ph-light ph-info"></i><span>Formal sessions ended ${fdate(o.session.formalEnd)}. Until ${fdate(o.session.end)} bills move in informal sessions, where one objection stops them.</span></div>` : ""}
    <div class="strip-label"><span>On the way</span><span class="hint">Click stages to combine them</span></div>
    <div class="stages" id="stagesA"></div>
    <div class="strip-label"><span>Stopped</span></div>
    <div class="stages off" id="stagesB"></div>
    <details class="morefilters" ${extra ? "open" : ""}><summary>More filters${extra ? ` <span class="pill plain">${extra} on</span>` : ""}</summary>
    <div class="filters" style="margin-top:8px">
      ${picker("bcommittee")}
      ${multiSeg("bparty", PARTIES.map(([v, l]) => [v, l]), f.parties, "Any sponsor")}
    </div>
    <div class="filters">
      <select id="bsince">${[["", "Any time"], ["7", "Moved in the last week"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["year", "This year"]].map(([v, l]) => `<option value="${v}" ${f.since === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select id="btype"><option value="law" ${f.type === "law" ? "selected" : ""}>Bills and resolves</option><option value="all" ${f.type === "all" ? "selected" : ""}>Every document</option></select>
      <select id="bsort">
        ${[["recent", "Latest action first"], ["upcoming", "Next date first"], ["number", "By number"]].map(([v, l]) => `<option value="${v}" ${f.sort === v ? "selected" : ""}>${l}</option>`).join("")}
      </select>
    </div></details>
    <div class="chips picked" id="bpicked"></div>
    <div class="count" id="bcount"></div>
    <div class="rows" id="brows"></div>`;
  if (hasMine()) drawMineSponsors();
  const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
  const rerun = () => { f.limit = 60; drawPicked(); renderBillRows(); };
  on("#bq", "input", debounce(() => { f.q = $("#bq").value.trim(); f.limit = 60; renderBillRows(); }));
  on("#bbranch", "click", (e) => { const b = e.target.closest("button"); if (!b) return; f.branch = b.dataset.v; segOn("#bbranch", b); renderBillRows(); });
  wirePicker("bcommittee", { allLabel: "Any committee", noun: "committees", options: committeeOptions, selected: f.committees, onChange: rerun });
  wireMultiSeg("bparty", f.parties, rerun);
  on("#bsince", "change", (e) => { f.since = e.target.value; rerun(); });
  on("#btype", "change", (e) => { f.type = e.target.value; renderBillRows(); });
  on("#bsort", "change", (e) => { f.sort = e.target.value; renderBillRows(); });
  on("#bpicked", "click", (e) => {
    const b = e.target.closest("[data-unpick]"); if (!b) return;
    const [kind, v] = [b.dataset.unpick.slice(0, b.dataset.unpick.indexOf(":")), b.dataset.unpick.slice(b.dataset.unpick.indexOf(":") + 1)];
    if (kind === "committee") toggle(f.committees, v);
    if (kind === "stage") { toggle(f.stages, v); if (!f.stages.length) f.preset = "all"; }
    if (kind === "sponsor") { f.sponsor = ""; f.sponsorName = ""; f.sponsorRole = ""; }
    if (kind === "clear") Object.assign(f, { preset: "all", stages: [], committees: [], parties: [], since: "", sponsor: "", sponsorName: "", sponsorRole: "", branch: "", q: "" });
    renderBills();
  });
  on("#btracked", "click", () => { f.trackedOnly = !f.trackedOnly; f.limit = 60; renderBills(); });
  drawPicked();
  renderBillRows();
}
// Quick buttons for your reps' bills: filed by them, or cosponsored
const mineSponsor = (f) => mineCodes().includes(f.sponsor);
async function drawMineSponsors() {
  const el = $("#bmine");
  if (!el) return;
  const f = S.bills;
  const people = await api.q("legislators", { codes: mineCodes() }).catch(() => []);
  const byCode = new Map(people.map((p) => [p.member_code, p]));
  const last = (n) => String(n || "").replace(/,? (Jr|Sr|II|III|IV)\.?$/, "").split(" ").pop();
  el.innerHTML = `<span class="hint" style="margin-right:2px">My reps' bills</span>` + mineCodes().filter((c) => byCode.has(c)).map((c) => {
    const p = byCode.get(c);
    return ["lead", "cosponsor"].map((role) => `<button class="chip ${f.sponsor === c && f.sponsorRole === role ? "on" : ""}" data-msp="${esc(c)}:${role}">${faceHTML(c, p.name, 16)} ${role === "lead" ? "Filed by" : "Cosponsored by"} ${esc(last(p.name))}</button>`).join("");
  }).join("");
  el.onclick = (e) => {
    const b = e.target.closest("[data-msp]"); if (!b) return;
    const [code, role] = b.dataset.msp.split(":");
    if (f.sponsor === code && f.sponsorRole === role) Object.assign(f, { sponsor: "", sponsorName: "", sponsorRole: "" });
    else Object.assign(f, { sponsor: code, sponsorName: byCode.get(code).name, sponsorRole: role, trackedOnly: false });
    f.limit = 60; renderBills();
  };
}
const setStages = (f, list) => { f.preset = list.length ? null : "all"; f.stages = [...list]; };
// What to send as the stage filter
const stageArg = (f) => (f.preset === "all" ? [] : f.preset ? [f.preset] : f.stages);
const sinceDate = (v) => {
  if (!v) return "";
  if (v === "year") return `${today.slice(0, 4)}-01-01`;
  return new Date(Date.now() - Number(v) * 864e5).toISOString().slice(0, 10);
};

// The chips under the filters: every committee, stage and sponsor in play
function drawPicked() {
  const f = S.bills, el = $("#bpicked");
  if (!el) return;
  const parts = [
    f.preset === null ? pickedChips("stage", f.stages, (k) => SHORT[k]) : "",
    pickedChips("committee", f.committees, committeeName),
    f.sponsor ? pickedChips("sponsor", [f.sponsor], () => `${f.sponsorRole === "lead" ? "Filed by" : f.sponsorRole === "cosponsor" ? "Cosponsored by" : "Sponsor or cosponsor"} ${f.sponsorName}`) : "",
  ].join("");
  const any = parts || f.parties.length || f.since || f.branch || f.q;
  el.innerHTML = parts + (any ? `<button class="chip clear" data-unpick="clear:">Clear all filters</button>` : "");
}
function segOn(sel, btn) { document.querySelectorAll(`${sel} button`).forEach((b) => b.classList.toggle("on", b === btn)); }
function updateTrackedCard() { const n = $("#trackedN"); if (n) n.textContent = Object.keys(S.tracked).length; }

let billToken = 0;
async function renderBillRows() {
  const f = S.bills;
  const rowsEl = $("#brows");
  if (!rowsEl) return;
  const token = ++billToken;
  rowsEl.innerHTML = loading();
  const args = { q: f.q, branch: f.branch, stage: stageArg(f), committee: f.committees, party: f.parties, since: sinceDate(f.since), sponsor: f.sponsor, sponsorRole: f.sponsorRole, type: f.type, sort: f.sort, limit: f.limit };
  if (f.trackedOnly) args.ids = Object.keys(S.tracked);
  let r;
  try { r = await api.q("bills", args); } catch (err) { if (S.tab === "bills") rowsEl.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (token !== billToken || S.tab !== "bills") return;
  // Stage strip
  const sc = r.stageCounts;
  const active = STAGE_ORDER.reduce((s, k) => s + (sc[k] || 0), 0) - (sc.law || 0);
  // Group chips (All open, All stopped, Everything) pick a whole group. The
  // single stages add up: click Reported out, then Heard, then Study order.
  const isOn = (k) => (["active", "stopped", "all"].includes(k) ? f.preset === k : f.preset === null && f.stages.includes(k));
  const chip = (k, label, n) => `<button data-stage="${k}" class="${isOn(k) ? "on" : ""} ${["active", "stopped", "all"].includes(k) ? "grp" : ""}" title="${esc(label)}"><span class="n">${(n || 0).toLocaleString()}</span><span class="l">${esc(label)}</span></button>`;
  $("#stagesA").innerHTML = chip("active", "All open", active) + STAGE_ORDER.map((k) => chip(k, SHORT[k], sc[k])).join("");
  $("#stagesB").innerHTML = chip("all", "Everything", Object.values(sc).reduce((a, b) => a + b, 0)) + chip("stopped", "All stopped", STOPPED.reduce((s, k) => s + (sc[k] || 0), 0)) + STOPPED.map((k) => chip(k, SHORT[k], sc[k])).join("");
  for (const id of ["#stagesA", "#stagesB"]) $(id).onclick = (e) => {
    const b = e.target.closest("[data-stage]"); if (!b) return;
    const k = b.dataset.stage;
    if (["active", "stopped", "all"].includes(k)) { f.preset = k; f.stages = []; }
    else if (f.preset !== null) setStages(f, [k]);
    else { toggle(f.stages, k); if (!f.stages.length) f.preset = "all"; }
    f.limit = 60; drawPicked(); renderBillRows();
  };
  const what = f.preset === null && f.stages.length > 1 ? ` at ${f.stages.length} stages` : "";
  $("#bcount").innerHTML = `<span>${r.total.toLocaleString()} ${r.total === 1 ? "bill" : "bills"}${what}${f.trackedOnly ? " you track" : ""}</span>`;
  if (!r.rows.length) { rowsEl.innerHTML = `<div class="loading">${f.trackedOnly ? "Star a bill to track it here" : "No bills match"}</div>`; return; }
  rowsEl.innerHTML = r.rows.map(billRow).join("") + (r.total > r.rows.length ? `<button class="btn more" id="bmore">Show more</button>` : "");
  // Export takes every matching bill, not just the ones on screen
  EXPORTERS.bills = async () => {
    const rows = [];
    for (let off = 0; off < r.total; off += 500) {
      const page = await api.q("bills", { ...args, offset: off, limit: 500 });
      rows.push(...page.rows);
      if (!page.rows.length) break;
    }
    return { name: "bills", rows: rows.map((b) => ({ Number: b.number, Title: b.title, Stage: b.stageLabel || SHORT[b.stage] || b.stage, "Lead sponsor": b.sponsor, "Last action": b.lastDate, Next: b.next || "", Tracked: S.tracked[b.id] ? "yes" : "", ID: b.id })) };
  };
  $("#bmore")?.addEventListener("click", () => { f.limit += 100; renderBillRows(); });
  markSelected();
}

function billRow(b) {
  const next = b.next ? `<div class="sub">Next: ${esc(b.next.replace(/\d{4}-\d{2}-\d{2}/, (m) => fdate(m)))}</div>` : "";
  return `<div class="row" data-go="bill:${esc(b.id)}">
    <div class="num">${esc(b.number)}</div>
    <div><div class="ttl">${esc(b.title || "(no title)")}</div><div class="sub">${[b.sponsor, b.lastDate && fdate(b.lastDate)].filter(Boolean).map(esc).join(" · ")}</div>${next}</div>
    <div class="side">${pill(b.stage, b.stageLabel)}${starBtn(b.id)}</div>
  </div>`;
}

async function billDetail(id) {
  const d = await load(detailEl, () => api.q("bill", { id }));
  if (!d) return;
  const b = d.bill, tl = d.timeline;
  const primary = d.sponsors.filter((s) => /^(primary|joint)$/i.test(s.role || "") || s.sponsor_id === b.primary_sponsor_id);
  const co = d.sponsors.filter((s) => !primary.includes(s));
  const tracked = S.tracked[id];
  detailEl.innerHTML = `
    ${backLink()}
    <div class="d-head">
      <div class="grow">
        <div class="eyebrow"><b>${esc(b.number)}</b>${b.docket_number && b.docket_number !== b.number ? `<span>${esc(b.docket_number)}</span>` : ""}<span>${esc(b.legislation_type || "Bill")}</span>${pill(tl.stage, tl.stageLabel)}</div>
        <div class="d-title">${esc(b.title || "(no title)")}</div>
        <div class="d-sub">${primary.map((s) => sponsorLink(s)).join(", ") || esc(b.primary_sponsor_name || "")}${b.joint_sponsor_name && !primary.some((s) => s.sponsor_name === b.joint_sponsor_name) ? `, with ${esc(b.joint_sponsor_name)}` : ""}</div>
      </div>
      <div class="d-actions">
        <button class="btn ${tracked ? "on" : ""}" data-star="${esc(id)}" title="${tracked ? "Stop tracking" : "Track this bill"}">${starIcon(!!tracked)}</button>
        ${b.url ? `<a class="btn" data-ext="${esc(b.url)}" title="Open on malegislature.gov"><i class="ph-light ph-arrow-square-out"></i></a>` : ""}
      </div>
    </div>
    ${stepper(tl)}
    ${nextCard(tl, d)}
    ${d.rollCalls?.length ? `<div class="sec"><h3>Roll calls <span>${d.rollCalls.length}</span></h3><div class="rows">${d.rollCalls.map(rollCallRow).join("")}</div></div>` : ""}
    <div class="sec" ${tracked ? "" : "hidden"}><h3>Your notes</h3><textarea class="notes" id="billnote" placeholder="Talking points, who to call, where it stands with the office">${esc(tracked?.note || "")}</textarea></div>
    ${b.pinslip ? `<div class="sec"><h3>Summary</h3><div class="summary">${esc(b.pinslip)}</div></div>` : ""}
    <div class="sec"><h3>Committees</h3><div class="chips">${d.committees.map((c) => `<button class="chip" data-go="committee:${esc(c.committee_code)}">${esc(c.full_name || c.committee_code)}<span class="d-sub">${esc(c.status || "")}</span></button>`).join("") || `<span class="d-sub">None yet</span>`}</div></div>
    ${d.hearings.length ? `<div class="sec"><h3>Hearings</h3><div class="rows">${d.hearings.map((h) => `<div class="row two" data-go="hearing:${h.event_id}"><div><div>${esc(h.name)}</div><div class="sub">${esc(h.topic || "")}${h.location ? ` · ${esc(room(h.location))}` : ""}</div></div><div class="side"><span class="sidebtns"><span class="pill plain">${fdate(h.event_date)}</span>${calBtn(h)}</span></div></div>`).join("")}</div></div>` : ""}
    ${d.folded.length ? `<div class="sec"><h3>Bills folded into this one <span>${d.folded.length}</span></h3><div class="chips">${d.folded.map((x) => `<button class="chip" data-go="bill:${esc(x.id)}" title="${esc(x.title)}">${esc(x.bill_number || x.id)}</button>`).join("")}</div></div>` : ""}
    <div class="sec"><h3>History <span>${d.actions.length} actions</span></h3>${history(d.actions)}</div>
    ${co.length ? `<div class="sec"><details><summary>${co.length} cosponsors</summary><div class="chips" style="margin-top:8px">${co.map((s) => `<button class="chip" ${s.sponsor_id ? `data-go="member:${esc(s.sponsor_id)}"` : ""}>${s.party ? partyDot(s.party) : ""}${esc(s.sponsor_name)}</button>`).join("")}</div></details></div>` : ""}
    ${b.document_text ? `<div class="sec"><details><summary>Bill text</summary><div class="billtext">${esc(b.document_text)}</div></details></div>` : ""}`;
  const note = $("#billnote");
  note.addEventListener("input", debounce(async () => { S.tracked = await api.track(id, true, note.value); }, 500));
}
const sponsorLink = (s) => (s.sponsor_id ? `<a data-go="member:${esc(s.sponsor_id)}">${s.party ? partyDot(s.party) : ""}${esc(s.sponsor_name)}</a>` : esc(s.sponsor_name));

// The stepper: done steps filled, the current one marked, the next one flagged
function stepper(tl) {
  let stopShown = false;
  const nextIdx = tl.steps.findIndex((s) => s.state === "next");
  const cells = tl.steps.map((s, i) => {
    let cls = s.state;
    let flag = "";
    let when = s.date ? fdate(s.date) : s.implied ? "Skipped or not recorded" : "";
    if (s.state === "done" && (i === nextIdx - 1 || (tl.stage === "law" && i === tl.steps.length - 1))) cls += " here";
    if (s.state === "next") { flag = `<div class="flag">Next step</div>`; when = tl.next?.date ? `by ${fdate(tl.next.date)}` : "pending"; }
    if (s.state === "off" && !stopShown) {
      stopShown = true;
      cls = "stop";
      flag = `<div class="flag">${esc(tl.stop.label)}</div>`;
      when = tl.stop.date ? fdate(tl.stop.date) : "";
    }
    if (s.implied) cls += " implied";
    if (s.note && s.state === "done" && s.id !== "committee") when = `${when}<br>${esc(s.note)}`;
    return `<div class="step ${cls}">${flag}<div class="dot"></div><div class="lbl">${esc(cls.includes("stop") ? "Stopped here" : s.label)}</div><div class="when">${when}</div></div>`;
  });
  return `<div class="track"><div class="steps">${cells.join("")}</div></div>`;
}

function nextCard(tl, d) {
  if (tl.stage === "law") {
    const law = tl.steps[tl.steps.length - 1];
    return `<div class="nextcard law"><i class="ph-light ph-seal-check"></i><div><b>${esc(law.note || "Signed into law")}</b><div class="d-sub">${law.date ? `Signed ${fdate(law.date)}` : ""}</div></div></div>`;
  }
  if (tl.stop) {
    const extra = tl.stop.kind === "draft" && tl.stop.ref
      ? `Its text now travels as <a data-go="bill:${esc(d.replacedBy?.id || tl.stop.ref)}">${esc(tl.stop.ref)}</a>${d.replacedBy ? `, ${esc(d.replacedBy.title)}` : ""}. Follow that bill instead.`
      : tl.stop.kind === "study" ? "Study orders are rarely acted on. The idea usually has to be refiled next session."
      : esc(tl.stop.text || "");
    return `<div class="nextcard stopped"><i class="ph-light ph-prohibit"></i><div><b>${esc(tl.stop.label)}${tl.stop.date ? ` on ${fdate(tl.stop.date)}` : ""}</b><div class="d-sub">${extra}</div></div></div>`;
  }
  if (!tl.next) return "";
  return `<div class="nextcard"><i class="ph-light ph-signpost"></i><div><b>${esc(tl.next.title.replace(/\d{4}-\d{2}-\d{2}/, (m) => fdate(m)))}</b><div class="d-sub">${esc(tl.next.detail)}</div></div></div>`;
}

const KEY_ACTION = /referred to the committee|hearing|reported|engrossed|enacted|governor|concurred|conference|ought/i;
function history(actions) {
  if (!actions.length) return `<div class="d-sub">No actions recorded</div>`;
  return `<div class="hist">${[...actions].reverse().map((a) => {
    const cls = /study order|ought not|new draft|withdrawn|veto/i.test(a.action) ? "stopev" : KEY_ACTION.test(a.action) ? "key" : "";
    return `<div class="ev ${cls}"><div class="meta"><span>${fdate(a.date)}</span><span class="br">${esc(a.branch || "")}</span></div><div>${linkBills(esc(a.action))}</div></div>`;
  }).join("")}</div>`;
}
// "see H4645" -> link to that bill
const linkBills = (html) => html.replace(/\b([HS]\d{2,5})\b/g, (m) => `<a data-go="bill:${m}">${m}</a>`);

// =====================================================================
// Committees and members
// =====================================================================
async function renderPeople() {
  const f = S.people;
  listEl.innerHTML = `
    <div class="filters">
      <div class="seg" id="pmode"><button data-v="committees" class="${f.mode === "committees" ? "on" : ""}">Committees</button><button data-v="members" class="${f.mode === "members" ? "on" : ""}">Members</button></div>
      <label class="field grow"><i class="ph-light ph-magnifying-glass"></i><input id="pq" placeholder="${f.mode === "committees" ? "Filter committees" : "Name or district"}" value="${esc(f.q)}"></label>
    </div>
    ${f.mode === "members" ? `<div class="filters">
      <div class="seg" id="pbranch">${["", "House", "Senate"].map((b) => `<button data-v="${b}" class="${f.branch === b ? "on" : ""}">${b || "Both"}</button>`).join("")}</div>
      ${multiSeg("pparty", PARTIES.slice(0, 3), f.parties, "Any party")}
    </div>` : `<div class="filters">
      ${multiSeg("cbranch", [["Joint", "Joint"], ["House", "House"], ["Senate", "Senate"]], f.cBranches, "Every branch")}
      <button class="btn ${f.cHearing ? "on" : ""}" id="chearing"><i class="ph-light ph-calendar-dots"></i>Hearing coming up</button>
      <button class="btn ${f.cPending ? "on" : ""}" id="cpending"><i class="ph-light ph-hourglass"></i>Bills still pending</button>
      <select id="csort">${[["name", "By name"], ["picked", "Most at picked stages"], ["bills", "Most bills"], ["pending", "Most pending"], ["hearing", "Next hearing"]].map(([v, l]) => `<option value="${v}" ${f.cSort === v ? "selected" : ""}>${l}</option>`).join("")}</select>
    </div>
    <div class="strip-label"><span>Bills at these stages</span><span class="hint">Pick as many as you like</span></div>
    <div class="chips stagepick" id="cstages">${stageToggles(f.cStages)}</div>`}
    <div class="count" id="pcount"></div>
    <div class="rows" id="prows">${loading()}</div>`;
  $("#pmode").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; f.mode = b.dataset.v; f.q = ""; renderPeople(); };
  $("#pq").addEventListener("input", debounce(() => { f.q = $("#pq").value.trim(); drawPeopleRows(); }, 150));
  if (f.mode === "members") {
    $("#pbranch").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; f.branch = b.dataset.v; segOn("#pbranch", b); drawPeopleRows(); };
    wireMultiSeg("pparty", f.parties, drawPeopleRows);
  } else {
    wireMultiSeg("cbranch", f.cBranches, drawPeopleRows);
    $("#chearing").onclick = (e) => { f.cHearing = !f.cHearing; e.currentTarget.classList.toggle("on", f.cHearing); drawPeopleRows(); };
    $("#cpending").onclick = (e) => { f.cPending = !f.cPending; e.currentTarget.classList.toggle("on", f.cPending); drawPeopleRows(); };
    $("#csort").onchange = (e) => { f.cSort = e.target.value; drawPeopleRows(); };
    wireStageToggles("#cstages", f.cStages, () => {
      // Picking the first stage sorts by it, unless another order was chosen
      if (f.cStages.length && f.cSort === "name") { f.cSort = "picked"; $("#csort").value = "picked"; }
      if (!f.cStages.length && f.cSort === "picked") { f.cSort = "name"; $("#csort").value = "name"; }
      drawPeopleRows();
    });
  }
  drawPeopleRows();
}

// One chip per stage, switched on and off independently
const stageToggles = (sel, counts) => ALL_STAGES.map((k) => `<button class="chip ${sel.includes(k) ? "on" : ""} ${STOPPED.includes(k) ? "stopc" : ""}" data-st="${k}">${esc(SHORT[k])}${counts ? `<span class="sub">${(counts[k] || 0).toLocaleString()}</span>` : ""}</button>`).join("")
  + (sel.length ? `<button class="chip clear" data-st="">Clear</button>` : "");
function wireStageToggles(sel, selected, onChange, counts) {
  const el = $(sel);
  el.onclick = (e) => {
    const b = e.target.closest("[data-st]"); if (!b) return;
    if (!b.dataset.st) selected.length = 0; else toggle(selected, b.dataset.st);
    el.innerHTML = stageToggles(selected, typeof counts === "function" ? counts() : counts);
    onChange();
  };
}
const sumStages = (counts, sel) => sel.reduce((s, k) => s + (counts?.[k] || 0), 0);

async function drawPeopleRows() {
  const f = S.people;
  const el = $("#prows");
  if (f.mode === "committees") {
    if (!S.committees) S.committees = await api.q("committees");
    if (!$("#pcount")) return;
    const q = f.q.toLowerCase();
    const sel = f.cStages;
    let list = S.committees.filter((c) => !q || `${c.full_name} ${c.house_chair_name} ${c.senate_chair_name}`.toLowerCase().includes(q));
    if (f.cBranches.length) list = list.filter((c) => f.cBranches.includes(c.branch));
    if (f.cHearing) list = list.filter((c) => c.next_hearing);
    if (f.cPending) list = list.filter((c) => c.pending > 0);
    if (sel.length) list = list.filter((c) => sumStages(c.stageCounts, sel) > 0);
    const by = {
      picked: (a, b) => sumStages(b.stageCounts, sel) - sumStages(a.stageCounts, sel),
      bills: (a, b) => b.referred - a.referred,
      pending: (a, b) => b.pending - a.pending,
      hearing: (a, b) => String(a.next_hearing || "9999").localeCompare(String(b.next_hearing || "9999")),
    }[f.cSort];
    const atStages = sel.length ? list.reduce((s, c) => s + sumStages(c.stageCounts, sel), 0) : 0;
    $("#pcount").innerHTML = `<span>${list.length} committees${sel.length ? `, ${atStages.toLocaleString()} bills at ${sel.length === 1 ? esc(SHORT[sel[0]].toLowerCase()) : `${sel.length} picked stages`}` : ""}</span>`;
    const row = (c) => `
      <div class="row two" data-go="committee:${esc(c.code)}">
        <div><div class="ttl">${esc(c.full_name)}</div><div class="sub">${[c.senate_chair_name && `Senate chair ${c.senate_chair_name}`, c.house_chair_name && `House chair ${c.house_chair_name}`].filter(Boolean).map(esc).join(" · ") || "&nbsp;"}</div>
        ${sel.length ? `<div class="sub">${sel.filter((k) => c.stageCounts[k]).map((k) => `${esc(SHORT[k])} ${c.stageCounts[k]}`).join(" · ")}</div>` : ""}</div>
        <div class="side">${sel.length ? `<span class="pill" title="Bills at the picked stages">${sumStages(c.stageCounts, sel).toLocaleString()} picked</span>` : ""}<span class="pill plain" title="Bills referred, and how many are still before the committee">${c.referred.toLocaleString()} bills${c.pending ? ` · ${c.pending} pending` : ""}</span>${c.next_hearing ? `<span class="sub">Hearing ${fdate(c.next_hearing)}</span>` : ""}</div>
      </div>`;
    if (by && !(f.cSort === "picked" && !sel.length)) {
      el.innerHTML = [...list].sort(by).map(row).join("") || `<div class="loading">No committees match</div>`;
    } else {
      const groups = ["Joint", "House", "Senate"].map((br) => [br, list.filter((c) => c.branch === br)]).filter(([, l]) => l.length);
      const other = list.filter((c) => !["Joint", "House", "Senate"].includes(c.branch));
      if (other.length) groups.push(["Other", other]);
      el.innerHTML = groups.map(([br, l]) => `<div class="group-h">${esc(br)}</div>` + l.map(row).join("")).join("") || `<div class="loading">No committees match</div>`;
    }
  } else {
    const list = await api.q("legislators", { q: f.q, branch: f.branch, party: f.parties });
    if (!$("#pcount")) return;
    $("#pcount").textContent = `${list.length} members`;
    el.innerHTML = list.map((l) => `
      <div class="row two withface${mineRole(l.member_code) ? " mine" : ""}" data-go="member:${esc(l.member_code)}">
        ${faceHTML(l.member_code, l.name, 34)}
        <div class="grow"><div class="ttl">${partyDot(l.party)}<b>${esc(l.name)}</b>${mineBadge(l.member_code)}</div><div class="sub">${esc(l.branch)} · ${esc(l.district)}${l.leadership_position ? ` · ${esc(l.leadership_position)}` : ""}</div></div>
        <div class="side"><span class="sub">${l.sponsored_count ?? 0} bills filed · ${l.committees} committees</span></div>
      </div>`).join("") || `<div class="loading">No members match</div>`;
  }
  markSelected();
}

async function committeeDetail(code) {
  const d = await load(detailEl, () => api.q("committee", { code }));
  if (!d) return;
  const c = d.committee;
  const upcoming = d.hearings.filter((h) => h.event_date >= today).reverse();
  const past = d.hearings.filter((h) => h.event_date < today);
  const members = (br) => d.members.filter((m) => m.branch === br);
  detailEl.innerHTML = `
    ${backLink()}
    <div class="d-head"><div class="grow">
      <div class="eyebrow"><span>${esc(c.branch)} committee</span><span>${esc(c.code)}</span></div>
      <div class="d-title">${esc(c.full_name)}</div>
      ${c.description ? `<div class="d-sub">${esc(c.description)}</div>` : ""}
    </div><div class="d-actions">${c.url ? `<a class="btn" data-ext="${esc(c.url)}" title="Open on malegislature.gov"><i class="ph-light ph-arrow-square-out"></i></a>` : ""}</div></div>
    ${stagedBills("c", `Where its ${d.billTotal.toLocaleString()} bills stand`)}
    ${upcoming.length ? `<div class="sec"><h3>Upcoming hearings</h3>${hearingRows(upcoming)}</div>` : ""}
    <div class="sec cols">
      ${["Senate", "House"].map((br) => members(br).length ? `<div><h3><span>${br} members <span>${members(br).length}</span></span>${listMailBtns(members(br), "all", "")}</h3>${members(br).map((m) => `<div class="row two withface${mineRole(m.member_code) ? " mine" : ""}" data-go="member:${esc(m.member_code)}">${faceHTML(m.member_code, m.name, 26)}<div class="grow">${partyDot(m.party)}${esc(m.name)}${mineBadge(m.member_code)}${m.is_chair ? ` <span class="pill plain">Chair</span>` : ""}${m.email ? `<div class="email-line">${esc(m.email)}</div>` : ""}</div><div class="side sub">${esc(m.district || "")}${mailBtns(m.email, m.name)}</div></div>`).join("")}</div>` : "").join("")}
    </div>
    ${d.members.some((m) => m.email) ? `<div class="sec"><h3><span>Every member <span>${d.members.filter((m) => m.email).length}</span></span>${listMailBtns(d.members, "every member", "")}</h3></div>` : ""}
    ${committeeOffice(d)}
    <div class="sec"><h3 id="cbillsh"></h3><div class="rows" id="cbillrows"></div></div>
    ${past.length ? `<div class="sec"><details><summary>${past.length} past hearings</summary>${hearingRows(past)}</details></div>` : ""}`;
  // Start from the stages picked in the committee list, if any
  wireStagedBills("c", d, [...S.people.cStages], (sel) => {
    Object.assign(S.bills, { committees: [code], q: "", sponsor: "", sponsorName: "", sponsorRole: "", trackedOnly: false, limit: 60 });
    setStages(S.bills, sel);
    showTab("bills");
  });
}

// Committee staff (ma_staff directory) and each chamber's committee office
// (room and phone from the committee's malegislature.gov page)
function committeeOffice(d) {
  const contacts = (d.contacts || []).map((c) => `<div class="row two"><div class="grow"><div class="ttl">${esc(c.chamber)} office</div><div class="sub">${[c.room ? `Room ${esc(c.room)}, State House` : "", c.phone ? esc(c.phone) : ""].filter(Boolean).join(" · ")}</div>${c.email ? `<div class="email-line"><a data-ext="mailto:${esc(c.email)}">${esc(c.email)}</a></div>` : ""}</div><div class="side">${mailBtns(c.email, `the ${c.chamber} office`)}</div></div>`).join("");
  const staff = d.office?.staff || [];
  const offices = contacts ? `<div class="rows">${contacts}</div>` : "";
  if (staff.length) return staffSection("Committee staff", d.office.office, staff, "the staff", "") + (offices ? `<div class="sec">${offices}</div>` : "");
  return `<div class="sec staff"><h3>Committee staff</h3>${offices}<div class="d-sub">${contacts ? "The State House directory has no staff listed for this committee. Call the committee office, or ask a member's office for the committee's staff contact." : "The State House directory has no staff listed for this committee. Its offices come in with the next nightly data refresh."}</div></div>`;
}

// Horizontal bars of how many bills sit at each stage. Each bar is a toggle:
// pick as many as you like to filter the bill list under it.
function stageBars(counts, total, sel = []) {
  const keys = ALL_STAGES.filter((k) => counts[k]);
  const max = Math.max(1, ...keys.map((k) => counts[k]));
  return `<div class="chart" style="padding:6px 4px">${keys.map((k) => `
    <button class="hbar pickable ${sel.includes(k) ? "on" : ""} ${sel.length && !sel.includes(k) ? "dim" : ""}" data-st="${k}" title="${esc(SHORT[k])}: ${counts[k]} of ${total}. Click to filter"><div><div style="display:flex;justify-content:space-between"><span>${sel.includes(k) ? `<i class="ph-fill ph-check-circle tick"></i>` : ""}${esc(SHORT[k])}</span></div>
      <div class="track2"><span style="width:${(counts[k] / max) * 100}%;${STOPPED.includes(k) ? "background:var(--bar-2)" : ""}"></span></div></div>
      <div class="amt">${counts[k].toLocaleString()}</div></button>`).join("") || `<div class="d-sub" style="padding:8px">No bills</div>`}</div>`;
}

// Stage bars plus a bill list that follows them (committee and member pages)
const stagedBills = (p, title) => `<div class="sec"><h3>${title}<span class="hint">Click stages to filter the list</span></h3><div id="${p}bars"></div>
  <div style="margin-top:8px;display:flex;gap:6px"><button class="btn" id="${p}open"><i class="ph-light ph-list"></i>Open in Bills</button><button class="btn" id="${p}clear" hidden>Clear stages</button></div></div>`;
function wireStagedBills(p, d, sel, openInBills) {
  let limit = 40;
  const draw = () => {
    $(`#${p}bars`).innerHTML = stageBars(d.stageCounts, d.billTotal, sel);
    $(`#${p}clear`).hidden = !sel.length;
    const list = sel.length ? d.bills.filter((b) => sel.includes(b.stage)) : d.bills;
    $(`#${p}billsh`).innerHTML = sel.length
      ? `Bills ${esc(sel.map((k) => SHORT[k].toLowerCase()).join(", "))} <span>${list.length}</span>`
      : `Recent bills <span>${list.length}</span>`;
    $(`#${p}billrows`).innerHTML = list.slice(0, limit).map((b) => billRow({ ...b, sponsor: "" })).join("")
      + (list.length > limit ? `<button class="btn more" id="${p}more">Show more</button>` : "")
      || `<div class="loading">No bills</div>`;
    $(`#${p}more`)?.addEventListener("click", () => { limit += 100; draw(); });
    markSelected();
  };
  $(`#${p}bars`).onclick = (e) => { const b = e.target.closest("[data-st]"); if (!b) return; toggle(sel, b.dataset.st); limit = 40; draw(); };
  $(`#${p}clear`).onclick = () => { sel.length = 0; draw(); };
  $(`#${p}open`).onclick = () => openInBills(sel);
  draw();
}

// ---------- Emails (staff and members) ----------
async function copyText(text, label) {
  try { await api.copy(text); toast(label ? `Copied ${label}` : "Copied"); }
  catch (err) { toast(`Couldn't copy: ${err.message}`); }
}
const mailtoAll = (emails, subject) => {
  const list = [...new Set(emails.filter(Boolean))];
  return list.length ? `mailto:${list.join(",")}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}` : "";
};
// "Name <email>; ..." for pasting into any mail program's To line
const addressList = (people) => people.filter((p) => p.email).map((p) => `${p.name} <${p.email}>`).join("; ");
// Copy and write-to buttons for one address
const mailBtns = (email, name) => email ? `<span class="mailbtns"><button class="ib" data-copy="${esc(email)}" data-copy-label="${esc(name ? `${name}'s email` : "the email")}" title="Copy ${esc(email)}"><i class="ph-light ph-copy"></i></button><button class="ib" data-ext="mailto:${esc(email)}" title="Write to ${esc(email)}"><i class="ph-light ph-envelope-simple"></i></button></span>` : "";
// The address under a name, marked when it was built from the standard format
const emailLine = (p) => (p.email ? `<div class="email-line"><a data-ext="mailto:${esc(p.email)}">${esc(p.email)}</a>${p.emailSource === "standard" ? `<span class="unchecked" title="Built from the Legislature's first.last format. Not in your People contacts, so not checked">standard format, not checked</span>` : ""}</div>` : "");
// Header buttons for a whole list: write to everyone, copy everyone
const listMailBtns = (people, what, subject) => {
  const withEmail = people.filter((p) => p.email);
  if (!withEmail.length) return "";
  return `<span class="listmail"><button class="btn sm" data-ext="${esc(mailtoAll(withEmail.map((p) => p.email), subject))}" title="Open one email to all ${withEmail.length}"><i class="ph-light ph-envelope-simple"></i>Email ${esc(what)}</button><button class="btn sm" data-copy="${esc(addressList(withEmail))}" data-copy-label="${withEmail.length} addresses" title="Copy all ${withEmail.length} addresses"><i class="ph-light ph-copy"></i>Copy all</button></span>`;
};
// A staff list (member office or committee)
const staffSection = (title, hint, staff, what, subject) => !staff?.length ? "" : `<div class="sec staff"><h3><span>${title} <span class="hint">${esc(hint)}</span></span>${listMailBtns(staff, what, subject)}</h3><div class="rows">${staff.map((p) => `
  <div class="row two"><div class="grow"><div class="ttl">${esc(p.name)}</div><div class="sub">${esc(p.title)}${p.since ? ` · since ${esc(p.since)}` : ""}</div>${emailLine(p)}</div><div class="side">${mailBtns(p.email, p.name)}</div></div>`).join("")}</div></div>`;

async function memberDetail(code) {
  const d = await load(detailEl, () => api.q("legislator", { code }));
  if (!d) return;
  const m = d.member;
  const role = mineRole(m.member_code);
  const hearings = d.upcomingHearings || [];
  detailEl.innerHTML = `
    ${backLink()}
    <div class="d-head member-head${role ? ` mine ${role}` : ""}" data-member="${esc(m.member_code)}">
      ${faceHTML(m.member_code, m.name, 72, "big")}
      <div class="grow">
      <div class="eyebrow">${partyDot(m.party)}<span>${esc(m.party || "Unenrolled")}</span><span>${esc(m.branch)}</span>${role ? `<span class="minebadge ${role}"><i class="ph-fill ph-star"></i>${ROLE_LABEL[role]}</span>` : ""}</div>
      <div class="d-title">${esc(m.name)}</div>
      <div class="d-sub">${esc(m.district)}${d.leadership.length ? ` · ${d.leadership.map(esc).join(", ")}` : ""}</div>
      ${mineControls(m)}
    </div><div class="d-actions">${m.url ? `<a class="btn" data-ext="${esc(m.url)}" title="Open on malegislature.gov"><i class="ph-light ph-arrow-square-out"></i></a>` : ""}</div></div>
    <div id="mseat"></div>
    ${hearings.length ? `<div class="sec"><h3>Coming up <span class="hint">Hearings with their bills, or in their committees</span></h3><div class="rows">${hearings.map((h) => `
      <div class="row two" data-go="hearing:${esc(h.event_id)}"><div class="grow"><div class="ttl">${esc(h.name)}</div>
        <div class="sub">${h.own_bills ? `<b class="own">Their bills on the agenda: ${esc(h.own_bills)}</b>` : h.on_committee ? "A committee they sit on" : ""}${h.location ? ` · ${esc(room(h.location))}` : ""}</div></div>
        <div class="side"><span class="sidebtns"><span class="pill plain">${esc(fdate(h.event_date))}${ftime(h.start_time) ? `, ${esc(ftime(h.start_time))}` : ""}</span>${calBtn(h)}</span>${h.bills ? `<span class="sub">${h.bills} ${h.bills === 1 ? "bill" : "bills"}</span>` : ""}</div></div>`).join("")}</div></div>` : ""}
    <div class="sec"><dl class="kv">
      ${m.email ? `<dt>Email</dt><dd><a data-ext="mailto:${esc(m.email)}">${esc(m.email)}</a>${mailBtns(m.email, m.name)}</dd>` : ""}
      ${m.phone ? `<dt>Phone</dt><dd>${esc(m.phone)}</dd>` : ""}
      ${m.room ? `<dt>Room</dt><dd>${esc(m.room)}, State House</dd>` : ""}
      <dt>Bills</dt><dd>${d.billTotal} filed as lead sponsor, ${d.cosponsoredTotal ?? 0} cosponsored</dd>
    </dl></div>
    <div id="mtowns"></div>
    ${d.office?.staff?.length ? staffSection("Office staff", "State House directory", [...(m.email ? [{ name: m.name, title: /^Sen/i.test(m.branch || "") ? "Senator" : "Representative", email: m.email, emailSource: "legislature" }] : []), ...d.office.staff], "the whole office", "") : ""}
    <div class="sec"><h3>Committees</h3><div class="chips">${d.committees.map((c) => `<button class="chip" data-go="committee:${esc(c.code)}">${esc(c.full_name)}${c.is_chair ? ` <span class="pill plain">Chair</span>` : ""}</button>`).join("") || `<span class="d-sub">None listed</span>`}</div></div>
    ${d.recentVotes?.length ? `<div class="sec"><details><summary>Recent roll calls <span>${d.recentVotes.length}</span></summary><div class="rows" style="margin-top:8px">${d.recentVotes.map(voteRow).join("")}</div></details></div>` : ""}
    ${d.ocpf ? `<div class="sec"><h3>Campaign money <a data-go="filer:${d.ocpf.cpf_id}">${esc(d.ocpf.comm_name)}</a></h3>
      <div class="cards"><div class="card" title="Receipts on the committee's own OCPF reports (bank reports). The District map uses the same figure"><div class="k">Raised</div><div class="v">${kmoney(d.ocpf.money.totals.raised)}</div><div class="s">report receipts, 2025 on</div></div>
      <div class="card"><div class="k">Spent</div><div class="v">${kmoney(d.ocpf.money.totals.spent)}</div><div class="s">2025 to now</div></div>
      <div class="card"><div class="k">Cash on hand</div><div class="v">${d.ocpf.money.totals.balance != null ? kmoney(d.ocpf.money.totals.balance) : "n/a"}</div><div class="s">latest report</div></div></div>
      ${monthChart(d.ocpf.money.months)}</div>` : ""}
    ${stagedBills("m", `Bills filed as lead sponsor, ${d.billTotal}`)}
    <div class="sec"><h3 id="mbillsh"></h3><div class="rows" id="mbillrows"></div></div>
    ${d.cosponsored?.length ? `<div class="sec"><h3>Bills they cosponsored <span>${d.cosponsoredTotal}</span><span class="hint"><a id="mcoall">Open in Bills</a></span></h3>
      <div class="rows" id="mcorows">${d.cosponsored.slice(0, 25).map(billRow).join("")}</div>
      ${d.cosponsored.length > 25 ? `<button class="btn more" id="mcomore">Show more</button>` : ""}</div>` : ""}
    ${d.partners?.length ? `<div class="sec"><h3>Files bills most often with <span class="hint">Bills they're both on, as lead or cosponsor</span></h3><div class="rows">${d.partners.map((p) => `
      <div class="row two withface${mineRole(p.member_code) ? " mine" : ""}" data-go="member:${esc(p.member_code)}">${faceHTML(p.member_code, p.name, 28)}
        <div class="grow"><div class="ttl">${partyDot(p.party)}${esc(p.name)}${mineBadge(p.member_code)}</div><div class="sub">${esc(p.branch)} · ${esc(p.district)}</div></div>
        <div class="side"><span class="sub">${p.n} bills together</span></div></div>`).join("")}</div></div>` : ""}`;
  $("#mcomore")?.addEventListener("click", (e) => { $("#mcorows").innerHTML = d.cosponsored.map(billRow).join(""); e.currentTarget.remove(); markSelected(); });
  $("#mcoall")?.addEventListener("click", () => {
    Object.assign(S.bills, { sponsor: code, sponsorName: m.name, sponsorRole: "cosponsor", committees: [], q: "", trackedOnly: false, limit: 60 });
    setStages(S.bills, []);
    showTab("bills");
  });
  wireStagedBills("m", d, [], (sel) => {
    Object.assign(S.bills, { sponsor: code, sponsorName: m.name, sponsorRole: "lead", committees: [], q: "", trackedOnly: false, limit: 60 });
    setStages(S.bills, sel);
    showTab("bills");
  });
  wireChart();
  drawMemberTowns(m);
  drawSeatResult(m);
}

// A note when the latest state election gave the seat to someone else.
// Sitting members stay on the page until the new term starts.
async function drawSeatResult(m) {
  const box = $("#mseat");
  if (!box || !window.atlasHost) return;
  let r;
  try { r = await window.atlasHost.q("districts.seatResult", { member: m.member_code, name: m.name, branch: m.branch }); } catch { return; }
  if (!r || !r.changes || $("#mseat") !== box) return;
  const day = new Date(r.date + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });
  box.innerHTML = `<div class="note seatnote"><i class="ph-light ph-flag-banner"></i><span>Won by ${esc(r.winner)}${r.party ? ` (${esc(r.party)})` : ""} on ${esc(day)}, takes office ${esc(r.takesOffice)}. ${esc(m.name)} holds the seat until then.</span></div>`;
}

// The towns in a member's district (from the public data worker), each a
// link to Town finance, plus Local aid for all of them
async function drawMemberTowns(m) {
  const box = $("#mtowns");
  if (!box || !window.atlasHost) return;
  let r;
  try { r = await window.atlasHost.q("districts.mine", { rep: m.member_code, senator: m.member_code }); } catch { return; }
  const dist = /^Sen/i.test(m.branch || "") ? r.senate || r.house : r.house || r.senate;
  if (!dist || !dist.towns.length || $("#mtowns") !== box) return;
  box.innerHTML = `<div class="sec towns"><h3>District towns <span class="hint">${dist.towns.length === 1 ? "Click for its finances" : "Click a town for its finances"}</span><span class="hint"><a id="mtaid">Local aid for ${dist.towns.length === 1 ? "this town" : "these towns"}</a></span></h3>
    <div class="chips">${dist.towns.map((t) => `<button class="chip" data-town="${esc(t.key)}" title="Open ${esc(t.name)} in Town finance">${esc(t.name)}${t.whole === false ? `<span class="sub">part</span>` : ""}</button>`).join("")}</div></div>`;
  box.onclick = (e) => {
    const t = e.target.closest("[data-town]");
    if (t) { window.Atlas?.show("town-finance", { town: t.dataset.town }); return; }
    if (e.target.closest("#mtaid")) window.Atlas?.show("budget", { view: "aid", towns: dist.towns.map((x) => x.key), label: dist.name });
  };
}

// =====================================================================
// Hearings
// =====================================================================
function hearingRows(list) {
  let last = "";
  return `<div class="rows">${list.map((h) => {
    const d = (h.event_date || "").slice(0, 10);
    const head = d !== last ? `<div class="group-h">${fdate(d)}</div>` : "";
    last = d;
    const time = h.start_time ? new Date(h.start_time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
    return head + `<div class="row two" data-go="hearing:${h.event_id}">
      <div><div class="ttl">${esc(h.name)}</div><div class="sub">${esc(h.description || "")}</div>${h.mineBills?.length ? `<div class="hmine"><i class="ph-fill ph-star"></i> Your reps' bills: ${h.mineBills.map((b) => esc(b.number)).join(", ")}</div>` : ""}</div>
      <div class="side"><span class="sub">${esc(time)}${h.location ? ` · ${esc(room(h.location))}` : ""}</span><span class="sidebtns">${h.bills ? `<span class="pill plain">${h.bills} ${h.bills === 1 ? "bill" : "bills"}</span>` : ""}${calBtn(h)}</span>${/cancel|resched/i.test(h.status || "") ? `<span class="pill s-vetoed">${esc(h.status)}</span>` : ""}</div>
    </div>`;
  }).join("")}</div>`;
}

async function renderHearings() {
  const f = S.hearings;
  if (!S.committees) S.committees = await api.q("committees");
  listEl.innerHTML = `
    <div class="filters">
      <div class="seg" id="hwhen"><button data-v="upcoming" class="${f.when === "upcoming" ? "on" : ""}">Upcoming</button><button data-v="past" class="${f.when === "past" ? "on" : ""}">Past</button></div>
      <label class="field grow"><i class="ph-light ph-magnifying-glass"></i><input id="hq" placeholder="Topic, room or committee" value="${esc(f.q)}"></label>
      ${hasMine() ? `<button class="btn ${f.mine ? "on" : ""}" id="hmine" title="Only hearings with a bill your reps filed or cosponsored"><i class="${f.mine ? "ph-fill" : "ph-light"} ph-star"></i>My reps' bills</button>` : ""}
    </div>
    <div class="filters">${picker("hcomm")}</div>
    <div class="chips picked" id="hpicked"></div>
    <div class="count" id="hcount"></div>
    <div id="hrows">${loading()}</div>`;
  const picked = () => { $("#hpicked").innerHTML = pickedChips("committee", f.committees, committeeName); };
  $("#hwhen").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; f.when = b.dataset.v; segOn("#hwhen", b); drawHearings(); };
  $("#hq").addEventListener("input", debounce(() => { f.q = $("#hq").value.trim(); drawHearings(); }));
  $("#hmine")?.addEventListener("click", () => { f.mine = !f.mine; renderHearings(); });
  wirePicker("hcomm", { allLabel: "Every committee", noun: "committees", options: committeeOptions, selected: f.committees, onChange: () => { picked(); drawHearings(); } });
  $("#hpicked").onclick = (e) => { const b = e.target.closest("[data-unpick]"); if (!b) return; toggle(f.committees, b.dataset.unpick.split(":")[1]); renderHearings(); };
  picked();
  drawHearings();
}
async function drawHearings() {
  const f = S.hearings;
  const mine = f.mine && hasMine();
  const list = await api.q("hearings", { when: f.when, q: f.q, committee: f.committees, ...(mine ? { sponsors: mineCodes() } : {}) });
  if (!$("#hcount")) return;
  $("#hcount").textContent = `${list.length} ${f.when} hearings${mine ? " with your reps' bills" : ""}`;
  $("#hrows").innerHTML = list.length ? hearingRows(list) : `<div class="loading">${mine ? `No ${f.when} hearings have a bill your reps filed or cosponsored` : "No hearings match"}</div>`;
  markSelected();
}

async function hearingDetail(id) {
  const d = await load(detailEl, () => api.q("hearing", { id: Number(id) }));
  if (!d) return;
  const h = d.hearing;
  const time = h.start_time ? new Date(h.start_time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  const tracked = d.bills.filter((b) => S.tracked[b.id]);
  const codes = mineCodes();
  const mineOn = d.bills.filter((b) => b.lead.some((x) => codes.includes(x.id)) || b.cosponsors.some((c) => codes.includes(c)));
  const names = new Map();
  if (codes.length) for (const p of await api.q("legislators", { codes }).catch(() => [])) names.set(p.member_code, p.name);
  detailEl.innerHTML = `
    ${backLink()}
    <div class="d-head"><div class="grow">
      <div class="eyebrow"><span>${fdate(h.event_date)}${time ? `, ${esc(time)}` : ""}</span><span class="pill plain">${esc(h.status || "")}</span></div>
      <div class="d-title">${esc(h.name)}</div>
      <div class="d-sub">${esc(h.description || "")}</div>
    </div><div class="d-actions">${h.url ? `<a class="btn" data-ext="${esc(h.url)}" title="Open on malegislature.gov"><i class="ph-light ph-arrow-square-out"></i></a>` : ""}</div></div>
    <div class="hactions">
      <button class="btn" data-hcal="${esc(h.event_id)}" data-how="google" title="Open a filled-in Google Calendar event in your browser"><i class="ph-light ph-calendar-plus"></i>Add to calendar</button>
      <button class="btn" data-hcal="${esc(h.event_id)}" data-how="ics" title="Save an .ics file for Outlook or any calendar app"><i class="ph-light ph-download-simple"></i>Download .ics</button>
      ${String(h.event_date || "").slice(0, 10) >= today ? `<span id="htestify"><button class="btn" disabled><span class="spin"></span>Submit testimony</button></span>` : ""}
    </div>
    <div class="d-sub" id="htestnote"></div>
    <div class="sec"><dl class="kv">
      ${d.committee ? `<dt>Committee</dt><dd><a data-go="committee:${esc(d.committee.code)}">${esc(d.committee.full_name)}</a></dd>` : ""}
      ${h.location ? `<dt>Where</dt><dd>${esc(room(h.location))}${h.address && !/State House/i.test(room(h.location)) ? `, ${esc(h.address)}` : ""}</dd>` : ""}
      ${h.rescheduled_to ? `<dt>Rescheduled</dt><dd>${fdate(h.rescheduled_to)}</dd>` : ""}
    </dl></div>
    ${tracked.length ? `<div class="note"><i class="ph-light ph-star"></i><span>${tracked.length} of your tracked bills ${tracked.length === 1 ? "is" : "are"} on this agenda: ${tracked.map((b) => esc(b.number)).join(", ")}</span></div>` : ""}
    ${mineOn.length ? `<div class="note"><i class="ph-fill ph-star"></i><span>Your reps are on ${mineOn.length} ${mineOn.length === 1 ? "bill" : "bills"} here: ${mineOn.map((b) => esc(b.number)).join(", ")}</span></div>` : ""}
    <div class="sec"><h3>Agenda <span>${d.bills.length} bills</span></h3>${agenda(d.bills, names)}</div>`;
  if ($("#htestify")) drawTestimony(h);
}

// How to testify: by email when the hearing page names addresses (a mailto
// with the hearing and bills in the subject), otherwise the hearing page,
// where MyLegislature's online form sits on each agenda bill
async function drawTestimony(h) {
  const box = $("#htestify"), note = $("#htestnote");
  let t;
  try { t = await api.hearingAction(h.event_id, "testimony"); }
  catch { t = null; }
  if ($("#htestify") !== box) return;
  const page = h.url || `https://malegislature.gov/Events/Hearings/Detail/${h.event_id}`;
  if (t?.mailto) {
    box.innerHTML = `<button class="btn" data-ext="${esc(t.mailto)}" title="Write testimony to ${esc(t.emails.join(", "))}"><i class="ph-light ph-envelope-simple"></i>Submit testimony</button>`;
    note.innerHTML = `Written testimony goes by email to ${t.emails.map((e) => `<a data-ext="mailto:${esc(e)}">${esc(e)}</a>`).join(" and ")}${t.online ? `, or online through MyLegislature${t.onlineUntil ? ` until ${esc(t.onlineUntil)}` : ""} (<a data-ext="${esc(page)}">hearing page</a>)` : ""}. Read the hearing notice for deadlines.`;
  } else {
    box.innerHTML = `<button class="btn" data-ext="${esc(page)}" title="Open the hearing on malegislature.gov"><i class="ph-light ph-arrow-square-out"></i>Submit testimony</button>`;
    note.innerHTML = t?.online ? `Testimony goes in online on the hearing page (sign in to MyLegislature, then Testimony on a bill)${t.onlineUntil ? `, until ${esc(t.onlineUntil)}` : ""}.`
      : t ? "The hearing page doesn't name a testimony address. Its notice says how to testify." : "Couldn't read the hearing page, so the button opens it.";
  }
}

// A hearing's calendar buttons: Google Calendar in the browser, or an .ics file
async function hearingAction(id, how) {
  try {
    const r = await api.hearingAction(id, how);
    if (how === "ics" && r?.ok) toast(`Saved ${r.file.split(/[\\/]/).pop()}`, r.file);
    if (how === "google") toast("Opened Google Calendar in your browser. Check the details and choose Save");
  } catch (err) { toast(`Couldn't add it: ${err.message}`); }
}
const calBtn = (h) => (String(h.event_date || "").slice(0, 10) >= today && !/cancel/i.test(h.status || "")
  ? `<button class="ib" data-hcal="${esc(h.event_id)}" data-how="google" title="Add to Google Calendar"><i class="ph-light ph-calendar-plus"></i></button>` : "");
// Each bill with its sponsors: lead and joint by name, then how many
// cosponsors, naming any of your reps among them
const lastName = (n) => String(n || "").replace(/,? (Jr|Sr|II|III|IV)\.?$/, "").split(/\s+/).pop();
function agendaSponsors(b, names) {
  const lead = (b.lead || []).map((x) => (mineRole(x.id) ? `<span class="mine">${esc(x.name)}</span>` : esc(x.name)));
  const cos = b.cosponsors || [];
  const mineCo = cos.filter((c) => mineRole(c));
  const others = cos.length - mineCo.length;
  const co = [
    ...mineCo.map((c) => `<span class="mine">${esc(lastName(names.get(c) || c))}</span>`),
    others ? `${others} other${others === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  if (!lead.length && !co.length) return b.sponsor ? esc(b.sponsor) : "";
  return `${lead.length ? `Filed by ${lead.join(", ")}` : ""}${co.length ? `${lead.length ? "; " : ""}cosponsored by ${co.join(", ")}` : ""}`;
}
function agenda(bills, names = new Map()) {
  let last = null;
  return `<div class="rows">${bills.map((b) => {
    const head = b.topic !== last && b.topic ? `<div class="group-h">${esc(b.topic)}</div>` : "";
    last = b.topic;
    const mine = (b.lead || []).some((x) => mineRole(x.id)) || (b.cosponsors || []).some((c) => mineRole(c));
    return head + `<div class="row${mine ? " mine" : ""}" data-go="bill:${esc(b.id)}">
    <div class="num">${esc(b.number)}</div>
    <div><div class="ttl">${esc(b.title || "(no title)")}</div><div class="agenda-sp">${agendaSponsors(b, names)}</div></div>
    <div class="side">${pill(b.stage, b.stageLabel)}${starBtn(b.id)}</div>
  </div>`;
  }).join("")}</div>`;
}

// =====================================================================
// OCPF
// =====================================================================
async function renderOcpf() {
  const f = S.ocpf;
  const wide = f.mode === "stats";
  document.querySelector("main.split").classList.toggle("wide", wide);
  listEl.innerHTML = `
    <div class="filters">
      <div class="seg" id="omode">${[["stats", "Statewide stats"], ["legislators", "Legislators"], ["filers", "Campaign accounts"], ["donors", "Donors and employers"]].map(([v, l]) => `<button data-v="${v}" class="${f.mode === v ? "on" : ""}">${l}</button>`).join("")}</div>
    </div>
    ${wide ? "" : `<div class="filters">
      <label class="field grow"><i class="ph-light ph-magnifying-glass"></i><input id="oq" value="${esc(f.q)}" placeholder="${{ legislators: "Filter legislators", filers: "Committee or candidate name", donors: "Last name or employer, starting with" }[f.mode]}"></label>
      ${f.mode === "legislators" ? `<select id="oyear"><option value="">2025 to now</option></select>` : ""}
    </div>`}
    <div class="count" id="ocount"></div>
    <div id="orows">${loading()}</div>`;
  $("#omode").onclick = (e) => {
    const b = e.target.closest("button"); if (!b || b.dataset.v === f.mode) return;
    f.mode = b.dataset.v; f.q = "";
    S.history = []; S.current = null; detailEl.innerHTML = blank(...BLANKS.ocpf);
    renderOcpf();
  };
  if (wide) {
    renderStatsFilters();
    if (!S.current || S.current.kind === "stats") { S.current = { kind: "stats", id: "" }; statsDetail(); }
    return;
  }
  $("#oq").addEventListener("input", debounce(() => { f.q = $("#oq").value.trim(); drawOcpf(); }, 300));
  $("#oyear")?.addEventListener("change", (e) => { f.year = e.target.value; ocpfCache = null; drawOcpf(); });
  drawOcpf();
}
let ocpfCache = null;
let ocpfToken = 0;
async function drawOcpf() {
  const f = S.ocpf;
  const el = $("#orows");
  const token = ++ocpfToken;
  if (f.mode === "legislators") {
    if (!ocpfCache) { el.innerHTML = loading("Adding up reports"); ocpfCache = await api.q("ocpfOverview", { year: f.year }); }
    if (token !== ocpfToken || !$("#ocount")) return;
    const ys = $("#oyear");
    if (ys && ys.options.length === 1) ys.innerHTML += ocpfCache.years.map((y) => `<option value="${y}" ${String(f.year) === String(y) ? "selected" : ""}>${y}</option>`).join("");
    const q = f.q.toLowerCase();
    const list = ocpfCache.legislators.filter((l) => !q || `${l.name} ${l.district} ${l.comm_name}`.toLowerCase().includes(q));
    const max = Math.max(1, ...list.map((l) => l.raised));
    $("#ocount").innerHTML = `<span>${list.length} legislators with a linked committee, ranked by money raised</span>`;
    el.innerHTML = `<div class="rows">${list.map((l) => `
      <div class="hbar" data-go="filer:${l.cpf_id}" style="cursor:pointer">
        <div><div>${partyDot(l.party)}<b>${esc(l.name)}</b> <span class="sub">${esc(l.branch)}</span></div>
          <div class="track2"><span style="width:${(l.raised / max) * 100}%"></span></div>
          <div class="sub" style="margin-top:3px">Spent ${money(l.spent)}${l.balance != null ? ` · on hand ${money(l.balance)}` : ""}</div></div>
        <div class="amt">${money(l.raised)}</div>
      </div>`).join("")}</div>`;
  } else if (f.mode === "filers") {
    if (f.q.length < 2) { el.innerHTML = `<div class="loading">Type a committee or candidate name</div>`; $("#ocount").textContent = ""; return; }
    const list = await api.q("filers", { q: f.q });
    if (token !== ocpfToken || !$("#ocount")) return;
    $("#ocount").textContent = `${list.length} committees`;
    el.innerHTML = `<div class="rows">${list.map((o) => `
      <div class="row two" data-go="filer:${o.cpf_id}"><div><div class="ttl">${esc(o.comm_name)}</div>
      <div class="sub">${esc([o.candidate_first_name, o.candidate_last_name].filter(Boolean).join(" "))}${o.office_type_held ? ` · ${esc(o.office_type_held)} ${esc(o.district_name_held || "")}` : o.office_type_sought ? ` · seeking ${esc(o.office_type_sought)}` : ""}</div></div>
      <div class="side">${o.closed_date ? `<span class="pill plain">Closed</span>` : ""}<span class="sub">${esc(o.party_affiliation || "")}</span></div></div>`).join("") || `<div class="loading">No committees match</div>`}</div>`;
  } else {
    if (f.q.length < 3) { el.innerHTML = `<div class="loading">Type at least three letters of a last name or employer</div>`; $("#ocount").textContent = ""; return; }
    el.innerHTML = loading("Searching contributions");
    const list = await api.q("donors", { q: f.q });
    if (token !== ocpfToken || !$("#ocount")) return;
    const total = list.reduce((s, r) => s + (r.amount || 0), 0);
    $("#ocount").innerHTML = `<span>${list.length >= 400 ? "The first 400 matching" : list.length} contributions · ${money(total)}</span>`;
    el.innerHTML = `<table class="t"><thead><tr><th>Date</th><th>Donor</th><th>To</th><th class="r">Amount</th></tr></thead><tbody>${list.map((r) => `
      <tr class="click" data-go="filer:${r.cpf_id}"><td>${fdate(r.date)}</td><td>${esc(r.who)}<div class="sub">${esc([r.employer, r.occupation].filter(Boolean).join(", "))}${r.city ? ` · ${esc(r.city)}` : ""}</div></td><td>${esc(r.comm_name)}</td><td class="r">${money(r.amount)}</td></tr>`).join("")}</tbody></table>`;
  }
  markSelected();
}

async function filerDetail(id) {
  const d = await load(detailEl, () => api.q("filer", { cpfId: Number(id) }), "Reading reports");
  if (!d) return;
  const f = d.filer, t = d.money.totals;
  const cand = [f.candidate_first_name, f.candidate_last_name].filter(Boolean).join(" ");
  const table = (rows, cols) => `<table class="t"><thead><tr>${cols.map(([h, , r]) => `<th class="${r ? "r" : ""}">${h}</th>`).join("")}</tr></thead><tbody>${rows.map((x) => `<tr>${cols.map(([, fn, r]) => `<td class="${r ? "r" : ""}">${fn(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  detailEl.innerHTML = `
    ${backLink()}
    <div class="d-head"><div class="grow">
      <div class="eyebrow"><span>OCPF ${esc(f.cpf_id)}</span>${f.party_affiliation ? `<span>${esc(f.party_affiliation)}</span>` : ""}${f.closed_date ? `<span class="pill plain">Closed ${fdate(f.closed_date)}</span>` : ""}</div>
      <div class="d-title">${esc(f.comm_name)}</div>
      <div class="d-sub">${d.member ? `<a data-go="member:${esc(d.member.member_code)}">${esc(d.member.name)}</a>` : esc(cand)}${f.office_type_held ? ` · ${esc(f.office_type_held)} ${esc(f.district_name_held || "")}` : ""}</div>
    </div><div class="d-actions"><a class="btn" data-ext="https://www.ocpf.us/Filers/Index?q=${esc(f.cpf_id)}" title="Open on ocpf.us"><i class="ph-light ph-arrow-square-out"></i></a></div></div>
    <div class="sec"><div class="cards">
      <div class="card"><div class="k">Raised</div><div class="v">${kmoney(t.raised)}</div><div class="s">reported, 2025 to now</div></div>
      <div class="card"><div class="k">Spent</div><div class="v">${kmoney(t.spent)}</div><div class="s">reported, 2025 to now</div></div>
      <div class="card"><div class="k">Cash on hand</div><div class="v">${t.balance != null ? kmoney(t.balance) : "n/a"}</div><div class="s">latest report</div></div>
    </div>${monthChart(d.money.months)}</div>
    <div class="sec cols">
      <div><h3>Top donors</h3>${table(d.donors.slice(0, 20), [["Donor", (x) => `${esc(x.who)}<div class="sub">${esc([x.employer, x.city].filter(Boolean).join(" · "))}</div>`], ["Gifts", (x) => x.gifts, 1], ["Total", (x) => money(x.total), 1]])}</div>
      <div><h3>Top employers of donors</h3>${table(d.employers.slice(0, 20), [["Employer", (x) => esc(x.employer)], ["Gifts", (x) => x.gifts, 1], ["Total", (x) => money(x.total), 1]])}</div>
    </div>
    <div class="sec"><h3>Where the money goes</h3>${table(d.payees.slice(0, 20), [["Payee", (x) => `${esc(x.payee)}<div class="sub">${esc(x.purpose || "")}</div>`], ["Payments", (x) => x.n, 1], ["Total", (x) => money(x.total), 1]])}</div>
    <div class="sec"><details><summary>${d.reports.length} reports</summary>${table(d.reports, [["Report", (x) => `${esc(x.report_type_description)}${x.is_amendment ? " (amended)" : ""}`], ["Period", (x) => `${fdate(x.start_date)} to ${fdate(x.end_date)}`], ["Raised", (x) => money(x.receipts_total), 1], ["Spent", (x) => money(x.expenditures_total), 1]])}</details></div>`;
  wireChart();
}

// Monthly bars: raised (filled) next to spent (lighter), with a hover tip
function monthChart(months) {
  if (!months || !months.length) return "";
  // Drawn at the pane's width so the text isn't stretched
  const W = Math.max(360, Math.min(1400, (detailEl.clientWidth || 700) - 82)), H = 150, pad = { l: 44, r: 6, t: 8, b: 22 };
  const peak = Math.max(1, ...months.map((m) => Math.max(m.raised || 0, m.spent || 0)));
  // Round gridlines from $0, topping out at the first one above the tallest bar
  const stepV = niceStep(peak), max = Math.ceil(peak / stepV - 1e-9) * stepV;
  const step = (W - pad.l - pad.r) / months.length;
  const bw = Math.max(2, Math.min(14, step / 2 - 2));
  const y = (v) => H - pad.b - ((v || 0) / max) * (H - pad.t - pad.b);
  const ticks = Array.from({ length: Math.round(max / stepV) + 1 }, (_, i) => i * stepV);
  const bar = (x, v, cls) => { const top = y(v), h = H - pad.b - top; return h > 0 ? `<rect class="bar ${cls}" x="${x}" y="${top}" width="${bw}" height="${h}" rx="${Math.min(3, bw / 2)}"/>` : ""; };
  const every = Math.ceil(months.length / Math.max(1, Math.floor((W - pad.l) / 56)));
  return `<div class="chart" style="margin-top:10px"><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-height:${H}px">
    ${ticks.map((v) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${pad.l - 6}" y="${y(v) + 3}" text-anchor="end">${axisMoney(v)}</text>`).join("")}
    ${months.map((m, i) => {
      const x0 = pad.l + i * step + (step - bw * 2 - 2) / 2;
      return `<g data-tip="${esc(fmonth(m.month))}: raised ${money(m.raised)}, spent ${money(m.spent)}">
        <rect class="hit" x="${pad.l + i * step}" y="${pad.t}" width="${step}" height="${H - pad.t - pad.b}"/>
        ${bar(x0, m.raised, "")}${bar(x0 + bw + 2, m.spent, "alt")}
        ${i % every === 0 ? `<text class="axis" x="${pad.l + i * step + step / 2}" y="${H - 6}" text-anchor="middle">${esc(fmonth(m.month))}</text>` : ""}
      </g>`;
    }).join("")}
  </svg><div class="legend"><span style="--c:var(--bar)">Raised, itemized</span><span style="--c:var(--bar-2)">Spent</span></div></div>`;
}
const tip = $("#tip");
function wireChart() {
  detailEl.querySelectorAll("[data-tip], [data-tiphtml]").forEach((g) => {
    g.addEventListener("mousemove", (e) => {
      if (g.dataset.tiphtml) tip.innerHTML = g.dataset.tiphtml; else tip.textContent = g.dataset.tip;
      tip.hidden = false;
      const r = tip.getBoundingClientRect();
      const x = e.clientX + 14 + r.width > innerWidth - 8 ? e.clientX - r.width - 14 : e.clientX + 14;
      tip.style.left = `${x}px`; tip.style.top = `${Math.max(8, e.clientY - r.height - 10)}px`;
    });
    g.addEventListener("mouseleave", () => { tip.hidden = true; });
  });
}

// =====================================================================
// Roll calls
// =====================================================================
async function renderRollCalls() {
  const f = S.rollcalls;
  listEl.innerHTML = `
    <div class="filters">
      <label class="field grow"><i class="ph-light ph-magnifying-glass"></i><input id="rq" placeholder="Question or roll call number" value="${esc(f.q)}"></label>
      <div class="seg" id="rbranch">${["", "House", "Senate"].map((b) => `<button data-v="${b}" class="${f.branch === b ? "on" : ""}">${b || "Both"}</button>`).join("")}</div>
    </div>
    <div class="note"><i class="ph-light ph-info"></i><span>Senate roll calls come from the Legislature's data feed. House roll calls are read from the House Clerk's roll call PDFs, and each one is checked against its printed totals.</span></div>
    <div class="count" id="rcount"></div>
    <div class="rows" id="rrows">${loading()}</div>`;
  $("#rq").addEventListener("input", debounce(() => { f.q = $("#rq").value.trim(); drawRollCalls(); }));
  $("#rbranch").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; f.branch = b.dataset.v; segOn("#rbranch", b); drawRollCalls(); };
  drawRollCalls();
}
async function drawRollCalls() {
  const list = await api.q("rollCalls", S.rollcalls);
  if (!$("#rcount")) return; // another tab opened while it loaded
  $("#rcount").textContent = `${list.length} roll calls`;
  $("#rrows").innerHTML = list.map(rollCallRow).join("") || `<div class="loading">No roll calls match</div>`;
  markSelected();
}

const voteBar = (r) => {
  const tot = (r.yeas || 0) + (r.nays || 0) + (r.absent || 0) || 1;
  return `<div class="vote" title="${r.yeas} yeas, ${r.nays} nays"><span class="y" style="width:${(r.yeas / tot) * 100}%"></span><span class="n" style="width:${(r.nays / tot) * 100}%"></span><span class="a" style="width:${((r.absent || 0) / tot) * 100}%"></span></div>`;
};
function rollCallRow(r) {
  const passed = (r.yeas || 0) > (r.nays || 0);
  return `<div class="row" data-go="rollcall:${esc(r.id)}" style="grid-template-columns:74px 1fr 120px">
      <div class="num">${esc(r.branch[0])} ${r.number}</div>
      <div><div class="ttl">${esc(r.question || r.motion || "No question recorded")}</div><div class="sub">${r.date ? `${fdate(r.date)} · ` : ""}${r.yeas} yeas, ${r.nays} nays${r.absent ? `, ${r.absent} ${r.branch === "House" ? "not voting" : "absent"}` : ""}${r.present ? `, ${r.present} present` : ""}</div></div>
      <div class="side">${voteBar(r)}<span class="sub">${passed ? "Carried" : "Failed"}</span></div>
    </div>`;
}
const VOTE_WORD = { Yeas: "Yea", Nays: "Nay", Absent: "Absent", Present: "Present" };
function voteRow(r) {
  const cls = r.vote === "Yeas" ? "y" : r.vote === "Nays" ? "n" : "a";
  return `<div class="row" data-go="rollcall:${esc(r.id)}" style="grid-template-columns:74px 1fr 90px">
      <div class="num">${esc(r.branch[0])} ${r.number}</div>
      <div><div class="ttl">${esc(r.question || r.motion || "No question recorded")}</div><div class="sub">${r.date ? `${fdate(r.date)} · ` : ""}${r.yeas} yeas, ${r.nays} nays</div></div>
      <div class="side"><span class="votemark ${cls}">${esc(VOTE_WORD[r.vote] || r.vote)}</span></div>
    </div>`;
}

async function rollCallDetail(id) {
  const d = await load(detailEl, () => api.q("rollCall", { id }));
  if (!d) return;
  const r = d.rollCall;
  const by = (vote) => d.votes.filter((v) => v.vote === vote);
  const parties = [...new Set(d.votes.map((v) => partyCode(v.party)))];
  const pname = { D: "Democrats", R: "Republicans", I: "Others" };
  const counts = parties.map((p) => {
    const vs = d.votes.filter((v) => partyCode(v.party) === p);
    return { p, yeas: vs.filter((v) => v.vote === "Yeas").length, nays: vs.filter((v) => v.vote === "Nays").length, other: vs.filter((v) => !["Yeas", "Nays"].includes(v.vote)).length };
  });
  const col = (title, list) => `<div><h3>${title} <span>${list.length}</span></h3><ul>${list.map((v) => `<li><a data-go="member:${esc(v.member_code)}">${partyDot(v.party)}${esc(v.name || v.member_code)}</a></li>`).join("")}</ul></div>`;
  const others = d.votes.filter((v) => !["Yeas", "Nays"].includes(v.vote));
  detailEl.innerHTML = `
    ${backLink()}
    <div class="d-head"><div class="grow">
      <div class="eyebrow"><span>${esc(r.branch)} roll call ${r.number}</span>${r.date ? `<span>${fdate(r.date)}</span>` : ""}<span>${r.general_court}th General Court</span></div>
      <div class="d-title">${esc(r.question || r.motion || "No question recorded")}</div>
      <div class="d-sub">${r.yeas} yeas, ${r.nays} nays${r.absent ? `, ${r.absent} ${r.branch === "House" ? "not voting" : "absent"}` : ""}${r.present ? `, ${r.present} present` : ""}. ${r.yeas > r.nays ? "Carried" : "Failed"}</div>
      ${d.bill ? `<div class="d-sub">On <a data-go="bill:${esc(d.bill.id)}">${esc(d.bill.bill_number || d.bill.id)}</a>, ${esc(d.bill.title || "")}</div>` : ""}
    </div><div class="d-actions">${r.download_url ? `<a class="btn" data-ext="${esc(r.download_url.replace(/^http:/, "https:"))}" title="${r.branch === "House" ? "Open the House Clerk's roll call PDF" : "Download the official roll call"}"><i class="ph-light ph-download-simple"></i></a>` : ""}</div></div>
    ${d.issue ? `<div class="note"><i class="ph-light ph-warning"></i><span>The votes read from the PDF didn't add up to the printed totals (${esc(d.issue)}), so member votes aren't shown. Open the PDF to see them.</span></div>` : ""}
    <div class="sec"><h3>By party</h3><table class="t"><thead><tr><th>Party</th><th class="r">Yeas</th><th class="r">Nays</th><th class="r">Absent or other</th><th></th></tr></thead><tbody>
      ${counts.map((c) => { const tot = c.yeas + c.nays + c.other || 1; return `<tr><td><span class="party ${c.p}"></span>${pname[c.p]}</td><td class="r">${c.yeas}</td><td class="r">${c.nays}</td><td class="r">${c.other}</td><td style="width:40%"><div class="vote"><span class="y" style="width:${(c.yeas / tot) * 100}%"></span><span class="n" style="width:${(c.nays / tot) * 100}%"></span><span class="a" style="width:${(c.other / tot) * 100}%"></span></div></td></tr>`; }).join("")}
    </tbody></table><div class="legend"><span style="--c:var(--good)">Yea</span><span style="--c:var(--bad)">Nay</span><span style="--c:var(--hairline)">Absent or other</span></div></div>
    <div class="sec votecols">${col("Yeas", by("Yeas"))}${col("Nays", by("Nays"))}${col("Absent or other", others)}</div>`;
}

// =====================================================================
// OCPF statewide stats: filters on the left, the dashboard on the right.
// Every number comes from money-stats.js, one pass over every itemized
// contribution in the 2025 and 2026 reports.
// =====================================================================
function blankStats() {
  return { from: "", to: "", types: [], bands: [], places: [], cities: [], offices: [], parties: [], legislators: false, employer: "", occupation: "", donor: "", recipient: "", min: "", max: "" };
}
const TYPE_C = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)"];
const PARTY_C = { D: "var(--dem)", R: "var(--rep)", O: "var(--ind)", N: "var(--faint)" };
const PARTY_NAME = { D: "Democratic", R: "Republican", O: "Other party", N: "No party listed" };
const num = (n) => Math.round(n || 0).toLocaleString();
const knum = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n || 0)));
const pct = (v, t) => { if (!t) return "0%"; const p = (v / t) * 100; return `${p < 1 && p > 0 ? p.toFixed(1) : Math.round(p)}%`; };
const fmonthLong = (ym) => { const [y, m] = ym.split("-").map(Number); return `${MON[m - 1]} ${y}`; };
const splitOnce = (s) => { const i = s.indexOf(":"); return [s.slice(0, i), s.slice(i + 1)]; };
function monthRange(a, b) {
  const out = [];
  let [y, m] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  while (y < by || (y === by && m <= bm)) { out.push(`${y}-${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
}
let statsMeta = null;
const statsArgs = (extra = {}) => ({ ...S.ocpf.st, limit: 100, ...extra });
const anyStatsFilter = () => { const s = S.ocpf.st; return Object.entries(s).some(([, v]) => (Array.isArray(v) ? v.length : !!v)); };

const QUICK = () => {
  const ago = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 7);
  return [["", "", "2025 to now"], ["2025-01", "2025-12", "2025"], ["2026-01", "", "2026"], [ago, "", "Last 3 months"]];
};

// ---------- Filter pane ----------
async function renderStatsFilters() {
  const f = S.ocpf, s = f.st;
  const wrap = $("#orows");
  if (!wrap) return;
  $("#ocount").textContent = "";
  if (!statsMeta) {
    wrap.innerHTML = loading("Packing every itemized contribution into a fast index. The first time takes about half a minute");
    try { statsMeta = await api.q("statsMeta"); } catch (err) { wrap.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
    if (S.tab !== "ocpf" || f.mode !== "stats" || !$("#orows")) return;
  }
  const m = statsMeta;
  const months = monthRange(m.firstMonth, m.lastMonth);
  const monthOpts = (sel, label) => `<option value="">${label}</option>` + months.map((x) => `<option value="${x}" ${sel === x ? "selected" : ""}>${fmonthLong(x)}</option>`).join("");
  const sec = (title, body, hint = "") => `<div class="fsec"><div class="strip-label"><span>${title}</span>${hint ? `<span class="hint">${hint}</span>` : ""}</div>${body}</div>`;
  const text = (id, key, ph) => `<label class="field"><i class="ph-light ph-magnifying-glass"></i><input id="${id}" data-key="${key}" placeholder="${esc(ph)}" value="${esc(s[key])}"></label>`;
  $("#orows").innerHTML = `
    <div class="note small"><i class="ph-light ph-info"></i><span>${num(m.gifts)} itemized contributions from 2025 and 2026 OCPF reports. Small gifts a committee did not itemize are not here.</span></div>
    ${sec("When", `<div class="chips" id="squick">${QUICK().map(([a, b, l]) => `<button class="chip ${s.from === a && s.to === b ? "on" : ""}" data-from="${a}" data-to="${b}">${l}</button>`).join("")}</div>
      <div class="filters tight" style="margin-top:6px"><select id="sfrom">${monthOpts(s.from, "From the start")}</select><span class="lbl">to</span><select id="sto">${monthOpts(s.to, "Now")}</select></div>`)}
    ${sec("Who gave", multiSeg("stypes", m.types.map((l, i) => [String(i), l]), s.types, "Everyone"))}
    ${sec("Gift size", `<div class="chips" id="sbands">${m.bands.map((l, i) => `<button class="chip ${s.bands.includes(String(i)) ? "on" : ""}" data-v="${i}">${esc(l)}</button>`).join("")}</div>
      <div class="filters tight" style="margin-top:6px"><label class="field money"><span>$</span><input id="smin" data-key="min" inputmode="decimal" placeholder="Min" value="${esc(s.min)}"></label><span class="lbl">to</span><label class="field money"><span>$</span><input id="smax" data-key="max" inputmode="decimal" placeholder="Max" value="${esc(s.max)}"></label></div>`, "Pick any")}
    ${sec("Donor", `${multiSeg("splaces", m.places.map((l, i) => [String(i), l]), s.places, "Anywhere")}
      <div class="filters tight" style="margin-top:6px">${picker("scity")}</div>
      <div class="stack">${text("sdonor", "donor", "Donor name has")}${text("semployer", "employer", "Employer has")}${text("soccupation", "occupation", "Occupation has")}</div>`)}
    ${sec("Recipient", `<div class="filters tight">${picker("soffice")}</div>
      ${multiSeg("sparty", m.parties, s.parties, "Any party")}
      <label class="check" style="margin:8px 0"><input type="checkbox" id="slegis" ${s.legislators ? "checked" : ""}>Sitting legislators only</label>
      <div class="stack">${text("srecipient", "recipient", "Committee or candidate has")}</div>`)}
    ${anyStatsFilter() ? `<button class="btn" id="sclear" style="margin-top:12px"><i class="ph-light ph-x"></i>Clear all filters</button>` : ""}`;

  const changed = () => statsChanged();
  $("#squick").onclick = (e) => {
    const b = e.target.closest("[data-from]"); if (!b) return;
    s.from = b.dataset.from; s.to = b.dataset.to;
    renderStatsFilters(); changed();
  };
  $("#sfrom").onchange = (e) => { s.from = e.target.value; renderStatsFilters(); changed(); };
  $("#sto").onchange = (e) => { s.to = e.target.value; renderStatsFilters(); changed(); };
  wireMultiSeg("stypes", s.types, changed);
  wireMultiSeg("splaces", s.places, changed);
  wireMultiSeg("sparty", s.parties, changed);
  $("#sbands").onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; toggle(s.bands, b.dataset.v); b.classList.toggle("on", s.bands.includes(b.dataset.v)); changed(); };
  wirePicker("scity", { allLabel: "Any city", noun: "cities", options: m.cities.map(([id, name, amt]) => [String(id), name, kmoney(amt)]), selected: s.cities, onChange: changed });
  wirePicker("soffice", { allLabel: "Any office or committee type", noun: "kinds", options: m.offices.map((o) => [o, o]), selected: s.offices, onChange: changed });
  $("#slegis").onchange = (e) => { s.legislators = e.target.checked; changed(); };
  listEl.querySelectorAll("input[data-key]").forEach((inp) => inp.addEventListener("input", debounce(() => { s[inp.dataset.key] = inp.value.trim(); changed(); }, 350)));
  $("#sclear")?.addEventListener("click", () => { f.st = blankStats(); renderStatsFilters(); changed(); });
}

// A filter changed: back to the dashboard with the new numbers
const statsChanged = debounce((redrawFilters) => {
  if (redrawFilters) renderStatsFilters();
  S.history = []; S.current = { kind: "stats", id: "" };
  statsDetail();
}, 120);

function statsSummary() {
  const s = S.ocpf.st, m = statsMeta || { types: [], bands: [], places: [], cities: [] };
  const parts = [s.from || s.to ? `${s.from ? fmonthLong(s.from) : "Jan 2025"} to ${s.to ? fmonthLong(s.to) : "now"}` : "2025 to now"];
  if (s.types.length) parts.push(s.types.map((i) => m.types[i]).join(", "));
  if (s.bands.length) parts.push(s.bands.map((i) => m.bands[i]).join(", "));
  if (s.min || s.max) parts.push(`gifts ${s.min ? `from $${s.min}` : ""}${s.max ? ` up to $${s.max}` : " and up"}`);
  if (s.places.length) parts.push(`donors ${s.places.map((i) => m.places[i].toLowerCase()).join(" or ")}`);
  if (s.cities.length) parts.push(s.cities.map((c) => m.cities.find(([id]) => String(id) === c)?.[1] || c).join(", "));
  if (s.donor) parts.push(`donor "${s.donor}"`);
  if (s.employer) parts.push(`employer "${s.employer}"`);
  if (s.occupation) parts.push(`occupation "${s.occupation}"`);
  if (s.offices.length) parts.push(`to ${s.offices.join(", ")}`);
  if (s.parties.length) parts.push(`${s.parties.map((p) => PARTY_NAME[p]).join(" or ")} recipients`);
  if (s.legislators) parts.push("sitting legislators");
  if (s.recipient) parts.push(`recipient "${s.recipient}"`);
  return parts.join(" · ");
}

// ---------- Dashboard ----------
let statsToken = 0, lastStats = null;
async function statsDetail() {
  const token = ++statsToken;
  const dash = detailEl.querySelector(".dash");
  if (dash) dash.classList.add("busy");
  else detailEl.innerHTML = loading(statsMeta ? "Adding it up" : "Packing every itemized contribution into a fast index. The first time takes about half a minute");
  let d;
  try { d = await api.q("stats", statsArgs()); } catch (err) { if (token === statsToken) detailEl.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  if (token !== statsToken || S.current?.kind !== "stats") return;
  lastStats = d;
  drawDash(d);
}

function drawDash(d) {
  const f = S.ocpf, s = f.st;
  const keep = detailEl.scrollTop;
  tip.hidden = true;
  const people = d.types[0].total;
  if (!d.count) {
    detailEl.innerHTML = `<div class="dash">${dashHead()}<div class="loading">No contributions match these filters</div></div>`;
    return;
  }
  const kpi = (k, v, sub) => `<div class="card"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
  detailEl.innerHTML = `<div class="dash">
    ${dashHead()}
    <div class="cards kpis">
      ${kpi("Raised", kmoney(d.total), `${num(d.recipients)} committees`)}
      ${kpi("Contributions", knum(d.count), `avg ${money(d.total / d.count)}`)}
      ${kpi("Donors", knum(d.donors), `${knum(d.individuals)} people`)}
      ${kpi("Typical gift", d.median > 1000 ? "More than $1,000" : money(d.median), "the middle gift: half are smaller")}
      ${kpi("From out of state", pct(d.places[1].total, d.total), "of the money")}
      ${kpi("From the top 1% of donors", d.top1 != null ? pct(d.top1, 1) : "n/a", "share of all money given by individuals")}
    </div>
    <div class="sec"><h3>Month by month<span class="seg mini" id="smetric"><button data-metric="amount" class="${f.metric === "amount" ? "on" : ""}">Dollars</button><button data-metric="count" class="${f.metric === "count" ? "on" : ""}">Gifts</button></span></h3>
      ${stackChart(d.months, f.metric)}
      ${d.outside.count ? `<div class="d-sub small">${num(d.outside.count)} gifts (${kmoney(d.outside.total)}) carry dates outside this range and count only in the totals.</div>` : ""}</div>
    <div class="dgrid">
      <div class="sec"><h3>Who gave<span class="hint">Click to filter</span></h3><div class="chart">${hbars(d.types, d.total, { key: "types", sel: s.types, color: (r) => TYPE_C[r.id] })}</div></div>
      <div class="sec"><h3>Gift size<span class="hint">Share of gifts and of dollars</span></h3>${bandChart(d.bands, d.count, d.total)}</div>
      <div class="sec"><h3>Where it went<span class="hint">Click to filter</span></h3><div class="chart">${hbars([...d.offices].sort((a, b) => b.total - a.total), d.total, { key: "offices", sel: s.offices })}</div></div>
      <div class="sec"><h3>Recipient's party<span class="hint">Click to filter</span></h3><div class="chart">${hbars(d.parties.filter((p) => p.count), d.total, { key: "parties", sel: s.parties, color: (r) => PARTY_C[r.id] })}</div>
        <h3 style="margin-top:16px">Where donors live</h3><div class="chart">${hbars(d.places.filter((p) => p.count), d.total, { key: "places", sel: s.places })}</div></div>
    </div>
    <div class="dgrid">
      ${topTable("donors", "Top donors", d.topDonors, d.total, people ? `Top 10 gave ${pct(d.topDonors.slice(0, 10).reduce((a, r) => a + r.total, 0), people)} of money from people` : "", (r) => `data-go="donor:${r.id}"`, (r) => [r.employer, r.city].filter(Boolean).join(" · "))}
      ${topTable("employers", "Top companies", d.topEmployers, d.total, "Donors' reported employer", (r) => `data-go="employer:${r.id}"`, (r) => `${num(r.donors)} ${r.donors === 1 ? "donor" : "donors"}`)}
      ${topTable("orgs", "Top PACs, unions and businesses", d.topOrgs, d.total, "Organizations, not people", (r) => `data-go="donor:${r.id}"`)}
      ${topTable("recipients", "Top recipients", d.topRecipients, d.total, "", (r) => `data-go="filer:${r.cpfId}"`, (r) => `${partyDot(PARTY_NAME[r.party] || "")}${esc([r.candidate, r.office].filter(Boolean).join(" · "))}`, true)}
      ${topTable("cities", "Top donor cities", d.topCities, d.total, "Click to filter", (r) => `data-sf="cities:${r.id}"`)}
      ${topTable("occupations", "Top occupations", d.topOccupations, d.total, "Click to filter", (r) => `data-sset="occupation:${esc(r.name)}"`)}
    </div>
    <div class="d-sub small" style="margin-top:18px">Counted in ${d.tookMs} ms. Donors are grouped by name and city, so a person who spells their name two ways shows up twice. Amended reports replace the originals.</div>
  </div>`;
  detailEl.scrollTop = keep;
  wireChart();
}
const dashHead = () => `<div class="d-head"><div class="grow">
    <div class="eyebrow"><span>OCPF</span><span>Itemized contributions</span></div>
    <div class="d-title">Massachusetts campaign money</div>
    <div class="d-sub">${esc(statsSummary())}</div>
  </div></div>`;

// Horizontal bars. With a key, each bar toggles that filter.
function hbars(rows, total, { key, sel = [], color } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.total));
  return rows.map((r) => {
    const on = key && sel.includes(String(r.id));
    const c = color ? color(r) : "";
    const tag = key ? "button" : "div";
    return `<${tag} class="hbar ${key ? "pickable" : ""} ${on ? "on" : ""} ${key && sel.length && !on ? "dim" : ""}" ${key ? `data-sf="${key}:${esc(r.id)}"` : ""}
      data-tip="${esc(`${r.label}: ${money(r.total)} from ${num(r.count)} gifts, ${pct(r.total, total)} of the total`)}">
      <div><div class="hl"><span>${on ? `<i class="ph-fill ph-check-circle tick"></i>` : c ? `<i class="sw" style="background:${c}"></i>` : ""}${esc(r.label)}</span><span class="sub">${pct(r.total, total)}</span></div>
      <div class="track2"><span style="width:${(r.total / max) * 100}%;${c ? `background:${c}` : ""}"></span></div></div>
      <div class="amt">${kmoney(r.total)}<div class="sub">${knum(r.count)} gifts</div></div></${tag}>`;
  }).join("");
}

// Gift size: each band's share of gifts next to its share of dollars
function bandChart(bands, count, total) {
  const sel = S.ocpf.st.bands;
  const max = Math.max(...bands.map((b) => Math.max(b.count / (count || 1), b.total / (total || 1))), 0.01);
  return `<div class="chart">${bands.map((b) => {
    const on = sel.includes(String(b.id));
    return `<button class="hbar pickable band ${on ? "on" : ""} ${sel.length && !on ? "dim" : ""}" data-sf="bands:${b.id}"
      data-tip="${esc(`${b.label}: ${num(b.count)} gifts (${pct(b.count, count)}), ${money(b.total)} (${pct(b.total, total)})`)}">
      <div><div class="hl"><span>${on ? `<i class="ph-fill ph-check-circle tick"></i>` : ""}${esc(b.label)}</span></div>
        <div class="track2 thin"><span style="width:${(b.count / (count || 1) / max) * 100}%;background:var(--bar-2)"></span></div>
        <div class="track2 thin"><span style="width:${(b.total / (total || 1) / max) * 100}%"></span></div></div>
      <div class="amt"><span class="sub">${pct(b.count, count)}</span> · ${pct(b.total, total)}</div></button>`;
  }).join("")}
  <div class="legend"><span style="--c:var(--bar-2)">Share of gifts</span><span style="--c:var(--bar)">Share of dollars</span></div></div>`;
}

// A ranked list with a share column; shows 12 rows until opened up
function topTable(id, title, rows, total, hint, attrs, sub, plainSub) {
  const open = S.ocpf.show[id];
  const list = rows.slice(0, open ? 100 : 12);
  const max = Math.max(1, ...rows.map((r) => r.total));
  return `<div class="sec"><h3>${esc(title)}${hint ? `<span class="hint">${esc(hint)}</span>` : ""}</h3>
    ${list.length ? `<table class="t ranked"><colgroup><col style="width:30px"><col><col style="width:68px"><col style="width:108px"></colgroup><thead><tr><th class="r">#</th><th>Name</th><th class="r">Gifts</th><th class="r">Total</th></tr></thead><tbody>
    ${list.map((r, i) => `<tr class="click" ${attrs(r)}><td class="r rank">${i + 1}</td>
      <td><div class="nm">${esc(r.name || "(no name)")}</div>${sub ? `<div class="sub">${plainSub ? sub(r) : esc(sub(r))}</div>` : ""}<div class="track2 thin"><span style="width:${(r.total / max) * 100}%"></span></div></td>
      <td class="r">${num(r.gifts)}</td><td class="r">${money(r.total)}<div class="sub">${pct(r.total, total)}</div></td></tr>`).join("")}
    </tbody></table>${rows.length > 12 ? `<button class="btn more" data-more="${id}">${open ? "Show fewer" : `Show top ${rows.length}`}</button>` : ""}` : `<div class="d-sub">None</div>`}</div>`;
}

// Monthly stacked bars by kind of donor, one y-axis
// Four even gridline steps on round numbers
function niceStep(v) {
  const raw = v / 4, p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw) || raw;
}
// Gridline labels: exact and short ($2.5k, $1.25M, 7.5k), no trailing zeros
function axisMoney(v) { return v >= 1e6 ? `$${+(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${+(v / 1e3).toFixed(2)}k` : `$${+v.toFixed(2)}`; }
function axisNum(v) { return v >= 1e6 ? `${+(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `${+(v / 1e3).toFixed(2)}k` : (+v.toFixed(2)).toLocaleString(); }
function stackChart(months, metric, { legend = true } = {}) {
  const W = Math.max(360, Math.min(1400, (detailEl.clientWidth || 900) - 52 - 30)), H = 210;
  const pad = { l: 50, r: 6, t: 10, b: 24 };
  const vals = months.map((m) => (metric === "count" ? m.counts : m.byType));
  const totals = vals.map((v) => v.reduce((a, b) => a + b, 0));
  const stepV = niceStep(Math.max(1, ...totals));
  const max = stepV * 4;
  const fmt = metric === "count" ? knum : kmoney;
  const step = (W - pad.l - pad.r) / months.length;
  const bw = Math.max(3, Math.min(30, step * 0.64));
  const y = (v) => H - pad.b - (v / max) * (H - pad.t - pad.b);
  const ticks = [0, 1, 2, 3, 4].map((k) => k * stepV);
  const nowMonth = new Date().toISOString().slice(0, 7);
  const every = Math.ceil(months.length / Math.max(1, Math.floor((W - pad.l) / 64)));
  const roundTop = (x, yt, w, yb) => { const r = Math.min(4, w / 2, (yb - yt)); return `M${x},${yb}V${yt + r}Q${x},${yt} ${x + r},${yt}H${x + w - r}Q${x + w},${yt} ${x + w},${yt + r}V${yb}Z`; };
  const cols = months.map((m, i) => {
    const x = pad.l + i * step + (step - bw) / 2;
    const v = vals[i];
    const top = [3, 2, 1, 0].find((t) => v[t] > 0);
    let base = 0, segs = "";
    for (let t = 0; t < 4; t++) {
      if (!v[t]) continue;
      const yb = y(base) - (base ? 2 : 0), yt = y(base + v[t]);
      base += v[t];
      if (yb - yt < 0.5) continue;
      segs += t === top ? `<path d="${roundTop(x, yt, bw, yb)}" style="fill:${TYPE_C[t]}"/>` : `<rect x="${x}" y="${yt}" width="${bw}" height="${yb - yt}" style="fill:${TYPE_C[t]}"/>`;
    }
    const tipHtml = `<b>${esc(fmonthLong(m.month))}${m.month === nowMonth ? " so far" : ""}</b>` + [0, 1, 2, 3].map((t) => `<div class="tr"><span><i class="sw" style="background:${TYPE_C[t]}"></i>${esc(statsMeta?.types[t] || "")}</span><span>${fmt(v[t])}</span></div>`).join("")
      + `<div class="tr tot"><span>Total</span><span>${metric === "count" ? num(totals[i]) + " gifts" : money(totals[i])}</span></div>`;
    return `<g class="col" data-tiphtml="${esc(tipHtml)}"><rect class="hit" x="${pad.l + i * step}" y="${pad.t}" width="${step}" height="${H - pad.t - pad.b}"/>${segs}
      ${i % every === 0 ? `<text class="axis" x="${pad.l + i * step + step / 2}" y="${H - 6}" text-anchor="middle">${esc(fmonth(m.month))}</text>` : ""}</g>`;
  }).join("");
  return `<div class="chart"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${ticks.map((v) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${pad.l - 8}" y="${y(v) + 3}" text-anchor="end">${(metric === "count" ? axisNum : axisMoney)(v)}</text>`).join("")}
    ${cols}</svg>
    ${legend ? `<div class="legend">${(statsMeta?.types || []).map((l, t) => `<span style="--c:${TYPE_C[t]}">${esc(l)}</span>`).join("")}</div>` : ""}</div>`;
}

detailEl.addEventListener("click", (e) => {
  const sf = e.target.closest("[data-sf]");
  if (sf) { const [k, v] = splitOnce(sf.dataset.sf); toggle(S.ocpf.st[k], v); statsChanged(true); return; }
  const ss = e.target.closest("[data-sset]");
  if (ss) { const [k, v] = splitOnce(ss.dataset.sset); S.ocpf.st[k] = S.ocpf.st[k] === v ? "" : v; statsChanged(true); return; }
  const mt = e.target.closest("[data-metric]");
  if (mt && lastStats) { S.ocpf.metric = mt.dataset.metric; drawDash(lastStats); return; }
  const more = e.target.closest("[data-more]");
  if (more && lastStats) { S.ocpf.show[more.dataset.more] = !S.ocpf.show[more.dataset.more]; drawDash(lastStats); }
});
window.addEventListener("resize", debounce(() => { if (S.current?.kind === "stats" && lastStats && detailEl.querySelector(".dash")) drawDash(lastStats); }, 200));

// ---------- One donor ----------
async function donorDetail(id) {
  const d = await load(detailEl, () => api.q("statsDonor", { id: Number(id) }), "Finding every gift");
  if (!d) return;
  const TYPE_ONE = ["Individual", "Committee", "Union or association", "Business"];
  const parties = {};
  for (const r of d.recipients) parties[r.party] = (parties[r.party] || 0) + r.total;
  detailEl.innerHTML = `
    ${backLink()}
    <div class="d-head"><div class="grow">
      <div class="eyebrow"><span>${d.kind === "org" ? "Organization giving" : "Donor"}</span>${d.city ? `<span>${esc(d.city)}</span>` : ""}</div>
      <div class="d-title">${esc(d.name)}</div>
      <div class="d-sub">${d.occupations.slice(0, 3).map(esc).join(", ")}</div>
      ${d.employers.length ? `<div class="chips" style="margin-top:8px">${d.employers.slice(0, 6).map((e) => `<button class="chip" data-go="employer:${e.id}"><i class="ph-light ph-buildings"></i>${esc(e.name)}</button>`).join("")}</div>` : ""}
    </div></div>
    <div class="sec"><div class="cards">
      <div class="card"><div class="k">Given</div><div class="v">${kmoney(d.total)}</div><div class="s">2025 to now, itemized</div></div>
      <div class="card"><div class="k">Gifts</div><div class="v">${num(d.giftCount)}</div><div class="s">to ${d.recipients.length} committees</div></div>
      <div class="card"><div class="k">To Democrats</div><div class="v">${pct(parties.D || 0, d.total)}</div><div class="s">Republicans ${pct(parties.R || 0, d.total)}</div></div>
    </div></div>
    <div class="sec"><h3>Who got it <span>${d.recipients.length}</span></h3><table class="t"><thead><tr><th>Committee</th><th class="r">Gifts</th><th class="r">Total</th></tr></thead><tbody>
      ${d.recipients.map((r) => `<tr class="click" data-go="filer:${r.cpfId}"><td>${partyDot(PARTY_NAME[r.party])}${esc(r.name)}<div class="sub">${esc(r.office)}</div></td><td class="r">${r.gifts}</td><td class="r">${money(r.total)}</td></tr>`).join("")}
    </tbody></table></div>
    <div class="sec"><details ${d.giftCount <= 40 ? "open" : ""}><summary>${d.giftCount} gifts${d.giftCount > d.gifts.length ? `, latest ${d.gifts.length} shown` : ""}</summary>
      <table class="t" style="margin-top:8px"><thead><tr><th>Date</th><th>To</th><th>As</th><th class="r">Amount</th></tr></thead><tbody>
      ${d.gifts.map((g) => `<tr class="click" data-go="filer:${g.cpfId}"><td>${fdate(g.date)}</td><td>${esc(g.recipient)}</td><td class="sub">${TYPE_ONE[g.type]}</td><td class="r">${money(g.amount)}</td></tr>`).join("")}
      </tbody></table></details></div>
    <div class="d-sub small" style="margin-top:14px">Grouped by name${d.kind === "org" ? "" : " and city"}. Other spellings of the same donor show up as separate donors.</div>`;
}

// ---------- One employer, inside the current filters ----------
async function employerDetail(id) {
  const r = await load(detailEl, () => Promise.all([api.q("statsName", { kind: "employer", id: Number(id) }), api.q("stats", statsArgs({ employerId: Number(id), limit: 40 }))]), "Adding up the gifts");
  if (!r) return;
  const [name, d] = r;
  detailEl.innerHTML = `
    ${backLink()}
    <div class="d-head"><div class="grow">
      <div class="eyebrow"><span>Employer of donors</span></div>
      <div class="d-title">${esc(name)}</div>
      <div class="d-sub">Gifts from people who list this employer · ${esc(statsSummary())}</div>
    </div><div class="d-actions"><button class="btn" id="empfilter" title="Filter the statewide stats to this employer"><i class="ph-light ph-funnel"></i>Filter stats</button></div></div>
    <div class="sec"><div class="cards">
      <div class="card"><div class="k">Given</div><div class="v">${kmoney(d.total)}</div><div class="s">${num(d.count)} gifts</div></div>
      <div class="card"><div class="k">Donors</div><div class="v">${num(d.donors)}</div><div class="s">people</div></div>
      <div class="card"><div class="k">Typical gift</div><div class="v">${d.median > 1000 ? "More than $1,000" : money(d.median)}</div><div class="s">${d.recipients} committees</div></div>
    </div></div>
    ${d.count ? `<div class="sec"><h3>Month by month<span class="hint">Dollars from people at this employer</span></h3>${stackChart(d.months, "amount", { legend: false })}</div>
    <div class="dgrid">
      <div class="sec"><h3>Recipient's party</h3><div class="chart">${hbars(d.parties.filter((p) => p.count), d.total, { color: (x) => PARTY_C[x.id] })}</div></div>
      <div class="sec"><h3>Where it went</h3><div class="chart">${hbars([...d.offices].sort((a, b) => b.total - a.total), d.total)}</div></div>
    </div>
    <div class="dgrid">
      <div class="sec"><h3>Top recipients</h3>${miniTable(d.topRecipients, (x) => `data-go="filer:${x.cpfId}"`, (x) => `${partyDot(PARTY_NAME[x.party])}${esc(x.office)}`)}</div>
      <div class="sec"><h3>Top donors here</h3>${miniTable(d.topDonors, (x) => `data-go="donor:${x.id}"`, (x) => esc(x.city))}</div>
    </div>` : `<div class="loading">No gifts from this employer inside the current filters</div>`}`;
  $("#empfilter").onclick = () => { S.ocpf.st.employer = name; statsChanged(true); };
  wireChart();
}
const miniTable = (rows, attrs, sub) => `<table class="t"><tbody>${rows.slice(0, 25).map((x) => `<tr class="click" ${attrs(x)}><td><div class="nm">${esc(x.name)}</div><div class="sub">${sub(x)}</div></td><td class="r">${num(x.gifts)}</td><td class="r">${money(x.total)}</td></tr>`).join("")}</tbody></table>`;

boot();
