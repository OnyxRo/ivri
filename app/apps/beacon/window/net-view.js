// Network tab for Beacon Hill Data: an Obsidian-style cluster map.
// Members mode links legislators by cosponsored bills, roll call votes, shared
// donors, committee seats or lobbyists (when ma_lobbying.db has rows). Issues mode links keywords to each other and to
// the members who sponsor bills about them; typed words join the map live.
// My network puts you at the center with your People contacts, each linked to
// the members, committees and offices they work for or with (my-network.js).
// Graphs and Louvain clusters come from the worker (apps/beacon/network.js).
// Uses helpers from beacon.js ($, esc, S, picker, multiSeg, ...) at call time.

const NET_KW_KEY = "beacon.net.keywords";
const CLUSTER_COLORS = ["#7c6fe0", "#e0795f", "#3fa58b", "#d9a23b", "#4c8fd6", "#c35d9b", "#7aa83f", "#d35f5f",
  "#3aa6b9", "#a07fcf", "#b88a5a", "#5f7fb8", "#8fa34a", "#cf7aa8"];
const REGION_LIST = ["Boston area", "Northeast", "Central", "Southeast", "West"];
const LINKS = [["cosponsor", "Cosponsored bills"], ["votes", "Roll call votes"], ["donors", "Shared donors"], ["committees", "Committees"], ["lobbying", "Lobbyists"]];
// "Lobbyists" only shows once ma_lobbying.db has rows (the worker reports it with every map)
const linkChoices = () => LINKS.filter(([v]) => v !== "lobbying" || NET.lobbyAvailable || NET.link === "lobbying");
const linkSeg = () => linkChoices().map(([v, l]) => `<button data-v="${v}" class="${NET.link === v ? "on" : ""}">${esc(l)}</button>`).join("");
const DONOR_KINDS = [["individual", "Individuals"], ["committee", "PACs"], ["union", "Unions"], ["business", "Businesses"]];
const NET_STAGES = [["", "Any stage"], ["active", "Still moving"], ["stopped", "Stopped"], ["law", "Signed into law"]];
const NET_SINCE = [["", "Whole session"], ["2025", "Filed in 2025"], ["2026", "Filed in 2026"], ["90", "Filed in the last 90 days"]];

const readKeywords = () => { try { const v = JSON.parse(localStorage.getItem(NET_KW_KEY)); return Array.isArray(v) && v.length ? v : null; } catch { return null; } };
const saveKeywords = (list) => { try { localStorage.setItem(NET_KW_KEY, JSON.stringify(list)); } catch {} };

const NET = {
  mode: "people", link: "cosponsor",
  chambers: [], parties: [], regions: [], committees: [], leadersOnly: false,
  stage: "", since: "", role: "any", donorTypes: [], showDonors: false,
  topK: 6, resolution: 1, hideLonely: true, colorBy: "cluster", labels: "auto",
  keywords: null, showMembers: true, minBills: 3, perMember: 3,
  minRecipients: 3, showClients: true, lobbyAvailable: false, minConf: 0,
  data: null, graph: null, token: 0, sel: null, focusCluster: null, hover: null, justAdded: null,
};

function netArgs() {
  const f = NET;
  const stages = f.stage ? [f.stage] : [];
  let since = "", until = "";
  if (f.since === "2025") { since = "2025-01-01"; until = "2025-12-31"; }
  else if (f.since === "2026") { since = "2026-01-01"; }
  else if (f.since === "90") { since = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10); }
  const common = { chambers: f.chambers, parties: f.parties, regions: f.regions, committees: f.committees, leadersOnly: f.leadersOnly,
    stages, since, until, role: f.role, topK: f.topK, resolution: f.resolution, hideLonely: f.hideLonely };
  if (f.mode === "issues") return { ...common, keywords: f.keywords, showMembers: f.showMembers, minBills: f.minBills, perMember: f.perMember };
  return { ...common, link: f.link, donorTypes: f.donorTypes, showDonors: f.showDonors,
    minRecipients: f.minRecipients, showClients: f.showClients };
}

// ---------- Left pane: controls and cluster list ----------
function renderNetwork() {
  if (!NET.keywords) NET.keywords = readKeywords();
  const f = NET;
  if (f.mode === "mine") return renderMyNetwork();
  const people = f.mode === "people";
  const slider = (id, label, min, max, step, val, hint) => `<label class="slider"><span>${esc(label)}<b id="${id}v">${val}</b></span>
    <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}">${hint ? `<span class="hint">${esc(hint)}</span>` : ""}</label>`;
  const check = (id, label, on) => `<label class="check"><input type="checkbox" id="${id}" ${on ? "checked" : ""}><span>${esc(label)}</span></label>`;
  const sel = (id, opts, v) => `<select id="${id}">${opts.map(([k, l]) => `<option value="${k}" ${String(v) === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  const usesBills = !people || f.link === "cosponsor";

  listEl.innerHTML = `
    ${modeSeg()}
    ${people ? `
      <div class="strip-label"><span>Link members by</span></div>
      <div class="seg wrap" id="nlink">${linkSeg()}</div>` : `
      <div class="strip-label"><span>Keywords</span><span class="hint" id="nkwn"></span></div>
      <form class="kwadd" id="nkwform"><label class="field grow"><i class="ph-light ph-plus"></i><input id="nkw" placeholder="Add a word, like rent control" autocomplete="off" spellcheck="false"></label><button class="btn" type="submit">Add</button></form>
      <div class="hint kwhint">Separate alternatives with commas, and name it with a colon: <code>Water: drinking water, pfas</code></div>
      <div class="chips kws" id="nkws"></div>
      <div class="filters tight"><button class="btn" id="nkwreset" type="button">Reset to the 30 starting words</button></div>`}

    <div class="strip-label"><span>Who</span></div>
    <div class="filters tight">${multiSeg("nchamber", [["House", "House"], ["Senate", "Senate"]], f.chambers, "Both chambers")}</div>
    <div class="filters tight">${multiSeg("nparty", [["D", "Democrats"], ["R", "Republicans"], ["O", "Other"]], f.parties, "Any party")}</div>
    <div class="filters tight">${multiSeg("nregion", REGION_LIST.map((r) => [r, r]), f.regions, "Statewide")}</div>
    <div class="filters tight">${picker("ncomm")}${check("nlead", "Leadership only", f.leadersOnly)}</div>

    ${usesBills ? `<div class="strip-label"><span>Which bills</span></div>
    <div class="filters tight">${sel("nstage", NET_STAGES, f.stage)}${sel("nsince", NET_SINCE, f.since)}${sel("nrole", [["any", "Any sponsor"], ["primary", "Lead sponsors only"]], f.role)}</div>` : ""}
    ${people && f.link === "donors" ? `<div class="strip-label"><span>Which donors</span></div>
    <div class="filters tight">${multiSeg("ndonor", DONOR_KINDS, f.donorTypes, "All donors")}</div>
    <div class="filters tight">${check("nshowdonors", "Show the biggest shared donors as dots", f.showDonors)}</div>` : ""}
    ${people && f.link === "lobbying" ? `<div class="strip-label"><span>Which lobbyists</span></div>
    <div class="filters tight">${check("nclients", "Show clients and employers", f.showClients)}</div>` : ""}

    <div class="strip-label"><span>Map</span></div>
    ${!people ? slider("nminb", "Fewest matching bills to show a member", 1, 20, 1, f.minBills) + slider("nper", "Issues linked per member", 1, 6, 1, f.perMember) : ""}
    ${people && f.link === "lobbying" ? slider("nminr", "Fewest members a lobbyist gave to", 1, 30, 1, f.minRecipients) : ""}
    ${people && f.link !== "committees" && f.link !== "lobbying" ? slider("ntopk", "Lines per member", 1, 20, 1, f.topK, "Only changes how many lines are drawn, not the clusters") : ""}
    ${slider("nres", "Cluster size", 0.4, 2.4, 0.1, f.resolution, "Lower merges clusters, higher splits them")}
    <div class="filters tight">${!people ? check("nmembers", "Show members", f.showMembers) : ""}${check("nlonely", "Hide unlinked", f.hideLonely)}</div>
    <div class="filters tight"><span class="lbl">Color</span>${`<div class="seg" id="ncolor">${[["cluster", "Cluster"], ["party", "Party"], ["region", "Region"]].map(([v, l]) => `<button data-v="${v}" class="${f.colorBy === v ? "on" : ""}">${l}</button>`).join("")}</div>`}</div>
    <div class="filters tight"><label class="field grow"><i class="ph-light ph-crosshair"></i><input id="nfind" placeholder="Find a member, district or keyword on the map" autocomplete="off" spellcheck="false"></label></div>
    <div class="findres" id="nfindres" hidden></div>

    <div class="strip-label"><span>Clusters</span><span class="hint" id="nstat"></span><button class="btn" id="nexport" type="button" title="Save the lines on the map as a spreadsheet (CSV)"><i class="ph-light ph-download-simple"></i>Export</button></div>
    <div id="nclusters" class="clusters">${loading("Building the map")}</div>`;

  netStage();

  const rerun = () => loadNetwork();
  const redraw = () => { paintLegend(); paintClusters(); refreshGraph(); };
  wireModeSeg();
  if ($("#nlink")) $("#nlink").onclick = (e) => { const b = e.target.closest("button"); if (!b || b.dataset.v === f.link) return; f.link = b.dataset.v; f.sel = null; f.focusCluster = null; renderNetwork(); };
  if ($("#nchamber")) wireMultiSeg("nchamber", f.chambers, rerun);
  wireMultiSeg("nparty", f.parties, rerun);
  wireMultiSeg("nregion", f.regions, rerun);
  wirePicker("ncomm", { allLabel: "Any committee", noun: "committees", options: committeeOptions, selected: f.committees, onChange: rerun });
  if ($("#ndonor")) wireMultiSeg("ndonor", f.donorTypes, rerun);
  const onChange = (id, fn) => { const el = $(id); if (el) el.onchange = (e) => { fn(e.target); rerun(); }; };
  onChange("#nlead", (t) => { f.leadersOnly = t.checked; });
  onChange("#nstage", (t) => { f.stage = t.value; });
  onChange("#nsince", (t) => { f.since = t.value; });
  onChange("#nrole", (t) => { f.role = t.value; });
  onChange("#nshowdonors", (t) => { f.showDonors = t.checked; });
  onChange("#nclients", (t) => { f.showClients = t.checked; });
  onChange("#nmembers", (t) => { f.showMembers = t.checked; });
  onChange("#nlonely", (t) => { f.hideLonely = t.checked; });
  const range = (id, key) => {
    const el = $(id); if (!el) return;
    el.oninput = () => { $(id + "v").textContent = el.value; };
    el.onchange = () => { f[key] = +el.value; rerun(); };
  };
  range("#ntopk", "topK"); range("#nminr", "minRecipients"); range("#nres", "resolution"); range("#nminb", "minBills"); range("#nper", "perMember");
  $("#ncolor").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; f.colorBy = b.dataset.v; segOn("#ncolor", b); redraw(); };
  $("#nfind").oninput = debounce(() => findOnMap($("#nfind").value), 150);
  $("#nfind").onkeydown = (e) => { if (e.key === "Enter") findOnMap($("#nfind").value, true); if (e.key === "Escape") { $("#nfind").value = ""; findOnMap(""); $("#nfindres").hidden = true; } };
  $("#nfind").onfocus = () => findOnMap($("#nfind").value);
  $("#nfindres").onclick = (e) => { const b = e.target.closest("[data-netfind]"); if (b) selectNode(b.dataset.netfind, true); };
  $("#nclusters").onclick = (e) => {
    const c = e.target.closest("[data-cluster]");
    if (c) { const id = +c.dataset.cluster; f.focusCluster = f.focusCluster === id ? null : id; showCluster(f.focusCluster); paintClusters(); refreshGraph(); return; }
  };
  $("#nfit").onclick = () => NET.graph?.zoomToFit(500, 40);
  if ($("#nmine")) $("#nmine").onclick = () => focusMine(true);
  $("#nexport").onclick = () => exportLinks();
  paintMineButton();

  if (!people) {
    drawKeywords();
    $("#nkwform").onsubmit = (e) => { e.preventDefault(); addKeyword($("#nkw").value); };
    $("#nkws").onclick = (e) => {
      const x = e.target.closest("[data-kwx]");
      if (x) { removeKeyword(x.dataset.kwx); return; }
      const k = e.target.closest("[data-kw]");
      if (k) selectNode("kw:" + k.dataset.kw.toLowerCase(), true);
    };
    $("#nkwreset").onclick = () => { f.keywords = null; try { localStorage.removeItem(NET_KW_KEY); } catch {} renderNetwork(); };
  }
  loadNetwork();
}

