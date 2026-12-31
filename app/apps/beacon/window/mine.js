// Shared by every Beacon tab: member faces, My reps (the people you work for
// or follow), and Export. Loaded before beacon.js; everything here is called
// after the page has booted, so it can use beacon.js helpers (api, esc, $).
"use strict";

// =====================================================================
// Member faces
// =====================================================================
// Anywhere a member appears, faceHTML(code) puts a round photo (initials until
// it loads). The service fetches photos from malegislature.gov once and keeps
// them on disk, so after the first time they show instantly.
const FACES = new Map(); // member code -> file URL, or "" when there's none
const initials = (name) => String(name || "").replace(/\b(Jr|Sr|II|III|IV)\b\.?/g, "").split(/[\s.,]+/).filter((w) => /^[A-Z]/.test(w)).map((w) => w[0]).filter((_, i, a) => i === 0 || i === a.length - 1).join("");
function faceHTML(code, name, size = 28, extra = "") {
  const role = mineRole(code);
  const url = FACES.get(code);
  return `<span class="face${url ? " has" : ""}${role ? ` mine ${role}` : ""} ${extra}" data-face="${esc(code)}" style="--s:${size}px${url ? `;background-image:url('${esc(url)}')` : ""}" aria-hidden="true">${url ? "" : esc(initials(name))}</span>`;
}
let faceAsk = null;
function paintFaces() {
  const els = [...document.querySelectorAll("[data-face]:not(.has)")];
  const want = [...new Set(els.map((e) => e.dataset.face))].filter((c) => !FACES.has(c));
  const draw = () => {
    for (const el of document.querySelectorAll("[data-face]:not(.has)")) {
      const url = FACES.get(el.dataset.face);
      if (url) { el.style.backgroundImage = `url('${url}')`; el.classList.add("has"); el.textContent = ""; }
    }
  };
  if (!want.length || !api.photos) return draw();
  want.forEach((c) => FACES.set(c, ""));
  api.photos(want).then((map) => { for (const c of want) FACES.set(c, map[c] || ""); draw(); })
    .catch(() => want.forEach((c) => FACES.delete(c)));
}
// Paint new faces whenever a pane redraws
const faceWatch = new MutationObserver(() => { clearTimeout(faceAsk); faceAsk = setTimeout(() => { paintFaces(); addExportButtons(); }, 40); });

// =====================================================================
// My reps
// =====================================================================
// Your representative and senator (one each), plus anyone else you follow.
// They glow everywhere a member shows up, and the network map centers on them.
// Pick them by name, or find them from an address: the Census geocoder turns
// it into a map point and the district shapes give the seats (findReps below).
const MINE = { rep: null, senator: null, following: [] };
const ROLE_LABEL = { rep: "Your representative", senator: "Your senator", following: "Following" };
function mineRole(code) {
  if (!code) return null;
  if (code === MINE.rep) return "rep";
  if (code === MINE.senator) return "senator";
  return MINE.following.includes(code) ? "following" : null;
}
const mineCodes = () => [MINE.rep, MINE.senator, ...MINE.following].filter(Boolean);
const hasMine = () => mineCodes().length > 0;
let mineLoaded = null;
function loadMine() {
  mineLoaded = (async () => { try { Object.assign(MINE, await window.beacon.myReps()); } catch {} })();
  return mineLoaded;
}
// Your rep's and senator's districts with their towns, from the public data
// worker. The District map, Town finance, Local aid and Elections open on them.
let mineDist = null;
function myDistricts() {
  if (!mineDist) {
    mineDist = (async () => {
      await (mineLoaded || loadMine());
      if (!MINE.rep && !MINE.senator) return { house: null, senate: null };
      try { return await window.atlasHost.q("districts.mine", { rep: MINE.rep, senator: MINE.senator }); }
      catch { return { house: null, senate: null }; }
    })();
  }
  return mineDist;
}
window.myDistricts = myDistricts;
window.addEventListener("mine-changed", () => { mineDist = null; });
async function saveMine(patch) {
  const next = { ...MINE, ...patch };
  // One role per person: making someone your rep takes them off Following
  for (const c of [next.rep, next.senator]) if (c) next.following = next.following.filter((x) => x !== c);
  Object.assign(MINE, await api.setMyReps(next));
  window.dispatchEvent(new CustomEvent("mine-changed"));
}
const mineBadge = (code) => { const r = mineRole(code); return r ? `<span class="minebadge ${r}" title="${ROLE_LABEL[r]}"><i class="ph-fill ph-star"></i>${r === "following" ? "" : ROLE_LABEL[r].replace("Your ", "")}</span>` : ""; };

