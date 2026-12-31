// Network maps for Beacon Hill Data. Runs in the query worker.
// people(): legislators linked by cosponsorship, roll call votes, shared donors,
// committee seats, or lobbyists and clients from ma_lobbying.db (lobby-match.js). issues(): keywords linked to each other by shared bills
// and to the members who sponsor those bills. Both return nodes, links and
// clusters ready for force-graph. Clusters come from consensus Louvain over
// statistically significant ties (see sharedGroups and consensusClusters);
// the lines drawn are only the strongest few per member.
const Graph = require("graphology");
const { lobbyGraph } = require("./lobby-match");
const louvain = require("graphology-communities-louvain");

const COUNTIES = ["Barnstable", "Berkshire", "Bristol", "Dukes", "Essex", "Franklin", "Hampden", "Hampshire",
  "Middlesex", "Nantucket", "Norfolk", "Plymouth", "Suffolk", "Worcester"];
const REGION_OF = {
  Berkshire: "West", Franklin: "West", Hampden: "West", Hampshire: "West",
  Worcester: "Central",
  Essex: "Northeast", Middlesex: "Northeast",
  Suffolk: "Boston area", Norfolk: "Boston area",
  Bristol: "Southeast", Plymouth: "Southeast", Barnstable: "Southeast", Dukes: "Southeast", Nantucket: "Southeast",
};
const REGIONS = ["Boston area", "Northeast", "Central", "Southeast", "West"];

// First county named in a district ("2nd Plymouth and Norfolk" is Plymouth)
function countyOf(district) {
  const d = String(district || "");
  if (/cape and islands/i.test(d)) return "Barnstable";
  let best = null, at = Infinity;
  for (const c of COUNTIES) {
    const i = d.indexOf(c);
    if (i >= 0 && i < at) { best = c; at = i; }
  }
  return best;
}

const DONOR_TYPES = { individual: [201], committee: [202], union: [203], business: [211] };

// The starting keyword set. terms are OR'd phrase matches on bill titles and summaries.
const DEFAULT_KEYWORDS = [
  ["ICE", ["immigration and customs enforcement", "civil immigration", "immigration detention", "immigration enforcement", "immigrant"]],
  ["Healthcare", ["health care", "health insurance", "masshealth", "hospital"]],
  ["SNAP", ["snap", "supplemental nutrition", "food assistance", "food insecurity"]],
  ["Unions", ["union", "collective bargaining", "labor organization"]],
  ["Housing", ["affordable housing", "housing production", "zoning"]],
  ["Tenants", ["rent control", "rent stabilization", "tenant", "eviction"]],
  ["Climate", ["climate", "greenhouse gas", "emissions", "clean energy"]],
  ["Energy", ["electricity", "utility rates", "natural gas", "solar"]],
  // Not bare "mbta": that also matches the MBTA Communities zoning law
  ["Transit", ["public transit", "regional transit", "commuter rail", "transit authority", "bus service", "the ride", "mbta service", "mbta fare",
    "mbta advisory", "mbta police", "mbta assessment", "mbta property", "mbta maintenance", "efficiency and cost effectiveness of the mbta"]],
  ["Schools", ["school", "teacher", "education"]],
  ["Higher ed", ["public higher education", "college", "university", "tuition"]],
  ["Policing", ["police", "law enforcement"]],
  ["Criminal justice", ["criminal record", "sentencing", "bail", "expungement"]],
  ["Prisons", ["prison", "correctional", "incarcerated", "jail"]],
  ["Guns", ["firearm", "gun", "ammunition"]],
  ["Abortion", ["abortion", "reproductive health", "reproductive"]],
  ["LGBTQ", ["lgbtq", "gender identity", "transgender", "sexual orientation"]],
  ["Taxes", ["tax credit", "income tax", "property tax", "tax relief"]],
  ["Wages", ["minimum wage", "wage theft", "earned income"]],
  ["Childcare", ["child care", "childcare", "early education"]],
  ["Mental health", ["mental health", "behavioral health", "suicide"]],
  ["Opioids", ["opioid", "substance use", "overdose", "addiction"]],
  ["Veterans", ["veteran"]],
  ["Voting", ["election", "voter", "ballot"]],
  ["Transparency", ["public records", "open meeting", "transparency"]],
  ["Cannabis", ["cannabis", "marijuana"]],
  ["Gambling", ["sports wagering", "gaming", "casino", "lottery"]],
  ["AI and tech", ["artificial intelligence", "algorithm", "data privacy", "broadband"]],
  ["Environment", ["pfas", "wetland", "pollution", "drinking water", "conservation"]],
  ["Elder care", ["elder", "nursing home", "long-term care", "senior"]],
].map(([label, terms]) => ({ label, terms }));