// Members, Issues, or My network (you and your People contacts)
const modeSeg = () => `<div class="seg wide" id="nmode">${[["people", "users-three", "Members"], ["issues", "tag", "Issues"], ["mine", "address-book", "My network"]]
  .map(([v, icon, label]) => `<button data-v="${v}" class="${NET.mode === v ? "on" : ""}"><i class="ph-light ph-${icon}"></i>${label}</button>`).join("")}</div>`;
function wireModeSeg() {
  $("#nmode").onclick = (e) => { const b = e.target.closest("button"); if (!b || b.dataset.v === NET.mode) return; NET.mode = b.dataset.v; NET.sel = null; NET.selSet = null; NET.focusCluster = null; NET.mine = null; renderNetwork(); };
}

// Swap the right pane for the canvas
function netStage() {
  if (!$("#netstage")) detailEl.innerHTML = `<div class="netstage" id="netstage"><div id="netcanvas"></div><div class="netbusy" id="netbusy" hidden><span class="spin"></span><span id="netbusyt">Building the map</span></div><div class="netnote" id="netnote" hidden></div><div class="netinfo" id="netinfo" hidden></div><div class="netlegend" id="netlegend"></div><div class="netzoom"><button class="btn" id="nmine" title="Center on my reps" hidden><i class="ph-fill ph-star"></i>My reps</button><button class="btn" id="nfit" title="Fit the map"><i class="ph-light ph-arrows-out"></i></button></div></div>`;
}

// ---------- My network ----------
// You in the middle, your People contacts around you, and past them the
// members, committees and offices each one works for or with. Matching runs
// in the main process (beacon:my-network); a line's reason shows on hover.
const CONF_CHOICES = [["0", "Every link"], ["0.6", "Medium and high confidence"], ["0.85", "High confidence only"]];
const CONF_WORD = { high: "High", medium: "Medium", low: "Low" };
const confBadge = (lvl) => `<span class="conf ${esc(lvl)}">${esc(CONF_WORD[lvl] || lvl)}</span>`;