// Buttons on a member's page: make them your rep or senator, or follow them
function mineControls(m) {
  const r = mineRole(m.member_code);
  const main = m.branch === "Senate" ? "senator" : "rep";
  return `<div class="minectl">
    <button class="btn ${r === main ? "on" : ""}" data-mine="${main}" title="${r === main ? "Click to unset" : `Set as ${ROLE_LABEL[main].toLowerCase()}`}"><i class="${r === main ? "ph-fill" : "ph-light"} ph-star"></i>${r === main ? ROLE_LABEL[main] : main === "rep" ? "My representative" : "My senator"}</button>
    ${r === main ? "" : `<button class="btn ${r === "following" ? "on" : ""}" data-mine="following" title="${r === "following" ? "Stop following" : "Follow this member: they're highlighted everywhere"}"><i class="${r === "following" ? "ph-fill" : "ph-light"} ph-eye"></i>${r === "following" ? "Following" : "Follow"}</button>`}
  </div>`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-mine]");
  if (!b) return;
  const code = b.closest("[data-member]")?.dataset.member;
  if (!code) return;
  const role = b.dataset.mine, cur = mineRole(code);
  if (role === "following") {
    await saveMine({ following: cur === "following" ? MINE.following.filter((c) => c !== code) : [...MINE.following, code] });
  } else {
    await saveMine({ [role]: cur === role ? null : code });
  }
  // Redraw whatever is showing so the glow follows
  if (S.current?.kind === "member") open("member", S.current.id, { push: false });
  if (S.tab === "mine") drawMineList();
  else if (S.tab === "people" && S.people.mode === "members") drawPeopleRows();
});

// ---------- The My reps tab ----------
function renderMyReps() {
  listEl.innerHTML = `<div class="mine-pane">
    <div class="mine-intro">The people you work for, or keep an eye on. They're highlighted everywhere in Beacon, and the Network map centers on them.</div>
    <div class="mineslot"><h3>Find from an address <span class="hint">Or paste coordinates from a map</span></h3>
      <form id="minefind" class="minefind"><label class="field grow"><i class="ph-light ph-map-pin"></i><input id="mineaddr" placeholder="Street, city or town" autocomplete="off" spellcheck="false"></label><button class="btn" type="submit">Find</button></form>
      <div id="minefound"></div></div>
    <div id="minelist">${loading()}</div></div>`;
  drawMineList();
  if (!S.current) {
    const first = mineCodes()[0];
    if (first) open("member", first, { push: false });
    else detailEl.innerHTML = blank("star", "Pick your representative and senator on the left. Their bills, hearings and votes show up here");
  }
}

async function drawMineList() {
  const el = $("#minelist");
  if (!el) return;
  const codes = mineCodes();
  let people = [];
  if (codes.length) people = await api.q("legislators", { codes }).catch(() => []);
  const byCode = new Map(people.map((p) => [p.member_code, p]));
  const card = (code, role) => {
    const p = byCode.get(code);
    if (!p) return "";
    return `<div class="minecard ${role}" data-go="member:${esc(code)}" data-member="${esc(code)}">
      ${faceHTML(code, p.name, 46)}
      <div class="grow"><div class="ttl">${esc(p.name)}</div><div class="sub">${partyDot(p.party)}${esc(p.party || "Unenrolled")} · ${esc(p.district)}</div></div>
      <button class="x" data-unmine="${role}" title="Remove"><i class="ph-light ph-x"></i></button></div>`;
  };
  const slot = (role, title, branch) => `<div class="mineslot"><h3>${title}</h3>${MINE[role] ? card(MINE[role], role)
    : `<label class="field"><i class="ph-light ph-magnifying-glass"></i><input data-find="${role}" data-branch="${branch}" placeholder="Type their name or district" autocomplete="off" spellcheck="false"></label><div class="finds" data-finds="${role}"></div>`}</div>`;
  el.innerHTML = slot("rep", "Your representative", "House") + slot("senator", "Your senator", "Senate")
    + `<div class="mineslot"><h3>Also following <span class="hint">Anyone you track closely</span></h3>${MINE.following.map((c) => card(c, "following")).join("")}
      <label class="field"><i class="ph-light ph-plus"></i><input data-find="following" data-branch="" placeholder="Add a member by name" autocomplete="off" spellcheck="false"></label><div class="finds" data-finds="following"></div></div>`;
  markSelected();
}

// Typing a name in a My reps slot: up to six members to pick from
let findTimer = null;
document.addEventListener("input", (e) => { clearTimeout(findTimer); findTimer = setTimeout(() => findMembers(e), 160); });
async function findMembers(e) {
  const inp = e.target.closest("#list [data-find]");
  if (!inp) return;
  const out = $(`[data-finds="${inp.dataset.find}"]`);
  const q = inp.value.trim();
  if (q.length < 2) { out.innerHTML = ""; return; }
  // Both chambers: typing a senator's name in the representative box still
  // finds them (the slot's own chamber first), and picking files them right
  const want = inp.dataset.branch;
  const list = (await api.q("legislators", { q }).catch(() => []))
    .sort((a, b) => (b.branch === want) - (a.branch === want));
  out.innerHTML = list.slice(0, 8).map((l) => `<button class="findrow" data-pick="${esc(l.member_code)}" data-pick-branch="${esc(l.branch)}">${faceHTML(l.member_code, l.name, 26)}<span class="grow"><b>${esc(l.name)}</b><span class="sub">${esc(l.branch === "Senate" ? "Senator" : "Representative")}, ${esc(l.district)}${want && l.branch !== want ? ` (goes in Your ${l.branch === "Senate" ? "senator" : "representative"})` : ""}</span></span></button>`).join("")
    || `<div class="sub" style="padding:6px 2px">No member matches "${esc(q)}". Try part of a last name or the district, like "Suffolk"</div>`;
}
document.addEventListener("click", async (e) => {
  const pick = e.target.closest("#list [data-pick]");
  if (pick) {
    let role = pick.closest(".mineslot").querySelector("[data-find]")?.dataset.find;
    if (!role) return;
    if (role !== "following") role = pick.dataset.pickBranch === "Senate" ? "senator" : "rep";
    const code = pick.dataset.pick;
    await saveMine(role === "following" ? { following: [...MINE.following, code] } : { [role]: code });
    drawMineList();
    open("member", code);
    return;
  }
  const un = e.target.closest("#list [data-unmine]");
  if (un) {
    e.stopPropagation();
    const code = un.closest("[data-member]").dataset.member, role = un.dataset.unmine;
    await saveMine(role === "following" ? { following: MINE.following.filter((c) => c !== code) } : { [role]: null });
    drawMineList();
  }
});

// ---------- Find my reps from an address ----------
// The address goes to the Census geocoder (main process), the point to the
// district shapes (public data worker). Nothing is saved until you click Use.
let foundReps = null;
document.addEventListener("submit", async (e) => {
  if (e.target.id !== "minefind") return;
  e.preventDefault();
  const out = $("#minefound"), text = $("#mineaddr").value.trim();
  if (!text) return;
  out.innerHTML = loading("Looking up the address");
  try {
    const { matches } = await api.geocode(text);
    if (!matches.length) { out.innerHTML = `<div class="sub findmsg">No Massachusetts address matches "${esc(text)}". Try adding the city or town, or the ZIP code.</div>`; return; }
    if (matches.length === 1) return placeReps(matches[0]);
    out.innerHTML = `<div class="sub findmsg">${matches.length} addresses match. Which one?</div>` + matches.map((m, i) => `<button class="findrow" data-addr="${i}"><i class="ph-light ph-map-pin"></i><span class="grow">${esc(m.address)}</span></button>`).join("");
    out.onclick = (ev) => { const b = ev.target.closest("[data-addr]"); if (b) { out.onclick = null; placeReps(matches[+b.dataset.addr]); } };
  } catch (err) { out.innerHTML = `<div class="err">${esc(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""))}</div>`; }
});
async function placeReps(m) {
  const out = $("#minefound");
  out.innerHTML = loading("Finding the districts");
  let r;
  try { r = await window.atlasHost.q("districts.locate", { lon: m.lon, lat: m.lat }); }
  catch (err) { out.innerHTML = `<div class="err">Couldn't read the district map: ${esc(err.message)}</div>`; return; }
  foundReps = { rep: r.house?.member || null, senator: r.senate?.member || null };
  const line = (label, x) => !x ? `<div class="sub">${label}: outside every district on the map</div>`
    : `<div class="foundrow"${x.member ? ` data-go="member:${esc(x.member)}"` : ""}>${x.member ? faceHTML(x.member, x.rep, 26) : ""}<span class="grow"><b>${esc(x.vacant ? "Vacant seat" : x.rep || "")}</b><span class="sub">${label}, ${esc(x.name)}${x.near ? " (close to a district line, check the District map)" : ""}</span></span></div>`;
  const same = foundReps.rep === MINE.rep && foundReps.senator === MINE.senator;
  out.innerHTML = `<div class="found"><div class="sub">${esc(m.address)}</div>
    ${line("Representative", r.house)}${line("Senator", r.senate)}${line("Congress", r.congress)}
    ${foundReps.rep || foundReps.senator ? same ? `<div class="sub findmsg">These are already your rep and senator.</div>` : `<button class="btn" id="mineuse"><i class="ph-light ph-star"></i>Use as my representative and senator</button>` : ""}</div>`;
}
document.addEventListener("click", async (e) => {
  if (!e.target.closest("#mineuse") || !foundReps) return;
  const patch = {};
  if (foundReps.rep) patch.rep = foundReps.rep;
  if (foundReps.senator) patch.senator = foundReps.senator;
  await saveMine(patch);
  foundReps = null;
  $("#minefound").innerHTML = `<div class="sub findmsg">Saved. Your district now opens first on the District map, Town finance, Local aid and Elections.</div>`;
  drawMineList();
  if (patch.rep || patch.senator) open("member", patch.rep || patch.senator, { push: false });
});