// FTS5 query from a list of phrases: each phrase matched as written (porter stems), OR'd
function termsQuery(terms) {
  const parts = (terms || []).map((t) => (String(t).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(" ")).filter(Boolean);
  return parts.length ? parts.map((p) => `"${p}"`).join(" OR ") : null;
}

// Small seeded random so the same filters give the same clusters
function seeded(seed = 7) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const listOf = (v) => (Array.isArray(v) ? v.filter(Boolean) : v ? [v] : []);
const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
const partyCode = (p) => (/^Dem/i.test(p || "") ? "D" : /^Rep/i.test(p || "") ? "R" : "O");
const titleCase = (s) => String(s || "").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

// A seeded random number for one pair, the same whichever way round: breaks
// ties between equal links without favoring whoever sorts first by name
function pairRand(a, b, seed = 7) {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return seeded(((lo * 100003 + hi) ^ Math.imul(seed, 2654435761)) >>> 0)();
}

// Which links to draw: an edge stays when it is among either end's k
// strongest (by e.s). Drawing only; clusters never depend on this.
function strongest(n, edges, k, seed = 7) {
  const best = Array.from({ length: n }, () => []);
  for (const e of edges) {
    if (!(e.s > 0)) continue;
    const t = pairRand(e.a, e.b, seed);
    best[e.a].push([e.s, t, e]); best[e.b].push([e.s, t, e]);
  }
  const out = new Set();
  for (const list of best) {
    list.sort((x, y) => y[0] - x[0] || y[1] - x[1]);
    for (const [, , e] of list.slice(0, k)) out.add(e);
  }
  return [...out];
}

// ---- statistics ----
function logFactorials(n) {
  const lf = new Float64Array(n + 2);
  for (let i = 2; i <= n + 1; i++) lf[i] = lf[i - 1] + Math.log(i);
  return lf;
}
// P(X >= k) when X counts successes in n draws (without replacement) from N items, K of them successes
function hyperTail(k, K, n, N, lf) {
  const lo = Math.max(0, n - (N - K)), hi = Math.min(K, n);
  if (k <= lo) return 1;
  if (k > hi) return 0;
  const lC = (a, b) => lf[a] - lf[b] - lf[a - b];
  let term = Math.exp(lC(K, k) + lC(N - K, n - k) - lC(N, n));
  let sum = term;
  for (let x = k; x < hi; x++) {
    term *= ((K - x) * (n - x)) / ((x + 1) * (N - K - n + x + 1));
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return Math.min(1, sum);
}
// Benjamini-Hochberg: indices of the p-values that pass at false discovery rate q
function passBH(ps, q) {
  const order = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
  let cut = -1;
  order.forEach(([p], r) => { if (p <= (q * (r + 1)) / order.length) cut = r; });
  return new Set(order.slice(0, cut + 1).map(([, i]) => i));
}

// Members linked through shared groups (bills, donors, committees).
// groups: arrays of member indices, one per bill/donor/committee, singletons
// included (they count toward how many groups each member is in).
// Each group adds 1/(size-1) to every pair in it (Newman's collaboration
// weight), so a 100-signer bill counts for less than a 3-signer one.
// With backbone, a pair is kept only when the number of groups they share
// is very unlikely by chance given how many groups each is in
// (hypergeometric p < P_BACKBONE); otherwise every pair that shares one is kept.
const P_BACKBONE = 1e-4;
function sharedGroups(n, groups, { backbone = true } = {}) {
  const deg = new Float64Array(n), raw = new Float64Array(n * n), wt = new Float64Array(n * n);
  for (const g of groups) {
    for (const i of g) deg[i]++;
    if (g.length < 2) continue;
    const w = 1 / (g.length - 1);
    for (let x = 0; x < g.length; x++) for (let y = x + 1; y < g.length; y++) {
      const a = Math.min(g[x], g[y]), b = Math.max(g[x], g[y]);
      raw[a * n + b]++; wt[a * n + b] += w;
    }
  }
  const N = groups.length;
  const lf = backbone ? logFactorials(N) : null;
  const edges = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
    const k = raw[a * n + b];
    if (!k) continue;
    let p = null;
    if (backbone) {
      if (k <= (deg[a] * deg[b]) / N) continue;
      p = hyperTail(k, deg[a], deg[b], N, lf);
      if (!(p < P_BACKBONE)) continue;
    }
    edges.push({ a, b, w: wt[a * n + b], shared: k, p });
  }
  // Drawing score: the weight relative to each end's total, so prolific members don't take every line
  const strength = new Float64Array(n);
  for (const e of edges) { strength[e.a] += e.w; strength[e.b] += e.w; }
  for (const e of edges) e.s = e.w / Math.sqrt(strength[e.a] * strength[e.b]);
  return { edges, deg, N };
}

// Consensus Louvain: RUNS seeded runs, keep pairs that land together in at
// least half of them, then one more Louvain on that agreement graph. Gives the
// same clusters on every reload and barely moves when the seed changes.
// edges: [{a, b, w}] over 0..n-1. Returns an Int32Array of raw labels, -1 for no edges.
const RUNS = 50;
function consensusClusters(n, edges, resolution = 1, runs = RUNS, seed0 = 1000) {
  const label = new Int32Array(n).fill(-1);
  const g = new Graph.UndirectedGraph();
  for (const e of edges) {
    if (!(e.w > 0) || e.a === e.b) continue;
    if (!g.hasNode(e.a)) g.addNode(e.a);
    if (!g.hasNode(e.b)) g.addNode(e.b);
    if (g.hasEdge(e.a, e.b)) g.updateEdgeAttribute(e.a, e.b, "weight", (w) => w + e.w);
    else g.addEdge(e.a, e.b, { weight: e.w });
  }
  if (!g.size) return label;
  const nodes = g.nodes().map(Number);
  const co = new Float32Array(n * n);
  for (let r = 0; r < runs; r++) {
    const c = louvain(g, { getEdgeWeight: "weight", resolution, rng: seeded(seed0 + r * 7919) });
    const by = new Map();
    for (const i of nodes) { const k = c[i]; if (!by.has(k)) by.set(k, []); by.get(k).push(i); }
    for (const grp of by.values()) for (let x = 0; x < grp.length; x++) for (let y = x + 1; y < grp.length; y++) {
      const a = Math.min(grp[x], grp[y]), b = Math.max(grp[x], grp[y]);
      co[a * n + b]++;
    }
  }
  const h = new Graph.UndirectedGraph();
  for (const i of nodes) h.addNode(i);
  for (const a of nodes) for (const b of nodes) {
    if (a >= b) continue;
    const v = co[a * n + b] / runs;
    if (v >= 0.5) h.addEdge(a, b, { weight: v });
  }
  const fin = h.size ? louvain(h, { getEdgeWeight: "weight", rng: seeded(7) }) : {};
  const keyOf = (i) => (fin[i] != null ? "c" + fin[i] : "s" + i);
  const count = new Map(), ids = new Map();
  for (const i of nodes) count.set(keyOf(i), (count.get(keyOf(i)) || 0) + 1);
  for (const i of nodes) { const k = keyOf(i); if (!ids.has(k)) ids.set(k, ids.size); label[i] = ids.get(k); }
  // A member that never settled with anyone joins whoever it sat with most often
  for (const i of nodes) {
    if (count.get(keyOf(i)) > 1) continue;
    let best = -1, top = 0;
    for (const j of nodes) {
      if (j === i) continue;
      const v = co[Math.min(i, j) * n + Math.max(i, j)];
      if (v > top) { top = v; best = j; }
    }
    if (best >= 0) label[i] = label[best];
  }
  return label;
}

// Number clusters by size, give hubs and other unclustered nodes (committees,
// donors, lobbyists and clients, members in the issues map) the cluster they
// link to most, and summarize.
// label: Map node id -> raw label for the nodes that were clustered.
// edges: the clustering edges as {source, target, w}, for cluster-to-cluster ties.
function finishClusters(nodes, links, label, describe, edges = []) {
  const raw = new Map();
  for (const n of nodes) {
    const c = label.get(n.id);
    if (c == null || c < 0) continue;
    raw.set(c, (raw.get(c) || 0) + 1);
  }
  const order = [...raw.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([c]) => c);
  const index = new Map(order.map((c, i) => [c, i]));
  for (const n of nodes) { const c = label.get(n.id); n.cluster = c == null || c < 0 ? -1 : index.get(c); }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pull = new Map();
  for (const l of links) for (const [x, y] of [[l.source, l.target], [l.target, l.source]]) {
    const a = byId.get(x), b = byId.get(y);
    if (!a || !b || label.has(a.id) || b.cluster == null || b.cluster < 0 || !label.has(b.id)) continue;
    if (!pull.has(x)) pull.set(x, new Map());
    const m = pull.get(x); m.set(b.cluster, (m.get(b.cluster) || 0) + (l.weight || 1));
  }
  for (const [id, m] of pull) byId.get(id).cluster = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  // Hubs that link only to other hubs (lobbying clients tied to their
  // lobbyists) take the cluster of the hubs placed just above
  const second = new Map();
  for (const l of links) for (const [x, y] of [[l.source, l.target], [l.target, l.source]]) {
    const a = byId.get(x), b = byId.get(y);
    if (!a || !b || label.has(a.id) || a.cluster >= 0 || label.has(b.id) || !(b.cluster >= 0)) continue;
    if (!second.has(x)) second.set(x, new Map());
    const m = second.get(x); m.set(b.cluster, (m.get(b.cluster) || 0) + (l.weight || 1));
  }
  for (const [id, m] of second) byId.get(id).cluster = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const groups = order.map(() => []);
  for (const n of nodes) if (n.cluster >= 0) groups[n.cluster].push(n);
  const clusters = groups.map((members, i) => {
    members.sort((a, b) => (b.degree || 0) - (a.degree || 0));
    return { id: i, size: members.length, ...describe(members) };
  });
  // How strongly each pair of clusters is tied, for placing them on the map
  const between = new Map();
  for (const e of edges) {
    const a = byId.get(e.source)?.cluster, b = byId.get(e.target)?.cluster;
    if (a == null || b == null || a < 0 || b < 0 || a === b) continue;
    const key = Math.min(a, b) + "|" + Math.max(a, b);
    between.set(key, (between.get(key) || 0) + e.w);
  }
  const ties = [...between.entries()].map(([k, w]) => { const [a, b] = k.split("|").map(Number); return { a, b, w }; });
  return { clusters, between: ties };
}

function partyMix(members) {
  const m = { D: 0, R: 0, O: 0 };
  for (const n of members) if (n.party) m[n.party]++;
  return m;
}
function topOf(members, key, k = 2) {
  const c = new Map();
  for (const n of members) if (n[key]) c.set(n[key], (c.get(n[key]) || 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([v, n]) => ({ v, n }));
}

const NO_LOBBY = { all: () => [], available: () => false };

const COUNTED_TYPES = new Set(["Bill", "Resolve"]);
const countable = (b) => COUNTED_TYPES.has(b.legislation_type) || (b.legislation_type == null && /^\s*(an act|resolve)/i.test(b.title || ""));

// One plain line per map: what a cluster and a line mean
const EXPLAIN = {
  cosponsor: "A line means two members sign the same bills far more often than chance would give, counting crowded bills for less. A cluster is a group that does this with each other. Each cluster is named for its policy focus: the issues its members file noticeably more bills on, or the committee their bills go to most, or a number when nothing stands out.",
  votes: "Members are compared only on roll calls where their own party split. A line means two members took the same side unusually often; a cluster is a bloc inside a party. Each cluster is named for its policy focus: the issues its members file noticeably more bills on, or the committee their bills go to most, or a number when nothing stands out.",
  donors: "A line means two members' campaigns share far more donors than chance would give, counting donors who give to everyone for less. A cluster is a group with a shared donor base. Each cluster is named for its policy focus: the issues its members file noticeably more bills on, or the committee their bills go to most, or a number when nothing stands out.",
  committees: "Members are grouped by the committees they share, counting big committees for less. Each committee sits with the group most of its members are in. Each cluster is named for its policy focus: the issues its members file noticeably more bills on, or the committee their bills go to most, or a number when nothing stands out.",
  lobbying: "Lobbyists link to the members their campaign money went to, and clients to their lobbyists. Members are clustered on the lobbyists and clients they share; each lobbyist and client sits with the cluster it links to most. Each cluster is named for its policy focus: the issues its members file noticeably more bills on, or the committee their bills go to most, or a number when nothing stands out.",
  issues: "A line between issues means they show up on the same bills. Each member joins the cluster of the issues they file on most.",
};

const { ROLE_WEIGHT, roleWeight } = require("./weights");
// Committees that see bills on every subject say nothing about a cluster's policy focus
const PROCEDURAL = /ways and means|rules|third reading|steering|ethics|post audit|personnel|census|intergovernmental|initiative petitions|subcommittee|engrossed/i;

// Names clusters by policy focus, never after a person: the standout issues
// ("Housing and tenants policy cluster"), else the committee their bills go to
// out of proportion, else a number. Sets c.title and c.theme ("issues",
// "committee" or null).
function nameClusters(clusters) {
  // Sentence case, acronyms kept: "Health Care Financing" -> "Health care financing", "ICE" stays
  const phrase = (labels) => labels.map((l) => String(l).replace(/\s+policy$/i, "")).join(" and ").split(/\s+/)
    .map((w, i) => (/^[A-Z]{2,}\b/.test(w) ? w : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w.toLowerCase())).join(" ");
  const used = new Map();
  clusters.forEach((c, i) => {
    if (c.issues?.length) { c.theme = "issues"; c.title = `${phrase(c.issues.slice(0, 2))} policy cluster`; }
    else if (c.committee) { c.theme = "committee"; c.title = `${phrase([c.committee])} policy cluster`; }
    else { c.theme = null; c.title = `Policy cluster ${i + 1}`; }
    // Two clusters with one theme get told apart by number
    const n = (used.get(c.title) || 0) + 1;
    used.set(c.title, n);
    if (n > 1) c.title += ` ${n}`;
  });
  return clusters;
}

function create({ all, billIndex, stageSet, lobby = NO_LOBBY }) {
  // ---- cached base data ----
  let base = null;
  function members() {
    if (base) return base;
    const leaders = new Map();
    for (const r of all("select member_code, position from leadership")) {
      if (!leaders.has(r.member_code)) leaders.set(r.member_code, []);
      leaders.get(r.member_code).push(r.position);
    }
    const seats = new Map();
    for (const r of all("select member_code, committee_code from committee_members")) {
      if (!seats.has(r.member_code)) seats.set(r.member_code, new Set());
      seats.get(r.member_code).add(r.committee_code);
    }
    const list = all("select member_code, name, branch, district, party, leadership_position from legislators order by name").map((l) => {
      const county = countyOf(l.district);
      const posts = leaders.get(l.member_code) || (l.leadership_position ? [l.leadership_position] : []);
      return {
        id: l.member_code, label: l.name, kind: "member", branch: l.branch, district: l.district,
        party: partyCode(l.party), partyName: l.party, county, region: REGION_OF[county] || null,
        leader: posts.length ? posts.join(", ") : null, seats: seats.get(l.member_code) || new Set(),
      };
    });
    base = { list, byId: new Map(list.map((m) => [m.id, m])) };
    return base;
  }

  let sponsorRows = null;
  const sponsorsByBill = () => {
    if (sponsorRows) return sponsorRows;
    sponsorRows = new Map();
    for (const r of all("select bill_id, sponsor_id, role from bill_sponsors")) {
      if (!sponsorRows.has(r.bill_id)) sponsorRows.set(r.bill_id, []);
      sponsorRows.get(r.bill_id).push(r);
    }
    return sponsorRows;
  };

  let filedOn = null;
  const filedDate = (id) => {
    if (!filedOn) filedOn = new Map(all("select bill_id, min(date) d from bill_actions group by bill_id").map((r) => [r.bill_id, r.d]));
    return filedOn.get(id) || null;
  };

  // Bills that pass the stage and date filters. Only bills and resolves count
  // (not orders, amendments, reports or resolutions); a few real bills have no
  // type yet, so an untyped "An Act..." or "Resolve..." counts too.
  function billFilter({ stages, since, until } = {}) {
    const set = stageSet(stages);
    const from = since ? String(since).slice(0, 10) : null;
    const to = until ? String(until).slice(0, 10) : null;
    return (b) => {
      if (!countable(b)) return false;
      if (set && !set.has(b.stage)) return false;
      if (from || to) {
        const d = filedDate(b.id);
        if (!d) return false;
        if (from && d < from) return false;
        if (to && d > to + "T99") return false;
      }
      return true;
    };
  }

  function memberFilter(args) {
    const chambers = listOf(args.chambers), parties = listOf(args.parties), regions = listOf(args.regions), comms = listOf(args.committees);
    return (m) => (!chambers.length || chambers.includes(m.branch))
      && (!parties.length || parties.includes(m.party))
      && (!regions.length || regions.includes(m.region))
      && (!comms.length || comms.some((c) => m.seats.has(c)))
      && (!args.leadersOnly || !!m.leader);
  }

  const nodeOut = (m) => ({ id: m.id, label: m.label, kind: "member", party: m.party, branch: m.branch, district: m.district,
    county: m.county, region: m.region, leader: m.leader, seats: m.seats.size });

  // ---- donors, cached: one row per (member, donor) ----
  let donorRows = null;
  function donors() {
    if (donorRows) return donorRows;
    donorRows = all(`select lo.member_code m, i.record_type_id t,
        lower(trim(coalesce(i.first_name || ' ', '') || coalesce(i.name, ''))) k,
        case when i.record_type_id = 201 then substr(coalesce(i.zip, ''), 1, 5) else '' end z,
        max(trim(coalesce(i.first_name || ' ', '') || coalesce(i.name, ''))) who, max(i.employer) employer,
        sum(i.amount) amount, count(*) gifts
      from legislator_ocpf lo join ocpf_reports r on r.cpf_id = lo.cpf_id join ocpf_report_items i on i.report_id = r.report_id
      where i.record_type_id in (201, 202, 203, 211)
        and r.report_id not in (select amendment_to_report_id from ocpf_reports where amendment_to_report_id is not null)
      group by m, t, k, z having k != ''`);
    return donorRows;
  }

  // Which starting keywords each bill matches, for the bills that pass the filters (cached per filter)
  const kwCache = new Map();
  function keywordsByBill(args) {
    const key = JSON.stringify([listOf(args.stages), args.since || "", args.until || ""]);
    if (kwCache.has(key)) return kwCache.get(key);
    const pass = billFilter(args);
    const map = new Map();
    DEFAULT_KEYWORDS.forEach((kw, i) => {
      for (const b of keywordBills(kw.terms, pass)) { if (!map.has(b.id)) map.set(b.id, []); map.get(b.id).push(i); }
    });
    if (kwCache.size > 20) kwCache.clear();
    kwCache.set(key, map);
    return map;
  }

  // Cluster labels: the issues a cluster files noticeably more bills on than the
  // other members on the map. Each bill is shared out among its sponsors by
  // role (ROLE_WEIGHT: filing counts five times a cosponsor's signature, and
  // the shares add up to 1 per bill), so one 100-signer bill can't make a label
  // and heavy cosponsors don't drown out the members who file.
  // A label needs a smoothed lift (v+5)/(E+5) above 1, a hypergeometric p-value
  // that survives Benjamini-Hochberg at q = 0.1 across every cluster and issue on
  // the map, and at least 5 distinct bills. Sets c.issues (empty means no standout issue).
  // Clusters with no standout issue are named for the policy committee their
  // bills go to noticeably more often (c.committee), and c.title puts it in
  // words: "Housing and tenants policy cluster", or "Policy cluster 3".
  const LABEL_Q = 0.1, LABEL_MIN_BILLS = 5, LABEL_SMOOTH = 5;
  const COMMITTEE_LIFT = 1.3, COMMITTEE_MIN_BILLS = 8;
  function labelClusters(clusters, nodes, args) {
    const K = DEFAULT_KEYWORDS.length, C = clusters.length;
    for (const c of clusters) { c.issues = []; c.committee = null; }
    if (!C) { nameClusters(clusters); return; }
    const pass = billFilter(args), sp = sponsorsByBill(), { byId } = members(), kwOf = keywordsByBill(args);
    const primaryOnly = args.role === "primary";
    const clusterOf = new Map(nodes.filter((n) => n.kind === "member").map((n) => [n.id, n.cluster]));
    const B = new Float64Array(C), V = new Float64Array(C * K), D = new Float64Array(C * K), kwTot = new Float64Array(K);
    // Committee referrals, the same way: weighted shares per cluster, distinct bills
    const CV = new Map(), CD = new Map(), cTot = new Map();
    const bump = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
    let tot = 0;
    for (const b of billIndex().bills) {
      if (!pass(b)) continue;
      const roles = new Map();
      for (const r of sp.get(b.id) || []) {
        if ((primaryOnly && r.role === "cosponsor") || !byId.has(r.sponsor_id)) continue;
        roles.set(r.sponsor_id, Math.max(roles.get(r.sponsor_id) || 0, roleWeight(r.role)));
      }
      const here = [...roles.keys()].filter((id) => clusterOf.has(id));
      if (!here.length) continue;
      const sum = [...roles.values()].reduce((s, w) => s + w, 0);
      const kws = kwOf.get(b.id) || [], comms = (b.committees || []).filter((c) => !PROCEDURAL.test(committeeLabel(c)));
      const seen = new Set();
      for (const id of here) {
        const share = roles.get(id) / sum;
        tot += share;
        for (const i of kws) kwTot[i] += share;
        for (const k of comms) bump(cTot, k, share);
        const c = clusterOf.get(id);
        if (c < 0) continue;
        B[c] += share;
        for (const i of kws) V[c * K + i] += share;
        for (const k of comms) bump(CV, c + "|" + k, share);
        if (!seen.has(c)) { seen.add(c); for (const i of kws) D[c * K + i]++; for (const k of comms) bump(CD, c + "|" + k, 1); }
      }
    }
    if (!tot) { nameClusters(clusters); return; }
    // The committee a cluster's bills go to most out of proportion
    clusters.forEach((cl, c) => {
      if (cl.people < 3) return;
      let best = null;
      for (const [k, all] of cTot) {
        const v = CV.get(c + "|" + k) || 0, E = (B[c] * all) / tot;
        const lift = (v + LABEL_SMOOTH) / (E + LABEL_SMOOTH);
        if (lift >= COMMITTEE_LIFT && (CD.get(c + "|" + k) || 0) >= COMMITTEE_MIN_BILLS && (!best || lift > best.lift)) best = { k, lift };
      }
      cl.committee = best ? committeeLabel(best.k) : null;
    });
    const N = Math.round(tot), lf = logFactorials(N + 1);
    const tests = [];
    clusters.forEach((cl, c) => {
      if (cl.people < 3) return;
      for (let i = 0; i < K; i++) {
        const v = V[c * K + i], E = (B[c] * kwTot[i]) / tot;
        const lift = (v + LABEL_SMOOTH) / (E + LABEL_SMOOTH);
        const p = v > E ? hyperTail(Math.round(v), Math.round(kwTot[i]), Math.round(B[c]), N, lf) : 1;
        tests.push({ c, i, p, lift, bills: D[c * K + i] });
      }
    });
    const ok = passBH(tests.map((t) => t.p), LABEL_Q);
    const keep = tests.filter((t, j) => ok.has(j) && t.lift > 1 && t.bills >= LABEL_MIN_BILLS);
    for (const cl of clusters) {
      cl.issues = keep.filter((t) => t.c === cl.id).sort((a, b) => b.lift - a.lift).slice(0, 3).map((t) => DEFAULT_KEYWORDS[t.i].label);
    }
    nameClusters(clusters);
  }

  // Committee code -> its subject ("Housing (J)" -> Housing)
  let committeeNames = null;
  function committeeLabel(code) {
    if (!committeeNames) {
      committeeNames = new Map();
      try {
        for (const c of all("select code, short_name, full_name from committees")) {
          const name = String(c.short_name || c.full_name || c.code).replace(/\s*\((J|H|S)\)\s*$/i, "")
            .replace(/^(Joint|House|Senate|Special Joint) Committee on (the )?/i, "").trim();
          committeeNames.set(c.code, name);
        }
      } catch {}
    }
    return committeeNames.get(code) || code;
  }

  // ---------- lobbying (ma_lobbying.db) ----------
  const lobbyAvailable = () => { try { return !!lobby.available(); } catch { return false; } };
  function lobbyNetwork(ms, args) {
    if (!lobbyAvailable()) {
      return { nodes: [], links: [], note: "No lobbying data yet. Run servers/datasette/ma-lobbying/load.py to build ma_lobbying.db." };
    }
    // OCPF rows already carry the legislator's member code (through legislator_ocpf); a recipient
    // without one is someone else (a mayor, a councilor), so only the Secretary's rows are matched by name
    const contributions = lobby.all("lobbyist_contributions", `select lobbyist_id, max(lobbyist_name) lobbyist_name, max(employer) employer,
        case when source = 'ocpf' then null else recipient_name end recipient_name, member_code, sum(amount) amount
      from lobbyist_contributions group by 1, 4, 5`);
    const ties = [];
    for (const t of ["registrations", "compensation", "lobbying_issues"]) {
      ties.push(...lobby.all(t, `select distinct lobbyist_id, client_id, client_name from ${t} where client_id is not null or client_name is not null`));
    }
    const issues = lobby.all("lobbying_issues", "select distinct client_id, client_name, lobbyist_id, bill_key, bill_ref from lobbying_issues where bill_key is not null or bill_ref is not null");
    const sp = sponsorsByBill();
    const g = lobbyGraph({
      members: ms, legislators: members().list.map((m) => ({ id: m.id, name: m.label })),
      contributions, ties, issues, bills: billIndex().bills, sponsorsOf: (id) => sp.get(id) || [],
      opts: { minRecipients: num(args.minRecipients, 1, 100, 3), maxLobbyists: num(args.maxLobbyists, 5, 200, 60), showClients: args.showClients !== false },
    });
    const sources = new Set(lobby.all("_sources", "select source from _sources").map((r) => r.source));
    const parts = [];
    if (sources.has("ocpf")) parts.push("Lobbyists include OCPF donors who list lobbyist or legislative agent as their occupation.");
    if (!sources.has("sec")) parts.push("Registered clients and lobbied bills show up once files from the Secretary's lobbyist search are imported (see ma-lobbying/README.md).");
    else if (!issues.length) parts.push("The imported files had no bill numbers, so clients link only to their lobbyists.");
    parts.push(`${g.stats.matched} of ${g.stats.contributions} contribution groups matched a legislator.`);
    return { ...g, note: parts.join(" ") };
  }

  // ---------- people ----------
  function people(args = {}) {
    const t0 = Date.now();
    const link = ["cosponsor", "votes", "donors", "committees", "lobbying"].includes(args.link) ? args.link : "cosponsor";
    const k = num(args.topK, 1, 30, 6);
    const resolution = num(args.resolution, 0.2, 3, 1);
    const { list } = members();
    const keepMember = memberFilter(args);
    const ms = list.filter(keepMember);
    const idx = new Map(ms.map((m, i) => [m.id, i]));
    const n = ms.length;
    const nodes = ms.map(nodeOut);
    let links = [];
    let note = null;
    // Clustering edges over member indices ({a, b, w}). Clusters come from these
    // alone; the links drawn (and the "links per member" slider) never change them.
    let edges = [];

    if (link === "cosponsor" || link === "donors") {
      const groups = [];
      if (link === "cosponsor") {
        const pass = billFilter(args);
        const sp = sponsorsByBill();
        const primaryOnly = args.role === "primary";
        for (const b of billIndex().bills) {
          if (!pass(b)) continue;
          const rows = sp.get(b.id) || [];
          const ids = [...new Set(rows.filter((r) => !primaryOnly || r.role !== "cosponsor").map((r) => idx.get(r.sponsor_id)).filter((x) => x != null))];
          if (ids.length) groups.push(ids);
        }
      } else {
        const types = new Set(listOf(args.donorTypes).flatMap((t) => DONOR_TYPES[t] || []));
        const by = new Map();
        for (const r of donors()) {
          if (types.size && !types.has(r.t)) continue;
          const i = idx.get(r.m);
          if (i == null) continue;
          const key = r.t + "|" + r.k + "|" + r.z;
          if (!by.has(key)) by.set(key, new Set());
          by.get(key).add(i);
        }
        for (const s of by.values()) groups.push([...s]);
        let matched = null;
        try { matched = new Set(all("select distinct member_code from legislator_ocpf").map((r) => r.member_code)); } catch {}
        const missing = matched ? ms.filter((m) => !matched.has(m.id)).length : 0;
        note = "Donor matches use the OCPF campaign account matched to each member by name and office."
          + (missing ? ` ${missing} of the ${n} members here have no matched account, so they have no donor links.` : "");
      }
      edges = sharedGroups(n, groups).edges;
      links = strongest(n, edges, k).map((e) => ({ source: ms[e.a].id, target: ms[e.b].id, weight: e.s, shared: e.shared }));

      if (link === "donors" && args.showDonors) {
        // Add the donors who gave to the most of the members on screen. They are
        // placed after clustering, with the cluster most of their recipients are in.
        const minR = num(args.minRecipients, 2, 100, 8);
        const types = new Set(listOf(args.donorTypes).flatMap((t) => DONOR_TYPES[t] || []));
        const by = new Map();
        for (const r of donors()) {
          if (types.size && !types.has(r.t)) continue;
          if (!idx.has(r.m)) continue;
          const key = r.t + "|" + r.k + "|" + r.z;
          if (!by.has(key)) by.set(key, { key, who: r.who, t: r.t, employer: r.employer, to: [], total: 0 });
          const d = by.get(key);
          d.to.push({ m: r.m, amount: r.amount }); d.total += r.amount;
        }
        const top = [...by.values()].filter((d) => d.to.length >= minR).sort((a, b) => b.to.length - a.to.length || b.total - a.total).slice(0, 60);
        const tname = { 201: "Individual", 202: "PAC or committee", 203: "Union or association", 211: "Business" };
        for (const d of top) {
          const id = "donor:" + d.key;
          nodes.push({ id, label: d.t === 201 ? titleCase(d.who) : d.who, kind: "donor", donorType: tname[d.t], employer: d.employer, recipients: d.to.length, total: d.total });
          for (const t of d.to) links.push({ source: id, target: t.m, weight: 0.15, amount: t.amount, donorLink: true });
        }
      }
    } else if (link === "votes") {
      // Party-line votes say only what party someone is in, so members are
      // compared within their own party caucus, on the roll calls where that
      // caucus split (at least SPLIT_MIN members and SPLIT_SHARE of it on the
      // losing side of the caucus, counted over the whole caucus, not just the
      // members on the map). Closer splits count for more (weight 2 x the
      // caucus minority share). A pair needs MIN_SHARED such roll calls in common.
      // Their edge is how much more often they agreed than two random caucus
      // members would, shrunk toward zero: sum(w * (same - expected)) / (sum(w) + 2).
      const SPLIT_MIN = 2, SPLIT_SHARE = 0.05, MIN_SHARED = 20;
      const { byId } = members();
      const votes = all("select roll_call_id r, member_code m, vote v from roll_call_votes where vote in ('Yeas', 'Nays')");
      const byRc = new Map();
      for (const v of votes) { const m = byId.get(v.m); if (!m) continue; if (!byRc.has(v.r)) byRc.set(v.r, []); byRc.get(v.r).push([m, v.v === "Yeas" ? 1 : 0]); }
      const cnt = new Float64Array(n * n), same = new Float64Array(n * n), ws = new Float64Array(n * n), wx = new Float64Array(n * n);
      const splits = new Map(), loaded = { House: 0, Senate: 0 };
      for (const [rc, list] of byRc) {
        const chamber = rc.startsWith("House-") ? "House" : "Senate";
        loaded[chamber]++;
        for (const party of ["D", "R"]) {
          const c = list.filter(([m]) => m.party === party);
          const t = c.length, y = c.filter((x) => x[1]).length, minor = Math.min(y, t - y);
          if (t < 2 || minor < SPLIT_MIN || minor / t < SPLIT_SHARE) continue;
          const key = chamber + " " + party;
          splits.set(key, (splits.get(key) || 0) + 1);
          const w = (2 * minor) / t, expect = (y / t) ** 2 + ((t - y) / t) ** 2;
          const here = c.map(([m, v]) => [idx.get(m.id), v]).filter(([i]) => i != null);
          for (let x = 0; x < here.length; x++) for (let z = x + 1; z < here.length; z++) {
            const a = Math.min(here[x][0], here[z][0]), b = Math.max(here[x][0], here[z][0]), j = a * n + b;
            const agree = here[x][1] === here[z][1] ? 1 : 0;
            cnt[j]++; same[j] += agree; ws[j] += w; wx[j] += w * (agree - expect);
          }
        }
      }
      for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
        const j = a * n + b;
        if (cnt[j] < MIN_SHARED) continue;
        const excess = wx[j] / (ws[j] + 2);
        if (excess > 0) edges.push({ a, b, w: excess, s: excess, agree: same[j] / cnt[j], shared: cnt[j] });
      }
      links = strongest(n, edges, k).map((e) => ({ source: ms[e.a].id, target: ms[e.b].id, weight: e.s, agree: e.agree, shared: e.shared }));
      const PARTY = { D: "Democrats", R: "Republicans" };
      const parts = [];
      for (const chamber of ["House", "Senate"]) for (const party of ["D", "R"]) {
        if (!ms.some((m) => m.branch === chamber && m.party === party)) continue;
        const c = splits.get(chamber + " " + party) || 0;
        const who = `${chamber} ${PARTY[party]}`;
        if (chamber === "House" && !loaded.House) continue;
        parts.push(c < MIN_SHARED
          ? `${who} split on only ${c} roll call${c === 1 ? "" : "s"}, too few to tell blocs apart, so they show without lines.`
          : `${who} split on ${c} roll calls.`);
      }
      note = parts.join(" ") + (ms.some((m) => m.branch === "House") && !loaded.House ? " No House roll calls are loaded yet: run load.py with its House roll call step." : "");
    } else if (link === "lobbying") {
      // Lobbyists (and their clients) as hub nodes, from ma_lobbying.db when it's there
      const g = lobbyNetwork(ms, args);
      nodes.push(...g.nodes); links = g.links; note = g.note;
      // Members are clustered on the lobbyists (and clients) they share, the way
      // the committee map does it: each hub is a group of the members it links
      // to directly. Hubs then sit with the cluster they link to most, and
      // clients tied only to lobbyists follow their lobbyists (finishClusters).
      const byHub = new Map();
      for (const l of links) {
        const [hub, m] = idx.has(l.target) && !idx.has(l.source) ? [l.source, l.target] : idx.has(l.source) && !idx.has(l.target) ? [l.target, l.source] : [];
        if (!hub) continue;
        if (!byHub.has(hub)) byHub.set(hub, new Set());
        byHub.get(hub).add(idx.get(m));
      }
      edges = sharedGroups(n, [...byHub.values()].map((x) => [...x]), { backbone: false }).edges;
    } else {
      // Committees as hub nodes. Members are clustered on the committees they
      // share (each committee adds 1/(seats-1) to every pair on it); each
      // committee then sits with the cluster most of its members are in.
      const comms = all("select code, full_name, short_name, branch from committees");
      const want = listOf(args.committees);
      const chambers = listOf(args.chambers);
      const groups = [];
      for (const c of comms) {
        const branch = /house/i.test(c.branch) ? "House" : /senate/i.test(c.branch) ? "Senate" : "Joint";
        if (want.length && !want.includes(c.code)) continue;
        if (chambers.length && branch !== "Joint" && !chambers.includes(branch)) continue;
        const seated = ms.filter((m) => m.seats.has(c.code));
        if (!seated.length) continue;
        const id = "committee:" + c.code;
        nodes.push({ id, label: c.short_name || c.full_name, fullName: c.full_name, kind: "committee", code: c.code, branch, seats: seated.length });
        for (const m of seated) links.push({ source: id, target: m.id, weight: 1 / Math.max(1, seated.length - 1), hubLink: true });
        groups.push(seated.map((m) => idx.get(m.id)));
      }
      edges = sharedGroups(n, groups, { backbone: false }).edges;
    }

    if (args.hideLonely) {
      const linked = new Set(links.flatMap((l) => [l.source, l.target]));
      for (let i = nodes.length - 1; i >= 0; i--) if (!linked.has(nodes[i].id)) nodes.splice(i, 1);
    }
    const describe = (group) => {
      const people = group.filter((g) => g.kind === "member");
      const hubs = group.filter((g) => g.kind !== "member").sort((a, b) => (b.seats || b.recipients || 0) - (a.seats || a.recipients || 0));
      return {
        lead: (people[0] || group[0]).label,
        hubs: hubs.slice(0, 3).map((h) => h.label),
        people: people.length,
        parties: partyMix(people),
        regions: topOf(people, "region"),
        branches: topOf(people, "branch"),
        top: group.slice(0, 6).map((g) => ({ id: g.id, label: g.label, kind: g.kind, party: g.party })),
      };
    };
    const lab = consensusClusters(n, edges, resolution);
    const label = new Map();
    ms.forEach((m, i) => { if (lab[i] >= 0) label.set(m.id, lab[i]); });
    // Dot size: how many members each one is tied to
    const partners = new Float64Array(n);
    for (const e of edges) { partners[e.a]++; partners[e.b]++; }
    for (const node of nodes) if (node.kind === "member") node.degree = partners[idx.get(node.id)];
    const { clusters, between } = finishClusters(nodes, links, label, describe, edges.map((e) => ({ source: ms[e.a].id, target: ms[e.b].id, w: e.w })));
    labelClusters(clusters, nodes, args);
    // On the committee map a cluster's own biggest committee is its theme when nothing stands out
    if (link === "committees") {
      for (const c of clusters) {
        const hub = (c.hubs || []).find((h) => !PROCEDURAL.test(h));
        if (!c.issues.length && !c.committee && hub) c.committee = hub.replace(/\s*\((J|H|S)\)\s*$/i, "");
      }
      nameClusters(clusters);
    }
    return { mode: "people", link, nodes, links, clusters, between, note, explain: EXPLAIN[link], regions: REGIONS, lobbyAvailable: lobbyAvailable(), took: Date.now() - t0 };
  }

  // ---------- issues ----------
  function keywordBills(terms, pass) {
    const q = termsQuery(terms);
    if (!q) return [];
    const { byId } = billIndex();
    let rows;
    try { rows = all("select b.id from bills_fts f join bills b on b.rowid = f.rowid where bills_fts match ?", q); }
    catch { return []; }
    return rows.map((r) => byId.get(r.id)).filter((b) => b && pass(b));
  }

  function issues(args = {}) {
    const t0 = Date.now();
    const kws = (Array.isArray(args.keywords) && args.keywords.length ? args.keywords : DEFAULT_KEYWORDS)
      .map((kw) => ({ label: String(kw.label || "").slice(0, 60), terms: listOf(kw.terms).map(String).slice(0, 12), custom: !!kw.custom }))
      .filter((kw) => kw.label && kw.terms.length);
    const pass = billFilter(args);
    const k = num(args.topK, 1, 20, 5);
    const resolution = num(args.resolution, 0.2, 3, 1);
    const sp = sponsorsByBill();
    const { byId: mById } = members();
    const keepMember = memberFilter(args);
    const primaryOnly = args.role === "primary";

    const sets = kws.map((kw) => new Set(keywordBills(kw.terms, pass).map((b) => b.id)));
    const nodes = kws.map((kw, i) => ({ id: "kw:" + kw.label.toLowerCase(), label: kw.label, kind: "keyword", terms: kw.terms, custom: kw.custom, bills: sets[i].size }));
    const links = [];
    const n = kws.length;
    // keyword to keyword: bills that match both
    const sharedKw = (a, b) => { let c = 0; const [s, t] = sets[a].size < sets[b].size ? [sets[a], sets[b]] : [sets[b], sets[a]]; for (const id of s) if (t.has(id)) c++; return c; };
    const sharedM = new Map();
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) sharedM.set(a * n + b, sharedKw(a, b));
    // Keywords are clustered on these links alone (cosine overlap of their bill
    // sets, pairs sharing 2+ bills). Members are placed afterward, so the
    // member-to-issue lines (a different scale) never pull keywords apart.
    const kwEdges = [];
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
      const c = sharedM.get(a * n + b);
      if (c >= 2) { const s = c / Math.sqrt(sets[a].size * sets[b].size); kwEdges.push({ a, b, w: s, s, shared: c }); }
    }
    for (const e of strongest(n, kwEdges, Math.max(2, Math.round(k / 2)))) {
      links.push({ source: nodes[e.a].id, target: nodes[e.b].id, weight: e.s, shared: e.shared, kwLink: true });
    }

    // members to keywords
    if (args.showMembers !== false) {
      const minBills = num(args.minBills, 1, 100, 3);
      const counts = new Map();
      kws.forEach((kw, i) => {
        for (const bid of sets[i]) for (const r of sp.get(bid) || []) {
          if (primaryOnly && r.role === "cosponsor") continue;
          const m = mById.get(r.sponsor_id);
          if (!m || !keepMember(m)) continue;
          if (!counts.has(m.id)) counts.set(m.id, new Map());
          const c = counts.get(m.id);
          c.set(i, (c.get(i) || 0) + 1);
        }
      });
      const per = num(args.perMember, 1, 10, 3);
      for (const [mid, c] of counts) {
        const total = [...c.values()].reduce((s, v) => s + v, 0);
        if (total < minBills) continue;
        // Rank a member's issues by how unusual their focus is, not raw size
        const ranked = [...c.entries()].map(([i, v]) => [i, v, v / Math.sqrt(sets[i].size || 1)]).sort((a, b) => b[2] - a[2]).slice(0, per);
        if (!ranked.length || ranked[0][1] < 1) continue;
        nodes.push({ ...nodeOut(mById.get(mid)), bills: total });
        for (const [i, v, s] of ranked) links.push({ source: mid, target: nodes[i].id, weight: s, bills: v });
      }
    }

    if (args.hideLonely) {
      const linked = new Set(links.flatMap((l) => [l.source, l.target]));
      for (let i = nodes.length - 1; i >= 0; i--) if (!linked.has(nodes[i].id) && nodes[i].kind !== "keyword") nodes.splice(i, 1);
    }
    const lab = consensusClusters(n, kwEdges, resolution);
    const label = new Map();
    for (let i = 0; i < n; i++) if (lab[i] >= 0) label.set(nodes[i].id, lab[i]);
    for (const node of nodes) node.degree = node.bills || 0;
    const { clusters, between } = finishClusters(nodes, links, label, (group) => {
      const words = group.filter((g) => g.kind === "keyword").sort((a, b) => b.bills - a.bills);
      const people = group.filter((g) => g.kind === "member");
      return {
        lead: words[0]?.label || people[0]?.label,
        hubs: words.slice(0, 4).map((w) => w.label),
        parties: partyMix(people),
        regions: topOf(people, "region"),
        members: people.length,
        top: people.slice(0, 5).map((g) => ({ id: g.id, label: g.label, kind: g.kind, party: g.party })),
      };
    }, kwEdges.map((e) => ({ source: nodes[e.a].id, target: nodes[e.b].id, w: e.w })));
    return { mode: "issues", nodes, links, clusters, between, explain: EXPLAIN.issues, regions: REGIONS, defaults: DEFAULT_KEYWORDS, took: Date.now() - t0 };
  }

  // Bills behind a keyword (optionally for one member), for the side panel
  function issueBills(args = {}) {
    const pass = billFilter(args);
    let bills = keywordBills(listOf(args.terms), pass);
    const sp = sponsorsByBill();
    const { byId } = members();
    const tally = new Map();
    for (const b of bills) for (const r of sp.get(b.id) || []) {
      if (!byId.has(r.sponsor_id)) continue;
      if (args.role === "primary" && r.role === "cosponsor") continue;
      tally.set(r.sponsor_id, (tally.get(r.sponsor_id) || 0) + 1);
    }
    if (args.member) bills = bills.filter((b) => (sp.get(b.id) || []).some((r) => r.sponsor_id === args.member));
    const order = { law: 0, enacted: 1, second: 2, first: 3, reported: 4, hearing: 5, committee: 6, filed: 7 };
    bills.sort((a, b) => (order[a.stage] ?? 9) - (order[b.stage] ?? 9) || String(b.last_action_date).localeCompare(String(a.last_action_date)));
    const stages = {};
    for (const b of bills) stages[b.stage] = (stages[b.stage] || 0) + 1;
    return {
      total: bills.length,
      stages,
      bills: bills.slice(0, 60).map(({ id, number, title, stage, primary_sponsor_name, party }) => ({ id, number, title, stage, sponsor: primary_sponsor_name, party })),
      sponsors: [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, c]) => ({ id, name: byId.get(id).label, party: byId.get(id).party, bills: c })),
    };
  }

  // Why two members are linked: their shared bills, donors or votes
  function pair({ a, b, link, ...args } = {}) {
    const { byId } = members();
    const A = byId.get(a), B = byId.get(b);
    if (!A || !B) throw new Error("Member not found");
    const out = { a: nodeOut(A), b: nodeOut(B), link };
    if (link === "donors") {
      const mine = new Map(), types = new Set(listOf(args.donorTypes).flatMap((t) => DONOR_TYPES[t] || []));
      for (const r of donors()) if (r.m === a && (!types.size || types.has(r.t))) mine.set(r.t + "|" + r.k + "|" + r.z, r);
      out.donors = donors().filter((r) => r.m === b && mine.has(r.t + "|" + r.k + "|" + r.z))
        .map((r) => ({ who: r.who, employer: r.employer, toA: mine.get(r.t + "|" + r.k + "|" + r.z).amount, toB: r.amount }))
        .sort((x, y) => y.toA + y.toB - x.toA - x.toB).slice(0, 30);
    } else {
      const pass = billFilter(args);
      const sp = sponsorsByBill();
      out.bills = billIndex().bills.filter((x) => pass(x)).filter((x) => {
        const ids = (sp.get(x.id) || []).map((r) => r.sponsor_id);
        return ids.includes(a) && ids.includes(b);
      }).slice(0, 40).map(({ id, number, title, stage }) => ({ id, number, title, stage }));
    }
    return out;
  }

  return { people, issues, issueBills, pair };
}

module.exports = {
  create, countyOf, termsQuery, DEFAULT_KEYWORDS, REGIONS, EXPLAIN,
  // for tests and audits
  sharedGroups, consensusClusters, strongest, hyperTail, logFactorials, passBH, countable, nameClusters, roleWeight, ROLE_WEIGHT,
};