function renderMyNetwork() {
  const f = NET;
  listEl.innerHTML = `
    ${modeSeg()}
    <div class="hint mynote">You're in the middle. Each of your People contacts is linked to the members, committees and State House offices they work for or with, matched on this computer from their emails, name, company, title and People folders. Hover a line to see why.</div>
    <div class="strip-label"><span>Show</span></div>
    <div class="filters tight"><select id="nconf">${CONF_CHOICES.map(([k, l]) => `<option value="${k}" ${String(f.minConf) === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>
    <div class="filters tight"><label class="field grow"><i class="ph-light ph-crosshair"></i><input id="nfind" placeholder="Find a contact or member on the map" autocomplete="off" spellcheck="false"></label></div>
    <div class="findres" id="nfindres" hidden></div>
    <div class="strip-label"><span>Contacts on the map</span><span class="hint" id="nstat"></span><button class="btn" id="nexport" type="button" title="Save the links as a spreadsheet (CSV)"><i class="ph-light ph-download-simple"></i>Export</button></div>
    <div id="nmatched" class="clusters">${loading("Matching your contacts")}</div>`;
  netStage();
  wireModeSeg();
  $("#nconf").onchange = (e) => { f.minConf = +e.target.value; loadNetwork(); };
  $("#nfind").oninput = debounce(() => findOnMap($("#nfind").value), 150);
  $("#nfind").onkeydown = (e) => { if (e.key === "Enter") findOnMap($("#nfind").value, true); if (e.key === "Escape") { $("#nfind").value = ""; findOnMap(""); $("#nfindres").hidden = true; } };
  $("#nfindres").onclick = (e) => { const b = e.target.closest("[data-netfind]"); if (b) selectNode(b.dataset.netfind, true); };
  $("#nfit").onclick = () => NET.graph?.zoomToFit(500, 40);
  if ($("#nmine")) $("#nmine").onclick = () => focusMine(true);
  $("#nexport").onclick = () => exportLinks();
  paintMineButton();
  loadNetwork();
}

// The left list: every contact on the map, surest first, and how many were left off
function paintMatched() {
  const el = $("#nmatched"), d = NET.data; if (!el || !d || NET.mode !== "mine") return;
  const c = d.counts || {};
  const off = c.unmatched ? `<div class="d-sub mt">${c.unmatched.toLocaleString()} of your ${c.contacts.toLocaleString()} contacts are left off: nothing ties them to a member, committee or office${c.legUnmatched ? ` (${c.legUnmatched} of them have a Legislature address)` : ""}.</div>` : "";
  if (!c.contacts) { el.innerHTML = `<div class="d-sub">No People contacts yet. Import them in People, then come back.</div>`; return; }
  if (!d.matched.length) { el.innerHTML = `<div class="d-sub">None of your contacts could be linked${NET.minConf ? " at this confidence" : ""}.</div>${off}`; return; }
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  el.innerHTML = d.matched.map((m) => {
    const to = m.targets.map((t) => byId.get(t)?.label).filter(Boolean);
    return `<button class="nrow" data-netsel="${esc(m.node)}"><i class="sw" style="background:${contactColor(m.level)}"></i><span class="grow">${esc(m.name)}<span class="sub"> ${esc(to.slice(0, 2).join(", "))}${to.length > 2 ? ` +${to.length - 2}` : ""}</span></span>${confBadge(m.level)}</button>`;
  }).join("") + off;
}

const contactColor = (lvl) => (lvl === "high" ? cssVar("--accent") : lvl === "medium" ? hexA(cssVar("--accent"), 0.6) : hexA(cssVar("--accent"), 0.35));

// Keeps contacts on a ring around you and what they link to on a ring past them
function ringForce() {
  let nodes = [];
  const want = (n) => (n.kind === "contact" ? 140 : n.kind === "me" ? 0 : 300);
  const force = (alpha) => {
    for (const n of nodes) {
      if (n.kind === "me" || n.kind === "cluster") continue;
      const r = Math.hypot(n.x, n.y) || 1, k = ((want(n) - r) / r) * 0.12 * alpha;
      n.vx += n.x * k; n.vy += n.y * k;
    }
  };
  force.initialize = (ns) => { nodes = ns; };
  return force;
}

// One link's reasons, for the hover tip and the cards
const reasonList = (l) => (l.reasons || []).map((r) => `<div class="why">${esc(r)}</div>`).join("");

function myContactCard(n) {
  const close = `<button class="x" data-netclose title="Close"><i class="ph-light ph-x"></i></button>`;
  const links = NET.graph.graphData().links.filter((l) => l.contactLink && (l.source.id ?? l.source) === n.id).sort((a, b) => b.confidence - a.confidence);
  const work = [n.title, n.org].filter(Boolean).join(", ");
  return `${close}<div class="eyebrow">Your contact</div><div class="d-title sm">${esc(n.label)}</div>
    ${work ? `<div class="d-sub">${esc(work)}</div>` : ""}
    <div class="sec"><h3>Works for or with<span class="hint">Click a row to follow it</span></h3>${links.map((l) => {
      const t = l.target;
      return `<button class="nrow" data-netsel="${esc(t.id)}">${t.kind === "member" ? (photoUrl(t.id) ? `<img class="mini" src="${esc(photoUrl(t.id))}" alt="">` : partyDotCode(t.party)) : `<i class="sw" style="background:${nodeColor(t)}"></i>`}<span class="grow">${esc(t.label)}</span>${confBadge(l.level)}</button><div class="reasons">${reasonList(l)}</div>`;
    }).join("")}</div>
    <div class="acts"><button class="btn" data-contact="${esc(n.contactId)}"><i class="ph-light ph-address-book"></i>Open in People</button></div>`;
}

// A member, committee or office on My network: which of your contacts work with them, and why
function myTargetCard(n) {
  const close = `<button class="x" data-netclose title="Close"><i class="ph-light ph-x"></i></button>`;
  const links = NET.graph.graphData().links.filter((l) => l.contactLink && (l.target.id ?? l.target) === n.id).sort((a, b) => b.confidence - a.confidence);
  const head = n.kind === "member" ? `<div class="eyebrow">${esc(n.branch)} member</div><div class="d-title sm">${photoUrl(n.id) ? `<img class="face" src="${esc(photoUrl(n.id))}" alt="">` : partyDotCode(n.party)}${esc(n.label)}</div>
      <div class="d-sub">${esc(n.district || "")}${n.leader ? `<br>${esc(n.leader)}` : ""}</div>`
    : n.kind === "committee" ? `<div class="eyebrow">${esc(n.branch || "")} committee</div><div class="d-title sm">${esc(n.fullName || n.label)}</div>`
    : `<div class="eyebrow">State House office</div><div class="d-title sm">${esc(n.label)}</div>`;
  const act = n.kind === "member" ? `<a class="btn" data-go="member:${esc(n.id)}"><i class="ph-light ph-user"></i>Member page</a>`
    : n.kind === "committee" ? `<a class="btn" data-go="committee:${esc(n.code)}"><i class="ph-light ph-users-three"></i>Committee page</a>` : "";
  return `${close}${head}
    <div class="sec"><h3>Your contacts here<span class="hint">${links.length}</span></h3>${links.map((l) => `<button class="nrow" data-netsel="${esc(l.source.id)}"><i class="sw" style="background:${contactColor(l.source.level)}"></i><span class="grow">${esc(l.source.label)}</span>${confBadge(l.level)}</button><div class="reasons">${reasonList(l)}</div>`).join("")}</div>
    ${act ? `<div class="acts">${act}</div>` : ""}`;
}

function drawKeywords() {
  const el = $("#nkws"); if (!el) return;
  const kws = NET.keywords || NET.data?.defaults || [];
  const mine = kws.filter((k) => k.custom).length;
  $("#nkwn").textContent = kws.length ? `${kws.length} words${mine ? `, ${mine} yours` : ""}` : "";
  const count = new Map((NET.data?.nodes || []).filter((n) => n.kind === "keyword").map((n) => [n.label, n.bills]));
  el.innerHTML = kws.map((k) => `<span class="chip kw ${k.custom ? "mine" : ""} ${count.get(k.label) === 0 ? "none" : ""}" title="${esc(k.terms.join(", "))}"><button data-kw="${esc(k.label)}">${esc(k.label)}${count.has(k.label) ? `<span class="sub">${count.get(k.label)}</span>` : ""}</button><button data-kwx="${esc(k.label)}" title="Remove"><i class="ph-light ph-x"></i></button></span>`).join("");
}

function parseKeyword(text) {
  const s = String(text || "").trim();
  if (!s) return null;
  const i = s.indexOf(":");
  const label = (i > 0 ? s.slice(0, i) : s.split(",")[0]).trim();
  const terms = (i > 0 ? s.slice(i + 1) : s).split(",").map((t) => t.trim()).filter(Boolean);
  if (!label || !terms.length) return null;
  return { label: label.charAt(0).toUpperCase() + label.slice(1), terms, custom: true };
}
function addKeyword(text) {
  const kw = parseKeyword(text);
  if (!kw) return;
  const list = [...(NET.keywords || NET.data?.defaults || [])];
  const at = list.findIndex((k) => k.label.toLowerCase() === kw.label.toLowerCase());
  if (at >= 0) list[at] = kw; else list.push(kw);
  NET.keywords = list; saveKeywords(list);
  NET.justAdded = "kw:" + kw.label.toLowerCase();
  $("#nkw").value = "";
  drawKeywords();
  loadNetwork();
}
function removeKeyword(label) {
  const list = (NET.keywords || NET.data?.defaults || []).filter((k) => k.label !== label);
  NET.keywords = list; saveKeywords(list);
  if (NET.sel === "kw:" + label.toLowerCase()) { NET.sel = null; $("#netinfo").hidden = true; }
  drawKeywords();
  loadNetwork();
}

// ---------- Data ----------
async function loadNetwork() {
  const token = ++NET.token;
  const busy = $("#netbusy");
  if (busy) { busy.hidden = false; $("#netbusyt").textContent = NET.mode === "people" && NET.link === "donors" ? "Matching donors. The first time takes a few seconds" : "Building the map"; }
  let data;
  if (busy && NET.mode === "mine") $("#netbusyt").textContent = "Matching your contacts";
  try { data = NET.mode === "mine" ? await api.myNetwork({ minConfidence: NET.minConf }) : await api.q(NET.mode === "people" ? "netPeople" : "netIssues", netArgs()); }
  catch (err) { if (token === NET.token) { busy.hidden = true; const box = $("#nclusters") || $("#nmatched"); if (box) box.innerHTML = `<div class="err">${esc(err.message)}</div>`; } return; }
  if (token !== NET.token || S.tab !== "network") return;
  busy.hidden = true;
  if (!data.nodes.some((n) => n.id === NET.sel)) { NET.sel = null; NET.selSet = null; }
  // Keep positions of nodes already on screen so the map shifts instead of exploding
  // (a different mode starts fresh, and is framed once it settles)
  const old = new Map(NET.drawnMode === NET.mode ? (NET.graph?.graphData().nodes || []).map((n) => [n.id, n]) : []);
  NET.drawnMode = NET.mode;
  for (const n of data.nodes) { const o = old.get(n.id); if (o) { n.x = o.x; n.y = o.y; } }
  NET.data = data;
  if (data.lobbyAvailable != null && !!data.lobbyAvailable !== NET.lobbyAvailable) {
    NET.lobbyAvailable = !!data.lobbyAvailable;
    const seg = $("#nlink"); if (seg) seg.innerHTML = linkSeg();
  }
  if (NET.focusCluster != null && NET.focusCluster >= data.clusters.length) NET.focusCluster = null;
  if (NET.mode === "issues" && !NET.keywords) NET.keywords = data.defaults.map((d) => ({ ...d }));
  const members = data.nodes.filter((n) => n.kind === "member").length;
  $("#nstat").textContent = NET.mode === "mine" ? `${data.counts.matched} contacts, ${members} members`
    : `${data.clusters.length} clusters, ${members} members, ${data.links.length} links`;
  paintMatched();
  paintNote();
  drawKeywords();
  paintClusters();
  drawGraph(data, old.size > 0);
  loadPhotos(data.nodes);
  if ($("#nfind")?.value.trim()) findOnMap($("#nfind").value);
  if (NET.justAdded) {
    const id = NET.justAdded; NET.justAdded = null;
    const n = data.nodes.find((x) => x.id === id);
    if (n && !n.bills) netToast(`No bills mention ${n.label}. Try another phrase or add alternatives with commas.`);
    setTimeout(() => selectNode(id, true), 600);
  } else if (NET.sel) setTimeout(() => selectNode(NET.sel, false), 50);
  else if (NET.focusCluster != null) showCluster(NET.focusCluster);
  else $("#netinfo").hidden = true;
}

// The map's note: one plain line on what a cluster and a line mean, then any caveats
function paintNote() {
  const note = $("#netnote"), d = NET.data; if (!note) return;
  note.classList.remove("warn");
  note.hidden = !(d && (d.explain || d.note));
  note.innerHTML = d ? `${esc(d.explain || "")}${d.explain && d.note ? "<br>" : ""}${d.note ? `<span class="sub">${esc(d.note)}</span>` : ""}` : "";
}

// A passing warning in the map's note area (named so it doesn't replace mine.js's toast)
function netToast(text) {
  const note = $("#netnote");
  note.hidden = false; note.textContent = text; note.classList.add("warn");
  setTimeout(paintNote, 5000);
}

// ---------- Colors ----------
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const clusterColor = (c) => (c < 0 ? cssVar("--faint") : c < CLUSTER_COLORS.length ? CLUSTER_COLORS[c] : cssVar("--faint"));
const regionColor = (r) => (r ? CLUSTER_COLORS[REGION_LIST.indexOf(r) * 2 % CLUSTER_COLORS.length] : cssVar("--faint"));
function nodeColor(n) {
  if (n.kind === "me") return MINE_GOLD;
  if (n.kind === "contact") return contactColor(n.level);
  if (n.kind === "office") return cssVar("--muted");
  if (NET.mode === "mine" && n.kind === "committee") return cssVar("--muted");
  if (NET.mode === "mine" && n.kind === "member") return n.party === "D" ? cssVar("--dem") : n.party === "R" ? cssVar("--rep") : cssVar("--ind");
  if (n.kind === "keyword") return NET.colorBy === "cluster" ? clusterColor(n.cluster) : cssVar("--accent");
  if (n.kind === "committee") return NET.colorBy === "cluster" ? clusterColor(n.cluster) : cssVar("--muted");
  if (n.kind === "donor" || n.kind === "lobbyist") return NET.colorBy === "cluster" ? clusterColor(n.cluster) : cssVar("--warn");
  if (n.kind === "client") return NET.colorBy === "cluster" ? clusterColor(n.cluster) : cssVar("--muted");
  if (NET.colorBy === "party") return n.party === "D" ? cssVar("--dem") : n.party === "R" ? cssVar("--rep") : cssVar("--ind");
  if (NET.colorBy === "region") return regionColor(n.region);
  return clusterColor(n.cluster);
}

function paintLegend() {
  const el = $("#netlegend"); if (!el) return;
  const item = (c, l) => `<span><i style="background:${c}"></i>${esc(l)}</span>`;
  if (NET.mode === "mine") {
    el.innerHTML = item(MINE_GOLD, "You") + item(cssVar("--accent"), "Your contact") + item(cssVar("--dem"), "Democrat") + item(cssVar("--rep"), "Republican")
      + `<span><b class="sen"></b>Senator</span><span><b class="sq"></b>Committee or office</span><span class="hint">Dashed lines are less sure</span>`;
    return;
  }
  const shapes = NET.mode === "issues" ? `<span><b class="sq"></b>Keyword</span><span><b class="dot"></b>Member</span>` :
    NET.link === "committees" ? `<span><b class="sq"></b>Committee</span><span><b class="dot"></b>Member</span>` :
    NET.link === "donors" && NET.showDonors ? `<span><b class="dia"></b>Donor</span><span><b class="dot"></b>Member</span>` :
    NET.link === "lobbying" ? `<span><b class="dia"></b>Lobbyist</span>${NET.showClients ? `<span><b class="sq"></b>Client or employer</span>` : ""}<span><b class="dot"></b>Member</span>` : "";
  const people = NET.mode === "issues" ? "" : `<span><b class="dot"></b>Representative</span><span><b class="sen"></b>Senator</span><span><b class="dot lead"></b>Leadership</span>`;
  el.innerHTML = (NET.colorBy === "party" ? item(cssVar("--dem"), "Democrat") + item(cssVar("--rep"), "Republican") + item(cssVar("--ind"), "Other")
    : NET.colorBy === "region" ? REGION_LIST.map((r) => item(regionColor(r), r)).join("") : `<span class="hint">Color shows the cluster</span>`) + (people ? shapes.replace(/<span><b class="dot"><\/b>Member<\/span>/, "") + people : shapes);
}

function paintClusters() {
  const d = NET.data; const el = $("#nclusters"); if (!d || !el) return;
  if (!d.clusters.length) { el.innerHTML = `<div class="d-sub">No clusters with these filters. Widen the filters, or see the note on the map.</div>`; return; }
  el.innerHTML = d.clusters.map((c) => {
    const tot = c.parties.D + c.parties.R + c.parties.O || 1;
    const title = clusterTitle(c);
    const n = `${c.people ?? c.size} member${(c.people ?? c.size) === 1 ? "" : "s"}`;
    const sub = NET.mode === "issues" ? `${c.members} members`
      : c.theme === "issues" ? `${n}, file more ${c.issues.join(", ")} bills`
      : c.theme === "committee" ? `${n}, bills often go to ${c.committee}` : `${n}, no standout issue`;
    return `<button class="cl ${NET.focusCluster === c.id ? "on" : ""}" data-cluster="${c.id}"><i class="sw" style="background:${clusterColor(c.id)}"></i>
      <span class="grow"><span class="t">${esc(title)}</span><span class="s">${esc(sub)}${c.regions?.[0] ? `, mostly ${esc(c.regions[0].v)}` : ""}</span></span>
      ${tot > 1 || c.parties.D + c.parties.R ? `<span class="mix" title="${c.parties.D} D, ${c.parties.R} R, ${c.parties.O} other"><span class="D" style="width:${(c.parties.D / tot) * 100}%"></span><span class="R" style="width:${(c.parties.R / tot) * 100}%"></span><span class="O" style="width:${(c.parties.O / tot) * 100}%"></span></span>` : ""}</button>`;
  }).join("");
}

// Members maps name clusters by policy focus (network.js nameClusters), never after a person
const clusterTitle = (c) => (NET.mode === "issues" ? (c.hubs.length ? c.hubs.join(", ") : c.lead)
  : c.title || (c.issues?.length ? `${c.issues.join(" and ")} policy cluster` : `Policy cluster ${c.id + 1}`));

// ---------- Graph ----------
function neighborsOf(id) {
  const out = new Set();
  for (const l of NET.graph?.graphData().links || []) {
    const s = l.source.id ?? l.source, t = l.target.id ?? l.target;
    if (s === id) out.add(t); else if (t === id) out.add(s);
  }
  return out;
}

function drawGraph(data, keep) {
  const el = $("#netcanvas"); if (!el) return;
  const stage = $("#netstage");
  if (!NET.graph || !el.firstChild) {
    NET.graph = new ForceGraph(el)
      .backgroundColor("rgba(0,0,0,0)")
      .nodeId("id")
      .nodeLabel(() => "")
      .nodeVal((n) => nodeSize(n))
      .nodeColor(nodeColor)
      .nodeCanvasObject(paintNode)
      .nodePointerAreaPaint((n, color, ctx) => { ctx.fillStyle = color; if (isSenator(n)) memberPath(n, ctx, nodeR(n) + 2); else { ctx.beginPath(); ctx.arc(n.x, n.y, n.kind === "cluster" ? hubArea(n) : nodeR(n) + 2, 0, 2 * Math.PI); } ctx.fill(); })
      .linkColor(linkColor)
      .linkWidth(linkWidth)
      .linkHoverPrecision(4)
      .linkLineDash((l) => (l.contactLink && l.level !== "high" ? [3, 2] : null))
      .onLinkHover((l) => { NET.hoverLink = l && l.contactLink ? l : null; showLinkTip(NET.hoverLink); })
      .onNodeHover((n) => {
        const hub = n?.kind === "cluster";
        NET.hoverHub = hub ? n : null;
        NET.hover = n && !hub ? n.id : null; NET.hoverSet = n && !hub ? neighborsOf(n.id) : null;
        if (hub) { hubPointer(); return; }
        NET.hoverCluster = null;
        el.style.cursor = n ? "pointer" : ""; showTip(n);
      })
      .onNodeClick((n) => {
        if (n.kind === "contact") api.openContact?.(n.contactId).catch(() => {});
        if (n.kind !== "cluster") return selectNode(n.id, false);
        if (NET.hoverCluster == null) return backgroundClick(); // clicked the area, not the center dot
        NET.focusCluster = NET.focusCluster === n.cluster ? null : n.cluster;
        showCluster(NET.focusCluster); paintClusters(); refreshGraph();
      })
      .onNodeDrag((n, d) => {
        if (n.kind !== "cluster") return;
        // Carry the cluster's dots along, loosely: they trail the hub and the
        // physics (links, charge, cluster pull) keeps acting on them the whole time
        NET.dragging = true; $("#tip").hidden = true;
        for (const m of NET.graph.graphData().nodes) {
          if (m.cluster !== n.cluster || m === n || m.fx != null) continue;
          m.x += d.x * 0.7; m.y += d.y * 0.7;
        }
      })
      .onLinkClick((l) => selectLink(l))
      .onBackgroundClick(() => backgroundClick())
      .onNodeDragEnd((n) => {
        // Nothing stays pinned after a drop: the dot rejoins the layout
        if (n.kind !== "me") { n.fx = undefined; n.fy = undefined; } // you stay in the middle
        NET.dragging = false;
      })
      .onRenderFramePost((ctx, scale) => paintHubLabels(ctx, scale))
      .cooldownTime(6000)
      .d3VelocityDecay(0.3);
    NET.graph.d3Force("charge").strength((n) => (n.kind === "cluster" ? -90 : n.kind === "me" ? -300 : n.kind === "contact" ? -60 : n.kind === "keyword" || n.kind === "committee" || n.kind === "client" ? -200 : -40)).distanceMax(400);
    NET.graph.d3Force("cluster", clusterForce());
    // Inside a cluster's area: the center dot names the cluster, the rest is a grab handle
    el.addEventListener("mousemove", (e) => { NET.mouseX = e.clientX; NET.mouseY = e.clientY; if (NET.hoverHub && !NET.dragging) hubPointer(); });
    NET.resize?.disconnect();
    NET.resize = new ResizeObserver(() => { if (NET.graph && stage.isConnected) NET.graph.width(stage.clientWidth).height(stage.clientHeight); });
    NET.resize.observe(stage);
    NET.graph.width(stage.clientWidth).height(stage.clientHeight);
  }
  // Line length and pull follow the link's weight, ranked within its kind (w' from 0 to 1):
  // a strong tie is short and pulls hard, a weak one is long and loose, and a
  // tie across clusters barely pulls, so nearby dots really do work together more.
  const same = (l) => { const a = l.source.cluster ?? -2, b = l.target.cluster ?? -2; return a >= 0 && a === b; };
  NET.graph.d3Force("link")
    .distance((l) => (l.meLink ? 140 : l.contactLink ? 160 : 20 + 60 * (1 - (l.wn ?? 0.5))))
    .strength((l) => (l.meLink || l.contactLink ? 0.08 : same(l) ? 0.1 + 0.6 * (l.wn ?? 0.5) : 0.05 * (l.wn ?? 0.5)));
  // My network: rings around you instead of cluster islands
  NET.graph.d3Force("ring", NET.mode === "mine" ? ringForce() : null);
  const links = rankWeights(data.links.map((l) => ({ ...l })));
  NET.maxDeg = Math.max(1, ...data.nodes.filter((n) => n.kind === "member").map((n) => n.degree || 0));
  // Clusters start where a small layout of the ties between them puts them,
  // so clusters that share more sit closer; new dots start inside their cluster
  const centers = clusterCenters(data);
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const spread = 60 + 26 * Math.sqrt(data.nodes.length);
  for (const n of data.nodes) {
    if (n.kind === "me") { n.x = n.fx = 0; n.y = n.fy = 0; continue; }
    if (n.x != null) continue;
    const near = data.links.map((l) => (l.source === n.id ? byId.get(l.target) : l.target === n.id ? byId.get(l.source) : null)).find((m) => m && m.x != null && m.cluster === n.cluster);
    if (near) { n.x = near.x + (Math.random() - 0.5) * 20; n.y = near.y + (Math.random() - 0.5) * 20; continue; }
    const c = centers.get(n.cluster);
    if (c) { const a = Math.random() * 2 * Math.PI, r = Math.random() * c.r * 0.7; n.x = c.x + Math.cos(a) * r; n.y = c.y + Math.sin(a) * r; continue; }
    const a = Math.random() * 2 * Math.PI;
    n.x = Math.cos(a) * spread * 1.6; n.y = Math.sin(a) * spread * 1.6;
  }
  const center = new Map();
  for (const n of data.nodes) { if (n.cluster < 0) continue; const m = center.get(n.cluster) || { x: 0, y: 0, k: 0 }; m.x += n.x; m.y += n.y; m.k++; center.set(n.cluster, m); }
  const hubs = data.clusters.filter((c) => c.size >= 3).map((c) => {
    const m = center.get(c.id) || { x: 0, y: 0, k: 1 };
    return { id: "cluster:" + c.id, kind: "cluster", cluster: c.id, label: clusterTitle(c), size: c.size, x: m.x / m.k, y: m.y / m.k };
  });
  NET.graph.nodeVal((n) => nodeSize(n));
  NET.graph.graphData({ nodes: [...hubs, ...data.nodes], links });
  paintLegend();
  paintMineButton();
  if (NET.mode !== "mine" && !NET.mineShown && typeof hasMine === "function" && hasMine() && mineOnMap().length) {
    NET.mineShown = true;
    setTimeout(() => focusMine(true), 1800);
  } else if (!keep) setTimeout(() => NET.graph.zoomToFit(600, 50), 1800);
}

// Each link's weight as a rank within its kind (member-member, donor, keyword...),
// 0 for the weakest and 1 for the strongest; ties share a rank
function rankWeights(links) {
  const kindOf = (l) => (l.meLink ? "y" : l.contactLink ? "x" : l.donorLink ? "d" : l.lobbyLink ? "l" : l.clientLink ? "c" : l.billLink ? "b" : l.kwLink ? "k" : l.hubLink ? "h" : "m");
  const groups = new Map();
  for (const l of links) { const k = kindOf(l); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); }
  for (const list of groups.values()) {
    list.sort((a, b) => (a.weight || 0) - (b.weight || 0));
    if (list.length < 2 || list[0].weight === list[list.length - 1].weight) { for (const l of list) l.wn = 0.5; continue; }
    for (let i = 0; i < list.length;) {
      let j = i; while (j + 1 < list.length && list[j + 1].weight === list[i].weight) j++;
      const r = (i + j) / 2 / (list.length - 1);
      for (let x = i; x <= j; x++) list[x].wn = r;
      i = j + 1;
    }
  }
  return links;
}

// Starting spots for each cluster: a few hundred steps of a tiny force layout
// where clusters repel each other by size and the ties between them pull
function clusterCenters(data) {
  const cs = data.clusters.map((c) => ({ id: c.id, r: 18 + 14 * Math.sqrt(c.size), x: 0, y: 0, vx: 0, vy: 0 }));
  const out = new Map();
  if (!cs.length) return out;
  const k = cs.length;
  cs.forEach((c, i) => { const a = (i / k) * 2 * Math.PI; const d = 40 * Math.sqrt(k); c.x = Math.cos(a) * d; c.y = Math.sin(a) * d; });
  const ties = data.between || [];
  const top = Math.max(1e-9, ...ties.map((t) => t.w));
  for (let step = 0; step < 300; step++) {
    const cool = 1 - step / 300;
    for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) {
      const a = cs[i], b = cs[j];
      let dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 0.01;
      const want = a.r + b.r + 30;
      if (d < want * 1.6) { const f = ((want * 1.6 - d) / d) * 0.05; a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f; }
    }
    for (const t of ties) {
      const a = cs[t.a], b = cs[t.b]; if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 0.01;
      const want = a.r + b.r + 30, f = (0.02 * (t.w / top) * (d - want)) / d;
      a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
    }
    for (const c of cs) { c.vx -= c.x * 0.002; c.vy -= c.y * 0.002; c.x += c.vx * cool; c.y += c.vy * cool; c.vx *= 0.6; c.vy *= 0.6; }
  }
  for (const c of cs) out.set(c.id, c);
  return out;
}

// A gentle pull toward each cluster's center, so clusters read as islands
function clusterForce() {
  let nodes = [];
  const force = (alpha) => {
    const c = new Map(), held = new Map();
    for (const n of nodes) {
      if (n.kind === "cluster") { if (n.fx != null) held.set(n.cluster, n); continue; }
      if (n.cluster < 0) continue;
      const m = c.get(n.cluster) || { x: 0, y: 0, k: 0 }; m.x += n.x; m.y += n.y; m.k++; c.set(n.cluster, m);
    }
    for (const n of nodes) {
      const m = c.get(n.cluster); if (!m || m.k < 2) continue;
      if (n.kind === "cluster") {
        if (n.fx == null) { n.x = m.x / m.k; n.y = m.y / m.k; }
        n.vx = 0; n.vy = 0;
        continue;
      }
      const hub = held.get(n.cluster);
      const tx = hub ? hub.x : m.x / m.k, ty = hub ? hub.y : m.y / m.k, k = hub ? 0.35 : 0.12;
      n.vx += (tx - n.x) * k * alpha; n.vy += (ty - n.y) * k * alpha;
    }
  };
  // How far the cluster reaches from its center: the shaded circle covers every dot in it
  const measure = () => {
    const c = new Map();
    for (const n of nodes) { if (n.cluster < 0 || n.kind === "cluster") continue; const m = c.get(n.cluster) || { x: 0, y: 0, k: 0, list: [] }; m.x += n.x; m.y += n.y; m.k++; m.list.push(n); c.set(n.cluster, m); }
    for (const n of nodes) {
      if (n.kind !== "cluster") continue;
      const m = c.get(n.cluster); if (!m) continue;
      const cx = m.x / m.k, cy = m.y / m.k;
      n.extent = Math.max(0, ...m.list.map((x) => Math.hypot(x.x - cx, x.y - cy) + nodeR(x))) + 6;
    }
  };
  const tick = force;
  const wrapped = (alpha) => { tick(alpha); if (++wrapped.n % 5 === 0) measure(); };
  wrapped.n = 0;
  wrapped.initialize = (ns) => { nodes = ns; measure(); };
  return wrapped;
}

const nodeSize = (n) => (n.kind === "me" ? 9 : n.kind === "contact" ? 2.2 : n.kind === "office" ? 2.5 + Math.sqrt(n.contacts || 1)
  : NET.mode === "mine" && (n.kind === "member" || n.kind === "committee") ? 2.5 + 1.5 * Math.sqrt(n.contacts || 1)
  : n.kind === "keyword" ? 3 + Math.pow(n.bills || 0, 0.4) : n.kind === "committee" ? 3 + Math.sqrt(n.seats || 1)
  : n.kind === "donor" || n.kind === "lobbyist" ? 2 + Math.sqrt(n.recipients || 1) : n.kind === "client" ? 2.5 + Math.sqrt((n.lobbyists || 0) + (n.members || 0) || 1)
  : NET.mode === "issues" ? 1.6 + Math.sqrt(n.degree || 0) * 0.5
  : 1.6 + 3.2 * Math.sqrt((n.degree || 0) / (NET.maxDeg || 1)));
// Your rep and senator are drawn bigger
const MINE_SCALE = 1.45;
const roleOf = (n) => (n.kind === "member" && typeof mineRole === "function" ? mineRole(n.id) : null);
const nodeR = (n) => (n.kind === "cluster" ? 7 + Math.sqrt(n.size) * 1.6
  : Math.sqrt(nodeSize(n)) * 2.6 * (roleOf(n) === "rep" || roleOf(n) === "senator" ? MINE_SCALE : 1));

function lit(n) {
  // Which nodes stay bright: hover, then selection, then a focused cluster
  if (NET.hover) return n.id === NET.hover || NET.hoverSet?.has(n.id);
  if (NET.sel) return n.id === NET.sel || NET.selSet?.has(n.id);
  if (NET.focusCluster != null) return n.cluster === NET.focusCluster;
  if (NET.mine) return NET.mine.set.has(n.id);
  if (NET.found) return NET.found.has(n.id) || !!roleOf(n); // your reps stay lit while you search
  return true;
}

const hubArea = (n) => Math.max(nodeR(n) * 1.9, n.extent || 0);

function hubPointer() {
  const n = NET.hoverHub, el = $("#netcanvas");
  if (!n || !NET.graph) return;
  const m = NET.graph.screen2GraphCoords(NET.mouseX - el.getBoundingClientRect().left, NET.mouseY - el.getBoundingClientRect().top);
  const onDot = Math.hypot(m.x - n.x, m.y - n.y) <= nodeR(n) * 1.9;
  el.style.cursor = onDot ? "pointer" : "grab";
  const was = NET.hoverCluster;
  NET.hoverCluster = onDot ? n.cluster : null;
  if (onDot) showTip(n); else $("#tip").hidden = true;
  if (was !== NET.hoverCluster) refreshGraph();
}

function backgroundClick() {
  NET.sel = null; NET.selSet = null; NET.mine = null; $("#netinfo").hidden = true;
  if (NET.focusCluster != null) showCluster(NET.focusCluster);
  refreshGraph();
}

function paintHub(n, ctx, scale) {
  const r = nodeR(n), color = clusterColor(n.cluster);
  const active = n.cluster === NET.hoverCluster || n.cluster === NET.focusCluster;
  ctx.globalAlpha = hubQuiet(n) ? 0.12 : 1;
  const area = hubArea(n);
  if (area > r * 1.9) {
    ctx.fillStyle = hexA(color, NET.hoverHub === n ? 0.08 : 0.04);
    ctx.beginPath(); ctx.arc(n.x, n.y, area, 0, 2 * Math.PI); ctx.fill();
  }
  ctx.fillStyle = hexA(color, active ? 0.22 : 0.14);
  ctx.beginPath(); ctx.arc(n.x, n.y, r * 1.9, 0, 2 * Math.PI); ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 2 * Math.PI); ctx.fill();
  ctx.lineWidth = 2 / scale; ctx.strokeStyle = cssVar("--card-solid"); ctx.stroke();
  ctx.globalAlpha = 1;
}
const hubQuiet = (n) => n.cluster !== NET.focusCluster && (NET.hover || NET.sel || NET.focusCluster != null);

// Cluster names, painted after every dot so members never cover them
function paintHubLabels(ctx, scale) {
  if (!NET.graph) return;
  ctx.textAlign = "center"; ctx.textBaseline = "bottom";
  // Bigger clusters claim their spot first; a label that would overlap one
  // already placed steps up or down a line until it fits
  const hubs = NET.graph.graphData().nodes.filter((n) => n.kind === "cluster" && n.x != null)
    .sort((a, b) => (b.cluster === NET.focusCluster) - (a.cluster === NET.focusCluster) || b.size - a.size);
  const placed = [];
  for (const n of hubs) {
    const big = n.cluster === NET.hoverCluster || n.cluster === NET.focusCluster;
    const text = !big && n.label.length > 34 ? n.label.slice(0, 33) + "..." : n.label;
    ctx.globalAlpha = hubQuiet(n) ? 0.25 : 1;
    const size = (big ? 14 : 12.5) / scale;
    ctx.font = `600 ${size}px Inter, sans-serif`;
    const w = ctx.measureText(text).width + 6 / scale, h = size * 1.25;
    const base = n.y - nodeR(n) * 1.9 - 3 / scale;
    const hits = (y) => placed.some((p) => Math.abs(p.x - n.x) < (p.w + w) / 2 && Math.abs(p.y - y) < (p.h + h) / 2);
    let y = base;
    for (const step of [0, -1, 1, -2, 2, -3, 3]) { y = base + step * h; if (!hits(y)) break; }
    placed.push({ x: n.x, y, w, h });
    ctx.lineJoin = "round"; ctx.lineWidth = 4 / scale; ctx.strokeStyle = cssVar("--bg"); ctx.strokeText(text, n.x, y);
    ctx.fillStyle = cssVar("--ink"); ctx.fillText(text, n.x, y);
  }
  ctx.globalAlpha = 1;
}

// Member faces from malegislature.gov, cached by the service
const PHOTOS = new Map();
const photoAsked = new Set();
let photoPaint = null;
function loadPhotos(nodes) {
  if (!api.photos) return;
  const codes = nodes.filter((n) => n.kind === "member" && !photoAsked.has(n.id)).map((n) => n.id);
  if (!codes.length) return;
  codes.forEach((c) => photoAsked.add(c));
  api.photos(codes).then((map) => {
    for (const [code, url] of Object.entries(map)) {
      if (PHOTOS.has(code)) continue;
      const img = new Image();
      img.onload = () => { img.ok = true; clearTimeout(photoPaint); photoPaint = setTimeout(refreshGraph, 120); };
      img.src = url;
      PHOTOS.set(code, img);
    }
  }).catch(() => codes.forEach((c) => photoAsked.delete(c)));
}
const photoUrl = (code) => (PHOTOS.get(code)?.ok ? PHOTOS.get(code).src : null);

// Senators are squares, representatives circles
const isSenator = (n) => n.kind === "member" && /senate/i.test(n.branch || "");
const LEADER_RING = "#f2c94c";
const MINE_GOLD = "#d9a520";
function memberPath(n, ctx, r) {
  ctx.beginPath();
  if (isSenator(n)) { const s = r * 0.9; ctx.roundRect(n.x - s, n.y - s, s * 2, s * 2, s * 0.18); }
  else ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
}

function paintNode(n, ctx, scale) {
  if (n.kind === "cluster") return paintHub(n, ctx, scale);
  const r = nodeR(n);
  const on = lit(n);
  ctx.globalAlpha = on ? 1 : 0.14;
  ctx.fillStyle = nodeColor(n);
  const face = n.kind === "member" && PHOTOS.get(n.id)?.ok && r * scale >= 2.5 ? PHOTOS.get(n.id) : null;
  if (face) {
    // Photo clipped to a circle, cropped toward the top of the portrait, ringed in the dot's color
    ctx.save();
    memberPath(n, ctx, r); ctx.clip();
    const w = face.naturalWidth, h = face.naturalHeight, k = Math.max((2 * r) / w, (2 * r) / h);
    ctx.drawImage(face, n.x - (w * k) / 2, n.y - r - (h * k - 2 * r) * 0.2, w * k, h * k);
    ctx.restore();
    memberPath(n, ctx, r);
    ctx.lineWidth = Math.max(1.2 / scale, r * 0.22); ctx.strokeStyle = nodeColor(n); ctx.stroke();
  }
  ctx.beginPath();
  if (n.kind === "keyword" || n.kind === "committee" || n.kind === "client" || n.kind === "office") {
    const s = r * 1.15; const rr = s * 0.35;
    ctx.roundRect(n.x - s, n.y - s, s * 2, s * 2, rr);
  } else if (n.kind === "donor" || n.kind === "lobbyist") {
    ctx.moveTo(n.x, n.y - r * 1.2); ctx.lineTo(n.x + r * 1.2, n.y); ctx.lineTo(n.x, n.y + r * 1.2); ctx.lineTo(n.x - r * 1.2, n.y); ctx.closePath();
  } else if (n.kind === "member") memberPath(n, ctx, r);
  else ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
  if (!face) ctx.fill();
  // Leadership gets a yellow outline just outside the shape
  if (n.kind === "member" && n.leader) {
    memberPath(n, ctx, r + Math.max(1.2 / scale, r * 0.2));
    ctx.lineWidth = Math.max(1.4 / scale, r * 0.22); ctx.strokeStyle = LEADER_RING; ctx.stroke();
    memberPath(n, ctx, r);
  }
  if (n.custom || n.id === NET.sel) {
    ctx.lineWidth = 1.6 / scale; ctx.strokeStyle = cssVar("--ink"); ctx.stroke();
  }
  // Your rep and senator: a gold ring with a soft glow; anyone you follow: an accent ring
  const role = roleOf(n);
  if (role) {
    const gap = r + Math.max(1.6 / scale, r * 0.28);
    ctx.save();
    if (role === "following") {
      memberPath(n, ctx, gap);
      ctx.lineWidth = Math.max(1.4 / scale, r * 0.2); ctx.strokeStyle = cssVar("--accent"); ctx.stroke();
    } else {
      ctx.fillStyle = hexA(MINE_GOLD, 0.18);
      ctx.beginPath(); ctx.arc(n.x, n.y, r * 2.1, 0, 2 * Math.PI); ctx.fill();
      ctx.shadowColor = MINE_GOLD; ctx.shadowBlur = 12;
      memberPath(n, ctx, gap);
      ctx.lineWidth = Math.max(2 / scale, r * 0.3); ctx.strokeStyle = MINE_GOLD; ctx.stroke();
    }
    ctx.restore();
  }
  // Labels: hubs always, members when zoomed in or lit up
  const hub = n.kind !== "member" && n.kind !== "contact";
  // Keywords always; committees and donors once zoomed in, or when they're the focus
  const focused = on && (NET.sel || NET.hover || NET.focusCluster != null);
  // My network is small: name the members, committees and offices whenever they are lit
  const showLabel = n.kind === "keyword" || n.kind === "me" || (NET.mode === "mine" && n.kind !== "contact" && on) ? scale > 0.4 : hub ? (scale > 1.7 || focused && scale > 0.8) : (scale > 2.2 && on) || (on && (NET.hover || NET.sel) && (NET.hover === n.id || NET.sel === n.id || scale > 1.1));
  if (showLabel && (on || n.kind === "keyword")) {
    const size = (hub ? 12 : 10.5) / scale;
    ctx.font = `${hub ? 600 : 500} ${size}px Inter, sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    const text = n.kind === "member" || n.kind === "contact" ? shortName(n.label) : n.label.length > 26 ? n.label.slice(0, 25) + "..." : n.label;
    ctx.lineWidth = 3 / scale; ctx.strokeStyle = cssVar("--bg"); ctx.strokeText(text, n.x, n.y + r * 1.25 + 1 / scale);
    ctx.fillStyle = cssVar("--ink"); ctx.fillText(text, n.x, n.y + r * 1.25 + 1 / scale);
  }
  ctx.globalAlpha = 1;
}
const shortName = (s) => { const p = String(s).split(" "); return p.length > 1 ? `${p[0]} ${p[p.length - 1]}` : s; };