// =====================================================================
// Export
// =====================================================================
// Every section heading and list count gets a small Export button. Lists with
// more rows than fit on screen register a data exporter (EXPORTERS) that
// fetches all of them; anything else is read straight off the page: tables
// cell by cell, and rows as name, details and the figures on the right.
const EXPORTERS = {}; // key -> async () => ({ name, rows: [objects] })
const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function toCSV(rows) {
  if (!rows.length) return "";
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return [cols.map(csvCell).join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n") + "\r\n";
}
const slug = (s) => String(s || "export").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "export";
// An element's text with a space between its pieces, so a name and the tag
// after it ("Ways and Means" + "reported out") don't run together in a cell
function tidy(el) {
  if (!el) return "";
  const parts = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) parts.push(walk.currentNode.nodeValue);
  return parts.join(" ").replace(/\s+/g, " ").replace(/ ([%,.;:)])/g, "$1").replace(/([($]) /g, "$1").trim();
}
// A row's name without the details and figures shown under or beside it
function nameText(el) {
  if (!el.querySelector(".sub, .side, .amt")) return tidy(el);
  const c = el.cloneNode(true);
  c.querySelectorAll(".sub, .side, .amt").forEach((x) => x.remove());
  return tidy(c);
}

// Rows read off the page under a section
function scrapeSection(sec) {
  const full = [...sec.querySelectorAll("*")].find((e) => typeof e._export === "function");
  if (full) return full._export();
  const table = sec.querySelector("table");
  if (table) {
    const heads = [...table.querySelectorAll("thead th")].map((th, i) => tidy(th) || `Column ${i + 1}`);
    const out = [...table.querySelectorAll("tbody tr")].map((tr) => {
      const o = {};
      [...tr.children].forEach((td, i) => {
        const key = heads[i] || (i === 0 ? "Name" : `Column ${i + 1}`);
        const nm = td.querySelector(".nm"), sub = td.querySelector(".sub");
        if (nm && sub) { o[key] = tidy(nm); o[`${key} details`] = tidy(sub); } else o[key] = tidy(td);
      });
      return o;
    });
    // A column with no heading and nothing in it (a bar drawn in a cell) is left out
    for (const k of new Set(out.flatMap((o) => Object.keys(o)))) if (/^Column \d+$/.test(k) && out.every((o) => !o[k])) for (const o of out) delete o[k];
    return out;
  }
  const rows = [...sec.querySelectorAll(".row, .hbar, .nrow, .minecard, .chip[data-go]")];
  return rows.map((r) => {
    const o = {};
    const num = r.querySelector(".num");
    if (num) o.Number = tidy(num);
    const ttl = r.querySelector(".ttl, b, .nm") || r.querySelector("div > div") || r;
    o.Name = nameText(ttl);
    const subs = [...r.querySelectorAll(".sub")].filter((s) => !s.closest(".side, .amt")).map(tidy).filter(Boolean);
    if (subs.length) o.Details = subs.join(" | ");
    const side = r.querySelector(".side, .amt");
    if (side) o.Figures = tidy(side);
    const go = r.dataset.go || r.querySelector("[data-go]")?.dataset.go;
    if (go) o.ID = go.slice(go.indexOf(":") + 1);
    return o;
  }).filter((o) => o.Name);
}