function linkColor(l) {
  const s = l.source.id ?? l.source, t = l.target.id ?? l.target;
  const fc = NET.hover || NET.sel ? null : NET.focusCluster;
  const focus = NET.hover || NET.sel;
  if (focus) return s === focus || t === focus ? cssVar("--accent") : "rgba(140,145,170,0.05)";
  if (fc != null) return (l.source.cluster === fc && l.target.cluster === fc) ? hexA(clusterColor(fc), 0.55) : "rgba(140,145,170,0.04)";
  if (NET.mine) return NET.mine.ids.has(s) || NET.mine.ids.has(t) ? hexA(MINE_GOLD, 0.8) : "rgba(140,145,170,0.05)";
  if (l.meLink) return hexA(MINE_GOLD, 0.25);
  if (l.contactLink) return hexA(cssVar("--accent"), l.level === "high" ? 0.55 : l.level === "medium" ? 0.4 : 0.25);
  return l.source.cluster != null && l.source.cluster === l.target.cluster && l.source.cluster >= 0
    ? hexA(clusterColor(l.source.cluster), 0.32) : "rgba(140,145,170,0.16)";
}
const linkWidth = (l) => {
  const s = l.source.id ?? l.source, t = l.target.id ?? l.target, focus = NET.hover || NET.sel;
  const w = 0.4 + 1.6 * (l.wn ?? 0.5);
  return (focus && (s === focus || t === focus)) || (!focus && NET.focusCluster == null && NET.mine && (NET.mine.ids.has(s) || NET.mine.ids.has(t))) ? w + 0.8 : w;
};
const hexA = (hex, a) => { const h = hex.replace("#", ""); const n = parseInt(h.length === 3 ? h.replace(/./g, "$&$&") : h, 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
// Repaint without moving anything (the canvas pauses once the layout settles)
function refreshGraph() { if (NET.graph) NET.graph.linkColor(linkColor).linkWidth(linkWidth).zoom(NET.graph.zoom()); }

// ---------- My reps ----------
// Your rep and senator (and anyone you follow) that are on the map right now
function mineOnMap() {
  if (typeof mineRole !== "function" || !NET.graph) return [];
  return NET.graph.graphData().nodes.filter((n) => n.kind === "member" && (mineRole(n.id) === "rep" || mineRole(n.id) === "senator"));
}
function paintMineButton() {
  const b = $("#nmine"); if (!b) return;
  b.hidden = !(typeof hasMine === "function" && hasMine() && mineOnMap().length);
}
// Light up your rep and senator and everyone they link to, and frame them
function focusMine(zoom) {
  const mine = mineOnMap();
  if (!mine.length) { NET.mine = null; refreshGraph(); return; }
  const ids = new Set(mine.map((n) => n.id));
  const set = new Set(ids);
  for (const id of ids) for (const x of neighborsOf(id)) set.add(x);
  NET.sel = null; NET.selSet = null; NET.focusCluster = null; NET.mine = { ids, set };
  $("#netinfo").hidden = true;
  paintClusters(); refreshGraph();
  if (zoom) {
    if (mine.length === 1) { NET.graph.centerAt(mine[0].x, mine[0].y, 600); NET.graph.zoom(Math.max(NET.graph.zoom(), 2), 600); }
    else NET.graph.zoomToFit(600, 80, (n) => ids.has(n.id));
  }
}
window.addEventListener("mine-changed", () => {
  if (!NET.graph) return;
  paintMineButton();
  if (NET.mine) focusMine(false);
  NET.graph.nodeVal((n) => nodeSize(n));
  refreshGraph();
});

// ---------- Export ----------
// The lines on the map as a spreadsheet: who, how strongly in plain words, and each end's cluster
async function exportLinks() {
  const d = NET.data;
  if (!d || !d.links.length) { toast("No lines on the map to export"); return; }
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const cname = (n) => { const c = d.clusters[n?.cluster]; return c ? clusterTitle(c) : "None"; };
  const kindName = (n) => (n.kind === "contact" ? "Your contact" : n.kind === "member" ? (n.branch === "Senate" ? "Senator" : "Representative") : n.kind === "keyword" ? "Issue" : n.kind[0].toUpperCase() + n.kind.slice(1));
  const rows = d.links.filter((l) => !l.meLink).map((l) => {
    const a = byId.get(l.source), b = byId.get(l.target);
    if (!a || !b) return null;
    const row = NET.mode === "mine" ? { "Contact": a.label, "Works for or with": b.label } : { "Member A": a.label, "Member B": b.label };
    if (a.kind !== "member" || b.kind !== "member") { row["Kind A"] = kindName(a); row["Kind B"] = kindName(b); }
    if (l.agree != null) { row["Same side (%)"] = Math.round(l.agree * 100); row["Split roll calls both voted on"] = l.shared; }
    else if (l.kwLink) row["Bills matching both"] = l.shared;
    else if (l.bills != null && typeof l.bills === "number") row["Matching bills"] = l.bills;
    else if (l.amount != null) row["Amount given"] = Math.round(l.amount);
    else if (l.shared != null) row[NET.link === "donors" ? "Shared donors" : "Shared bills"] = l.shared;
    if (l.contactLink) { row["Confidence"] = CONF_WORD[l.level] || l.level; row["Why"] = (l.reasons || []).join("; "); }
    row["Link strength (0 to 1, within this map)"] = l.weight != null ? +(+l.weight).toFixed(4) : "";
    row["Cluster A"] = cname(a); row["Cluster B"] = cname(b);
    return row;
  }).filter(Boolean);
  const what = NET.mode === "issues" ? "issues" : NET.mode === "mine" ? "my-network" : NET.link;
  try {
    const r = await api.exportFile(`network-${what}-links.csv`, toCSV(rows));
    if (r && r.ok) toast(`Saved ${rows.length.toLocaleString()} lines to ${r.file.split(/[\\/]/).pop()}`, r.file);
  } catch (err) { toast(`Couldn't export: ${err.message}`); }
}

function showTip(n) {
  const tipEl = $("#tip");
  if (!n) { tipEl.hidden = true; return; }
  if (n.kind === "cluster") {
    const c = NET.data?.clusters[n.cluster];
    tipEl.classList.remove("withface");
    tipEl.innerHTML = `<div><b>${esc(n.label)}</b><br>${c ? `${c.size} ${NET.mode === "issues" ? "dots" : "members"}${c.parties.D + c.parties.R ? `, ${c.parties.D} D and ${c.parties.R} R` : ""}. ` : ""}Click for details</div>`;
    tipEl.hidden = false; return;
  }
  if (n.kind === "me" || n.kind === "contact" || n.kind === "office" || (NET.mode === "mine" && n.kind === "committee")) {
    const sure = n.kind === "contact" ? `${CONF_WORD[n.level]} confidence. Click to open in People` : "";
    const line = n.kind === "me" ? `${n.contacts} of your contacts are on the map`
      : n.kind === "contact" ? [[n.title, n.org].filter(Boolean).join(", "), sure].filter(Boolean).join(". ")
      : `${n.contacts} of your contacts${n.kind === "committee" ? `. ${n.fullName}` : ""}`;
    tipEl.classList.remove("withface");
    tipEl.innerHTML = `<div><b>${esc(n.label)}</b><br>${esc(line)}</div>`;
    tipEl.hidden = false; return;
  }
  const line = n.kind === "member" && NET.mode === "mine" ? `${n.party === "D" ? "Democrat" : n.party === "R" ? "Republican" : "Other"}, ${n.district}. ${n.contacts} of your contacts`
    : n.kind === "member" ? `${n.party === "D" ? "Democrat" : n.party === "R" ? "Republican" : "Other"}, ${n.district}${n.bills != null ? `. ${n.bills} matching bills` : ""}`
    : n.kind === "keyword" ? `${n.bills} bills` : n.kind === "committee" ? `${n.seats} members`
    : n.kind === "lobbyist" ? `Lobbyist${n.employer ? `, ${n.employer}` : ""}. Gave ${kmoney(n.total)} to ${n.recipients} members`
    : n.kind === "client" ? `${n.clientKind === "employer" ? "Employer" : "Client"}: ${n.lobbyists} lobbyists on the map${n.members ? `, bills by ${n.members} members` : ""}`
    : `${n.donorType}, gave to ${n.recipients} members`;
  const pic = n.kind === "member" && photoUrl(n.id);
  tipEl.innerHTML = `${pic ? `<img class="tipface" src="${esc(pic)}" alt="">` : ""}<div><b>${esc(n.label)}</b><br>${esc(line)}</div>`;
  tipEl.classList.toggle("withface", !!pic);
  tipEl.hidden = false;
}
// My network: why a contact is linked, shown while the pointer is on the line
function showLinkTip(l) {
  const tipEl = $("#tip");
  if (!l) { if (!NET.hover && NET.hoverCluster == null) tipEl.hidden = true; return; }
  tipEl.classList.remove("withface");
  tipEl.innerHTML = `<div><b>${esc(l.source.label)}</b> and <b>${esc(l.target.label)}</b><br>${esc(CONF_WORD[l.level])} confidence${reasonList(l)}</div>`;
  tipEl.hidden = false;
}
document.addEventListener("mousemove", (e) => { NET.mouseX = e.clientX; NET.mouseY = e.clientY; });
document.addEventListener("mousemove", (e) => {
  if (S.tab !== "network" || (!NET.hover && NET.hoverCluster == null && !NET.hoverLink)) return;
  const t = $("#tip"); t.style.left = e.clientX + 14 + "px"; t.style.top = e.clientY + 12 + "px";
});

// ---------- Find on the map ----------
// Every typed word has to start a word of the name, district or county, so
// "bill driscoll", "driscoll", "norfolk plymouth" and "37th mid" all work.
// Results list under the box, your reps first; a member who isn't on this map
// shows with the reason instead of "no match".
const foldText = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ");
const NICKS = { bill: "william", will: "william", bob: "robert", jim: "james", mike: "michael", tony: "antonio anthony", dan: "daniel", tom: "thomas",
  joe: "joseph", liz: "elizabeth", kate: "katherine kathleen", chris: "christopher christine", steve: "stephen steven", becca: "rebecca", jack: "john",
  sal: "salvatore", ted: "edward", ed: "edward", rich: "richard", dick: "richard", pat: "patrick patricia", jen: "jennifer", sue: "susan", jo: "joanne" };
function textMatch(q, hay) {
  const words = foldText(hay).split(/\s+/).filter(Boolean);
  const want = foldText(q).split(/\s+/).filter(Boolean);
  if (!want.length) return false;
  return want.every((w) => words.some((h) => h.startsWith(w)) || (NICKS[w] || "").split(" ").some((full) => full && words.includes(full)));
}
const nodeText = (n) => `${n.label} ${n.district || ""} ${n.county || ""} ${n.fullName || ""} ${n.org || ""} ${n.title || ""}`;
const mineRank = (id) => ({ rep: 0, senator: 1, following: 2 }[typeof mineRole === "function" ? mineRole(id) : null] ?? 3);

// Every sitting member, once, so a member missing from the map can be named
let netAllMembers = null;
const allMembers = () => (netAllMembers ||= api.q("legislators", {}).catch(() => { netAllMembers = null; return []; }));

// Why a member isn't on the current map, in plain words
function notOnMapReason(m) {
  const f = NET;
  if (f.mode === "mine") return f.minConf ? "None of your contacts is linked to them at this confidence" : "None of your contacts is linked to them";
  const party = /^Dem/i.test(m.party || "") ? "D" : /^Rep/i.test(m.party || "") ? "R" : "O";
  if (f.chambers.length && !f.chambers.includes(m.branch)) return `${m.branch} members are filtered out (Who, chamber)`;
  if (f.parties.length && !f.parties.includes(party)) return `${m.party || "Unenrolled"} members are filtered out (Who, party)`;
  if (f.leadersOnly && !m.leadership_position) return "Leadership only is on";
  const extra = [f.regions.length ? "the regions you picked" : "", f.committees.length ? "the committees you picked" : ""].filter(Boolean);
  if (extra.length) return `May be outside ${extra.join(" or ")}`;
  if (f.mode === "issues") return f.showMembers ? `Files fewer than ${f.minBills} bills matching these keywords` : "Show members is off";
  const lonely = f.hideLonely ? ". Hide unlinked is on: turn it off to show them anyway" : "";
  return ({
    cosponsor: `No strong cosponsor links with these bill filters${lonely}`,
    votes: `No vote links: too few roll calls where their party split${lonely}`,
    donors: `No campaign account linked, or no donors shared with other members${lonely}`,
    committees: `No committee seats listed${lonely}`,
    lobbying: `No lobbyist money to their campaign in the lobbying data${lonely}`,
  })[f.link] || `Not linked on this map${lonely}`;
}

async function findOnMap(q, zoom) {
  const box = $("#nfindres");
  const s = String(q || "").trim();
  const nodes = (NET.graph?.graphData().nodes || NET.data?.nodes || []).filter((n) => n.kind !== "cluster");
  if (!s) {
    NET.found = null; refreshGraph();
    drawFindResults(box, typeof hasMine === "function" && hasMine() ? await mineResults(nodes) : [], "");
    return;
  }
  const hits = nodes.filter((n) => textMatch(s, nodeText(n))).sort((a, b) => mineRank(a.id) - mineRank(b.id) || a.label.localeCompare(b.label));
  NET.found = new Set(hits.map((n) => n.id));
  refreshGraph();
  const onMap = new Set(nodes.map((n) => n.id));
  const missing = (await allMembers()).filter((m) => !onMap.has(m.member_code) && textMatch(s, `${m.name} ${m.district}`))
    .sort((a, b) => mineRank(a.member_code) - mineRank(b.member_code)).slice(0, 4);
  if ($("#nfind")?.value.trim() !== s) return; // typed on
  drawFindResults(box, [...hits.slice(0, 8).map((n) => ({ node: n })), ...missing.map((m) => ({ member: m }))], s);
  if (hits.length && (zoom || hits.length === 1 || mineRank(hits[0].id) < 3 && hits.filter((h) => mineRank(h.id) < 3).length === 1)) selectNode(hits[0].id, true);
}

// With the box empty: your rep, senator and the members you follow, on the map or not
async function mineResults(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const members = new Map((await allMembers()).map((m) => [m.member_code, m]));
  return mineCodes().map((c) => (byId.has(c) ? { node: byId.get(c) } : members.has(c) ? { member: members.get(c) } : null)).filter(Boolean);
}

function drawFindResults(box, items, q) {
  if (!box) return;
  if (!items.length) {
    box.innerHTML = q ? `<div class="d-sub">No member or keyword called "${esc(q)}". Try part of a last name or a district, like "Driscoll" or "3rd Bristol".</div>` : "";
    box.hidden = !q;
    return;
  }
  const badge = (id) => { const r = typeof mineRole === "function" ? mineRole(id) : null; return r ? `<span class="minebadge ${r}"><i class="ph-fill ph-star"></i>${esc(ROLE_LABEL[r])}</span>` : ""; };
  box.innerHTML = items.map(({ node: n, member: m }) => n
    ? `<button class="nrow${mineRank(n.id) < 3 ? " mine" : ""}" data-netfind="${esc(n.id)}">${n.kind === "member" ? (photoUrl(n.id) ? `<img class="mini" src="${esc(photoUrl(n.id))}" alt="">` : partyDotCode(n.party)) : `<i class="sw" style="background:${nodeColor(n)}"></i>`}<span class="grow">${esc(n.label)}${badge(n.id)}</span><span class="sub">${esc(n.district || (n.kind === "keyword" ? "keyword" : n.kind))}</span></button>`
    : `<div class="nrow static off${mineRank(m.member_code) < 3 ? " mine" : ""}"><span class="grow">${esc(m.name)}${badge(m.member_code)}<span class="why">Not on this map. ${esc(notOnMapReason(m))}</span></span><a class="sub" data-go="member:${esc(m.member_code)}">Member page</a></div>`).join("");
  box.hidden = false;
}

// ---------- Info card ----------
function nodeById(id) { return NET.graph?.graphData().nodes.find((n) => n.id === id); }

function selectNode(id, center) {
  const n = nodeById(id); if (!n) return;
  NET.sel = id; NET.selSet = neighborsOf(id);
  refreshGraph();
  if (center && n.x != null) { NET.graph.centerAt(n.x, n.y, 600); NET.graph.zoom(Math.max(NET.graph.zoom(), 2.2), 600); }
  const info = $("#netinfo");
  info.hidden = false;
  const close = `<button class="x" data-netclose title="Close"><i class="ph-light ph-x"></i></button>`;
  const neigh = [...NET.selSet].map(nodeById).filter(Boolean);
  const linkTo = (m) => (NET.graph.graphData().links.find((l) => ((l.source.id === id && l.target.id === m.id) || (l.target.id === id && l.source.id === m.id))) || {});
  const cl = NET.data.clusters[n.cluster];
  const clusterLine = cl ? `<button class="clink" data-cluster-go="${cl.id}"><i class="sw" style="background:${clusterColor(cl.id)}"></i>${esc(clusterTitle(cl))}</button>` : `<span class="d-sub">Not in a cluster</span>`;
  const row = (m, right) => `<button class="nrow" data-netsel="${esc(m.id)}">${m.kind === "member" ? (photoUrl(m.id) ? `<img class="mini" src="${esc(photoUrl(m.id))}" alt="">` : partyDotCode(m.party)) : `<i class="sw" style="background:${nodeColor(m)}"></i>`}<span class="grow">${esc(m.label)}</span><span class="sub">${esc(right)}</span></button>`;

  if (NET.mode === "mine" && n.kind === "contact") info.innerHTML = myContactCard(n);
  else if (NET.mode === "mine" && n.kind !== "me") info.innerHTML = myTargetCard(n);
  else if (n.kind === "me") {
    info.innerHTML = `${close}<div class="eyebrow">My network</div><div class="d-title sm">You</div>
      <div class="d-sub">${NET.data.counts.matched} of your ${NET.data.counts.contacts} People contacts work for or with ${NET.data.nodes.filter((x) => x.kind !== "me" && x.kind !== "contact").length} members, committees and offices on the map. The list on the left has them all.</div>`;
  } else if (n.kind === "member") {
    const linked = neigh.map((m) => [m, linkTo(m)]).sort((a, b) => (b[1].weight || 0) - (a[1].weight || 0));
    const right = (l) => (l.bills != null ? `${l.bills} bills` : l.agree != null ? `${Math.round(l.agree * 100)}% same side` : l.amount != null ? kmoney(l.amount) : l.shared != null ? `${l.shared} shared` : "");
    info.innerHTML = `${close}<div class="eyebrow">${esc(n.branch)} member</div><div class="d-title sm">${photoUrl(n.id) ? `<img class="face" src="${esc(photoUrl(n.id))}" alt="">` : partyDotCode(n.party)}${esc(n.label)}</div>
      <div class="d-sub">${esc(n.district)}${n.county ? `, ${esc(n.county)} County` : ""}${n.leader ? `<br>${esc(n.leader)}` : ""}</div>
      <div class="mt">${clusterLine}</div>
      <div class="sec"><h3>${NET.mode === "issues" ? "Issues" : "Closest links"}<span class="hint">Click a row to follow it</span></h3>${linked.slice(0, 14).map(([m, l]) => row(m, right(l))).join("") || `<div class="d-sub">No links</div>`}</div>
      <div class="acts"><a class="btn" data-go="member:${esc(n.id)}"><i class="ph-light ph-user"></i>Member page</a></div>`;
  } else if (n.kind === "keyword") {
    info.innerHTML = `${close}<div class="eyebrow">Keyword${n.custom ? ", yours" : ""}</div><div class="d-title sm">${esc(n.label)}</div>
      <div class="d-sub">Matches ${esc(n.terms.join(", "))} in bill titles and summaries</div><div class="mt">${clusterLine}</div><div id="netkw">${loading("Finding bills")}</div>`;
    loadIssueBills(n.terms, null, "#netkw", id);
  } else if (n.kind === "committee") {
    info.innerHTML = `${close}<div class="eyebrow">${esc(n.branch)} committee</div><div class="d-title sm">${esc(n.fullName)}</div><div class="mt">${clusterLine}</div>
      <div class="sec"><h3>Members</h3>${neigh.sort((a, b) => a.label.localeCompare(b.label)).map((m) => row(m, m.district || "")).join("")}</div>
      <div class="acts"><a class="btn" data-go="committee:${esc(n.code)}"><i class="ph-light ph-users-three"></i>Committee page</a></div>`;
  } else if (n.kind === "lobbyist") {
    const gifts = neigh.filter((m) => m.kind === "member").map((m) => [m, linkTo(m)]).sort((a, b) => (b[1].amount || 0) - (a[1].amount || 0));
    const clients = neigh.filter((m) => m.kind === "client");
    info.innerHTML = `${close}<div class="eyebrow">Lobbyist</div><div class="d-title sm">${esc(n.label)}</div>
      <div class="d-sub">${n.employer ? esc(n.employer) + ". " : ""}Gave ${kmoney(n.total)} to ${n.recipients} members on the map</div><div class="mt">${clusterLine}</div>
      ${clients.length ? `<div class="sec"><h3>Clients and employers</h3>${clients.map((m) => row(m, "")).join("")}</div>` : ""}
      <div class="sec"><h3>Recipients</h3>${gifts.map(([m, l]) => row(m, kmoney(l.amount))).join("")}</div>`;
  } else if (n.kind === "client") {
    const lobs = neigh.filter((m) => m.kind === "lobbyist");
    const sponsors = neigh.filter((m) => m.kind === "member").map((m) => [m, linkTo(m)]);
    info.innerHTML = `${close}<div class="eyebrow">${n.clientKind === "employer" ? "Employer (from OCPF)" : "Lobbying client"}</div><div class="d-title sm">${esc(n.label)}</div><div class="mt">${clusterLine}</div>
      ${lobs.length ? `<div class="sec"><h3>Lobbyists</h3>${lobs.map((m) => row(m, kmoney(m.total))).join("")}</div>` : ""}
      ${sponsors.length ? `<div class="sec"><h3>Lead sponsors of bills it lobbied</h3>${sponsors.map(([m, l]) => row(m, (l.bills || []).join(", "))).join("")}</div>` : ""}`;
  } else {
    const gifts = neigh.map((m) => [m, linkTo(m)]).sort((a, b) => (b[1].amount || 0) - (a[1].amount || 0));
    info.innerHTML = `${close}<div class="eyebrow">${esc(n.donorType)}</div><div class="d-title sm">${esc(n.label)}</div>
      <div class="d-sub">${n.employer ? esc(n.employer) + ". " : ""}Gave ${kmoney(n.total)} to ${n.recipients} members on the map (2025 and 2026 reports)</div><div class="mt">${clusterLine}</div>
      <div class="sec"><h3>Recipients</h3>${gifts.map(([m, l]) => row(m, kmoney(l.amount))).join("")}</div>`;
  }
}
const partyDotCode = (p) => `<span class="party ${p === "D" ? "D" : p === "R" ? "R" : "I"}"></span>`;

async function loadIssueBills(terms, member, sel, forId) {
  const a = netArgs();
  let d;
  try { d = await api.q("netIssueBills", { terms, member, stages: a.stages, since: a.since, until: a.until, role: a.role }); }
  catch (err) { const el = $(sel); if (el) el.innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
  const el = $(sel); if (!el || (forId && NET.sel !== forId && !member)) return;
  const stageLine = Object.entries(d.stages).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${v} ${SHORT[k] || k}`).join(", ");
  el.innerHTML = `<div class="sec"><h3>${d.total.toLocaleString()} bills</h3><div class="d-sub">${esc(stageLine)}</div></div>
    ${!member && d.sponsors.length ? `<div class="sec"><h3>Most bills</h3>${d.sponsors.map((s) => `<button class="nrow" data-netsel="${esc(s.id)}">${partyDotCode(s.party)}<span class="grow">${esc(s.name)}</span><span class="sub">${s.bills}</span></button>`).join("")}</div>` : ""}
    <div class="sec"><h3>Bills</h3>${d.bills.map((b) => `<a class="nbill" data-go="bill:${esc(b.id)}"><span class="num">${esc(b.number)}</span><span class="grow">${esc(b.title)}</span>${pill(b.stage)}</a>`).join("") || `<div class="d-sub">None</div>`}</div>`;
}

async function selectLink(l) {
  const a = l.source, b = l.target;
  const info = $("#netinfo");
  NET.sel = null; NET.selSet = null;
  info.hidden = false;
  const close = `<button class="x" data-netclose title="Close"><i class="ph-light ph-x"></i></button>`;
  if (a.kind === "member" && b.kind === "member") {
    info.innerHTML = `${close}<div class="eyebrow">Link</div><div class="d-title sm">${esc(a.label)} and ${esc(b.label)}</div><div id="netpair">${loading()}</div>`;
    if (NET.link === "votes") { $("#netpair").innerHTML = `<div class="d-sub">Took the same side on ${Math.round(l.agree * 100)}% of the ${l.shared} roll calls where their party split and both voted. Two members picked at random from their party would usually agree less often.</div>`; return; }
    const args = netArgs();
    let d;
    try { d = await api.q("netPair", { a: a.id, b: b.id, link: NET.link, donorTypes: args.donorTypes, stages: args.stages, since: args.since, until: args.until }); }
    catch (err) { $("#netpair").innerHTML = `<div class="err">${esc(err.message)}</div>`; return; }
    const el = $("#netpair"); if (!el) return;
    el.innerHTML = d.donors ? `<div class="sec"><h3>${d.donors.length}${d.donors.length === 30 ? "+" : ""} shared donors</h3>${d.donors.map((x) => `<div class="nrow static"><span class="grow">${esc(x.who)}${x.employer ? `<span class="sub"> ${esc(x.employer)}</span>` : ""}</span><span class="sub">${kmoney(x.toA)} / ${kmoney(x.toB)}</span></div>`).join("")}</div>`
      : `<div class="sec"><h3>${d.bills.length}${d.bills.length === 40 ? "+" : ""} bills they both sponsor</h3>${d.bills.map((x) => `<a class="nbill" data-go="bill:${esc(x.id)}"><span class="num">${esc(x.number)}</span><span class="grow">${esc(x.title)}</span>${pill(x.stage)}</a>`).join("")}</div>`;
  } else if (a.kind === "keyword" || b.kind === "keyword") {
    const kw = a.kind === "keyword" ? a : b, m = a.kind === "keyword" ? b : a;
    if (m.kind === "keyword") {
      info.innerHTML = `${close}<div class="eyebrow">Link</div><div class="d-title sm">${esc(a.label)} and ${esc(b.label)}</div><div class="d-sub">${l.shared} bills match both</div>`;
      return;
    }
    info.innerHTML = `${close}<div class="eyebrow">Link</div><div class="d-title sm">${esc(m.label)} on ${esc(kw.label)}</div><div id="netkwm">${loading()}</div>`;
    loadIssueBills(kw.terms, m.id, "#netkwm");
  } else selectNode((a.kind === "member" ? b : a).id, false);
}

function showCluster(id) {
  const info = $("#netinfo");
  const c = id == null ? null : NET.data?.clusters[id];
  if (!c) { info.hidden = true; return; }
  NET.sel = null; NET.selSet = null;
  const members = NET.graph.graphData().nodes.filter((n) => n.cluster === id);
  const people = members.filter((n) => n.kind === "member").sort((a, b) => (b.degree || 0) - (a.degree || 0));
  const hubs = members.filter((n) => n.kind !== "member" && n.kind !== "cluster").sort((a, b) => (b.bills || b.seats || b.recipients || b.lobbyists || 0) - (a.bills || a.seats || a.recipients || a.lobbyists || 0));
  const tot = c.parties.D + c.parties.R + c.parties.O;
  info.hidden = false;
  info.innerHTML = `<button class="x" data-netclose title="Close"><i class="ph-light ph-x"></i></button><div class="eyebrow">Cluster</div>
    <div class="d-title sm"><i class="sw lg" style="background:${clusterColor(id)}"></i>${esc(clusterTitle(c))}</div>
    ${NET.mode === "people" ? `<div class="d-sub">${c.issues?.length
      ? `Named for its policy focus: these members file noticeably more ${esc(c.issues.join(", "))} bills than the other members on this map (bills they filed count more than ones they cosponsored)`
      : c.committee ? `Named for its policy focus: no keyword stands out, but these members' bills go to ${esc(c.committee)} noticeably more often than the other members' do`
      : "No standout issue or committee: their bills spread across topics about the same as everyone else's on this map, so the cluster has a number instead of a name"}</div>` : ""}
    <div class="d-sub">${people.length} members${tot ? `: ${c.parties.D} Democrats, ${c.parties.R} Republicans${c.parties.O ? `, ${c.parties.O} other` : ""}` : ""}${c.regions?.length ? `. Mostly ${c.regions.map((r) => `${r.v} (${r.n})`).join(", ")}` : ""}</div>
    ${hubs.length ? `<div class="sec"><h3>${NET.mode === "issues" ? "Keywords" : NET.link === "committees" ? "Committees" : NET.link === "lobbying" ? "Lobbyists and clients" : "Donors"}</h3>${hubs.slice(0, 20).map((m) => `<button class="nrow" data-netsel="${esc(m.id)}"><i class="sw" style="background:${nodeColor(m)}"></i><span class="grow">${esc(m.label)}</span><span class="sub">${m.bills ?? m.seats ?? m.recipients ?? m.lobbyists ?? ""}</span></button>`).join("")}</div>` : ""}
    <div class="sec"><h3>Members<span class="hint">Most connected first</span></h3>${people.map((m) => `<button class="nrow" data-netsel="${esc(m.id)}">${photoUrl(m.id) ? `<img class="mini" src="${esc(photoUrl(m.id))}" alt="">` : partyDotCode(m.party)}<span class="grow">${esc(m.label)}</span><span class="sub">${esc(m.district || "")}</span></button>`).join("")}</div>`;
}

document.addEventListener("click", (e) => {
  if (S.tab !== "network") return;
  if (e.target.closest("[data-netclose]")) { NET.sel = null; NET.selSet = null; NET.focusCluster = null; $("#netinfo").hidden = true; paintClusters(); refreshGraph(); return; }
  const s = e.target.closest("[data-netsel]");
  if (s) { selectNode(s.dataset.netsel, true); return; }
  const p = e.target.closest("[data-contact]");
  if (p) { api.openContact(p.dataset.contact).catch((err) => toast(`Couldn't open People: ${err.message}`)); return; }
  const c = e.target.closest("[data-cluster-go]");
  if (c) { NET.focusCluster = +c.dataset.clusterGo; showCluster(NET.focusCluster); paintClusters(); refreshGraph(); }
});