async function runExport(btn) {
  const key = btn.dataset.export;
  let name, rows;
  try {
    if (key && EXPORTERS[key]) ({ name, rows } = await EXPORTERS[key]());
    else {
      const sec = btn.closest(".sec, .pane, .netinfo");
      const onBoard = !!btn.closest("#board");
      // A list on the left is named for its tab and count, not for whatever page is open beside it
      const inList = !!btn.closest("#list");
      const title = (inList ? tidy(btn.parentElement) : tidy(sec?.querySelector("h3")) || tidy(document.querySelector(".d-title"))) || "Beacon";
      const where = onBoard ? tidy(document.querySelector("#tabs [data-ptab].on"))
        : inList ? tidy(document.querySelector("#tabs [data-tab].on")) || S.tab
          : tidy(document.querySelector("#detail .d-title")) || S.tab;
      name = `${where} ${title}`.slice(0, 80);
      rows = sec ? scrapeSection(sec) : [];
    }
  } catch (err) { toast(`Couldn't export: ${err.message}`); return; }
  if (!rows || !rows.length) { toast("Nothing to export here"); return; }
  // A save that fails (the file is open in Excel, a folder that can't be written) says so
  let r;
  try { r = await api.exportFile(`${slug(name)}.csv`, toCSV(rows)); }
  catch (err) { toast(`Couldn't save the file: ${String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")}`); return; }
  if (r && r.ok) toast(`Saved ${rows.length.toLocaleString()} rows to ${r.file.split(/[\\/]/).pop()}`, r.file);
}
const exportIcon = (key) => `<button class="xport" ${key ? `data-export="${key}"` : ""} title="Export these rows as a spreadsheet (CSV)"><i class="ph-light ph-download-simple"></i></button>`;
// Section headings with rows under them get the button; so do list counts
// (a redraw can replace a heading's insides, so this looks for the button
// itself rather than remembering which headings had one)
const LIST_EXPORT = { bcount: "bills" };
function addExportButtons() {
  for (const h of document.querySelectorAll("#detail .sec > h3, #list .count, #board .sec > h3")) {
    if (h.querySelector(":scope > .xport")) continue;
    const sec = h.closest(".sec") || h.closest(".pane");
    if (!sec.querySelector("table, .row, .hbar, .chip[data-go], .minecard, [data-x-rows]")) continue;
    h.insertAdjacentHTML("beforeend", exportIcon(LIST_EXPORT[h.id] || ""));
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest(".xport");
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  runExport(b);
});

// A short message at the bottom; click it to show the file in its folder
let toastEl = null;
function toast(text, file) {
  if (!toastEl) { toastEl = document.createElement("div"); toastEl.className = "toast"; document.body.appendChild(toastEl); }
  toastEl.innerHTML = `${esc(text)}${file ? ` <a>Show in folder</a>` : ""}`;
  toastEl.onclick = file ? () => api.reveal(file) : null;
  toastEl.classList.add("on");
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(() => toastEl.classList.remove("on"), 5000);
}
