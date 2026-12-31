// District map: every House, Senate and Congressional district with its member,
// a few district stats, and a policy explorer. Terms are matched with full text
// search on bill titles and summaries (ma_politics.bills_fts). Each member gets
// a count of matching bills they filed or cosponsored, and k-means groups the
// members by the shape of that profile into policy clusters.
const { townKey, partyCode, median } = require("../lib");
const { reportsSql, reportTotals, LABEL: RAISED_LABEL } = require("../../raised");
const geo = require("../geo");
const { describeAll } = require("../context");
const fs = require("fs");
const path = require("path");

const CHAMBERS = {
  house: { table: "house_districts", rep: "rep_name", party: "rep_party", member: "member_code", branch: "House", label: "House" },
  senate: { table: "senate_districts", rep: "senator_name", party: "senator_party", member: "member_code", branch: "Senate", label: "Senate" },
  congress: { table: "congressional_districts", rep: "rep_name", party: "rep_party", member: null, branch: null, label: "Congress" },
};
const chamberOf = (c) => (CHAMBERS[c] ? c : "house");

// The starting term set. Same idea as Beacon's network map: each term is a
// list of phrases, OR'd. People can add their own ("Label: a, b" or one phrase).
const DEFAULT_TERMS = [
  ["Housing", ["affordable housing", "housing production", "zoning"]],
  ["Tenants", ["rent control", "rent stabilization", "tenant", "eviction"]],
  ["Healthcare", ["health care", "health insurance", "masshealth", "hospital"]],
  ["Mental health", ["mental health", "behavioral health", "suicide"]],
  ["Climate", ["climate", "greenhouse gas", "emissions", "clean energy"]],
  ["Transit", ["mbta", "public transit", "regional transit", "commuter rail"]],
  ["Schools", ["school", "teacher", "education"]],
  ["Criminal justice", ["criminal record", "sentencing", "bail", "expungement"]],
  ["Policing", ["police", "law enforcement"]],
  ["Guns", ["firearm", "gun", "ammunition"]],
  ["Taxes", ["tax credit", "income tax", "property tax", "tax relief"]],
  ["Labor", ["union", "collective bargaining", "minimum wage", "wage theft"]],
  ["Childcare", ["child care", "childcare", "early education"]],
  ["Immigration", ["immigrant", "immigration", "refugee"]],
  ["Veterans", ["veteran"]],
  ["Elder care", ["elder", "nursing home", "long-term care", "senior"]],
  ["AI and tech", ["artificial intelligence", "algorithm", "data privacy", "broadband"]],
  ["Animals", ["animal", "animal welfare", "pet", "wildlife"]],
].map(([label, terms]) => ({ label, terms }));

const DONOR_TYPES = [201, 202, 203, 211];

// FTS5 query from phrases: each phrase matched as written (porter stems), OR'd
function ftsQuery(terms) {
  const parts = (terms || []).map((t) => (String(t).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(" ")).filter(Boolean);
  return parts.length ? parts.map((p) => `"${p}"`).join(" OR ") : null;
}

// Clean a term list from the window: [{ label, terms: [..] }]
function cleanTerms(list) {
  const src = Array.isArray(list) && list.length ? list : DEFAULT_TERMS;
  const seen = new Set();
  return src.map((t) => ({
    label: String(t.label || "").trim().slice(0, 40),
    terms: (Array.isArray(t.terms) ? t.terms : [t.terms]).map((s) => String(s || "").trim().slice(0, 60)).filter(Boolean).slice(0, 12),
  })).filter((t) => t.label && t.terms.length && !seen.has(t.label.toLowerCase()) && seen.add(t.label.toLowerCase())).slice(0, 30);
}

// Bills matching a term: FTS when it's there, a title LIKE scan when it isn't
function termBillIds(d, terms) {
  return d.memo("termBills:" + JSON.stringify(terms), () => {
    const q = ftsQuery(terms);
    if (!q) return new Set();
    try {
      return new Set(d.all("select b.id from ma_politics.bills_fts f join ma_politics.bills b on b.rowid = f.rowid where f.bills_fts match ?", q).map((r) => r.id));
    } catch {
      const likes = terms.map(() => "lower(title) like ?").join(" or ");
      return new Set(d.all(`select id from ma_politics.bills where ${likes}`, ...terms.map((t) => `%${String(t).toLowerCase()}%`)).map((r) => r.id));
    }
  });
}

// bill id -> member codes that filed or cosponsored it
function sponsorsByBill(d) {
  return d.memo("sponsorsByBill", () => {
    const m = new Map();
    for (const r of d.all("select bill_id, sponsor_id from ma_politics.bill_sponsors where sponsor_id is not null")) {
      if (!m.has(r.bill_id)) m.set(r.bill_id, []);
      m.get(r.bill_id).push(r.sponsor_id);
    }
    return m;
  });
}

function memberBills(d) {
  return d.memo("memberBills", () => {
    const out = new Map();
    for (const r of d.all(`select sponsor_id id, sum(role = 'primary') filed, count(*) total from ma_politics.bill_sponsors group by sponsor_id`)) out.set(r.id, r);
    return out;
  });
}

// Money raised by each legislator's committee: receipts on its own OCPF
// reports, the same figure as the member page (raised.js). Every report on
// file, which is 2025 onward.
function moneyByMember(d) {
  return d.memo("moneyByMember", () => {
    const out = new Map();
    if (!d.has("ma_politics")) return out;
    let links, totals;
    try {
      links = d.all("select member_code, cpf_id from ma_politics.legislator_ocpf");
      totals = reportTotals(d.all(reportsSql("ma_politics.", { where: "r.cpf_id in (select cpf_id from ma_politics.legislator_ocpf)" })));
    } catch { return out; } // a database loaded without OCPF
    for (const l of links) { const t = totals.get(l.cpf_id); if (t) out.set(l.member_code, t); }
    return out;
  });
}

// Most recent general election year that covers nearly every district
function lastGeneral(d, chamber, n) {
  return d.memo("lastGeneral:" + chamber, () => {
    const rows = d.all(`select year, count(distinct district_key) n from ma_elections.elections
      where stage = 'General' and special = 0 and district_key like ? group by year order by year desc`, chamber + ":%");
    return (rows.find((r) => r.n >= n * 0.8) || rows[0] || {}).year || null;
  });
}

// Top two and margin for every district's latest general
function results(d, chamber, n) {
  return d.memo("results:" + chamber, () => {
    const out = new Map();
    if (!d.has("ma_elections")) return out;
    const year = lastGeneral(d, chamber, n);
    if (!year) return out;
    const rows = d.all(`select e.id, e.district_key k, e.total_votes, c.name, c.party, c.votes, c.pct
      from ma_elections.elections e join ma_elections.candidates c on c.election_id = e.id
      where e.year = ? and e.stage = 'General' and e.special = 0 and e.district_key like ?
        and c.name not in ('All Others', 'Blanks', 'Write-In', 'Write-in')
      order by e.district_key, c.votes desc`, year, chamber + ":%");
    for (const r of rows) {
      if (!out.has(r.k)) out.set(r.k, { year, electionId: r.id, totalVotes: r.total_votes, cands: [] });
      out.get(r.k).cands.push({ name: r.name, party: r.party, votes: r.votes, pct: r.pct });
    }
    for (const v of out.values()) {
      const [a, b] = v.cands;
      v.margin = a ? (b ? +(a.pct - b.pct).toFixed(1) : 100) : null;
      v.unopposed = !!a && !b;
    }
    return out;
  });
}

// Precincts in each district (from the latest general's precinct rows), matched
// to 2020 census precincts for population. Returns key -> { pop, towns, matched, precincts }
function geography(d, chamber, n) {
  return d.memo("geo:" + chamber, () => {
    const out = new Map();
    if (!d.has("ma_elections") || !d.has("ma_districts")) return out;
    const year = lastGeneral(d, chamber, n);
    if (!year) return out;
    const wkey = (t, w, p) => `${townKey(t)}|${String(w ?? "").replace(/^-$/, "").replace(/^0+(?=\d)/, "")}|${String(p ?? "").replace(/^0+(?=\d)/, "").toUpperCase()}`;
    const census = new Map(), townPrecincts = new Map();
    for (const p of d.all("select town, ward, precinct, pop_2020 from ma_districts.wards_precincts")) {
      census.set(wkey(p.town, p.ward, p.precinct), p.pop_2020 || 0);
      townPrecincts.set(townKey(p.town), (townPrecincts.get(townKey(p.town)) || 0) + 1);
    }
    const rows = d.all(`select e.district_key k, pr.city_town t, pr.ward w, pr.precinct p
      from ma_elections.elections e join ma_elections.precinct_results pr on pr.election_id = e.id
      where e.year = ? and e.stage = 'General' and e.special = 0 and e.district_key like ?
      group by 1, 2, 3, 4`, year, chamber + ":%");
    for (const r of rows) {
      if (!out.has(r.k)) out.set(r.k, { pop: 0, matched: 0, precincts: 0, towns: new Map() });
      const g = out.get(r.k);
      g.precincts++;
      const pop = census.get(wkey(r.t, r.w, r.p));
      if (pop != null) { g.pop += pop; g.matched++; }
      g.towns.set(r.t, (g.towns.get(r.t) || 0) + 1);
    }
    for (const g of out.values()) {
      g.towns = [...g.towns.entries()].map(([name, n]) => {
        const all = townPrecincts.get(townKey(name));
        return { name, precincts: n, whole: all ? n >= all : null };
      }).sort((a, b) => b.precincts - a.precincts);
    }
    return out;
  });
}

function photoUrl(d, code) {
  if (!code || !d.dir) return null;
  const f = path.join(d.dir, "photos", `${code}.jpg`);
  return fs.existsSync(f) ? "file:///" + f.replace(/\\/g, "/") : null;
}

function districtRows(d, chamber) {
  const C = CHAMBERS[chamber];
  return d.memo("rows:" + chamber, () => {
    const memberCol = C.member ? `, ${C.member} member_code` : ", null member_code";
    const list = d.all(`select district_key k, name, ${C.rep} rep, ${C.party} party, url, sq_miles${memberCol} from ma_districts.${C.table} order by k`);
    // MassGIS member codes sometimes carry spaces, differ in case or are stale,
    // so match on the code first, then on the seat name in the same chamber
    const legs = d.has("ma_politics") && C.branch
      ? (() => {
        // Sitting members only, so a seat never shows someone who left
        try { return d.all("select member_code, name, party, leadership_position, district, branch from ma_politics.legislators where current = 1"); }
        catch { return d.all("select member_code, name, party, leadership_position, district, branch from ma_politics.legislators"); }
      })() : [];
    const byCode = new Map(legs.map((l) => [l.member_code.trim().toLowerCase(), l]));
    const ORDS = { first: "1st", second: "2nd", third: "3rd", fourth: "4th", fifth: "5th", sixth: "6th", seventh: "7th", eighth: "8th", ninth: "9th", tenth: "10th" };
    const seat = (x) => String(x || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && w !== "and").map((w) => ORDS[w] || w).join(" ");
    const bySeat = new Map(legs.filter((l) => (l.branch || "").startsWith(C.branch || "-")).map((l) => [seat(l.district), l]));
    // Seat first: a stale code could belong to someone else
    const legFor = (r) => bySeat.get(seat(r.name)) || byCode.get(String(r.member_code || "").trim().toLowerCase()) || null;
    const res = results(d, chamber, list.length), geo = geography(d, chamber, list.length);
    const bills = C.branch && d.has("ma_politics") ? memberBills(d) : new Map();
    const money = C.branch ? moneyByMember(d) : new Map();
    return list.map((r) => {
      const l = legFor(r);
      if (l) r.member_code = l.member_code;
      else if (r.member_code) r.member_code = r.member_code.trim();
      if (/^open( open)?$/i.test(r.rep || "")) r.rep = null;
      const e = res.get(r.k), g = geo.get(r.k);
      const b = bills.get(r.member_code) || {};
      return {
        key: r.k, name: r.name, url: r.url,
        rep: l?.name || r.rep || null,
        party: partyCode(l?.party || ({ D: "Democrat", R: "Republican" }[r.party] || r.party)),
        partyName: l?.party || r.party || null,
        vacant: !r.rep && !l,
        member: r.member_code || null,
        leadership: l?.leadership_position || null,
        sqMiles: r.sq_miles,
        // Unmatched precincts are assumed to be the size of the matched ones
        pop: g && g.matched ? Math.round(g.pop * (g.precincts / g.matched)) : null,
        popEstimated: !!(g && g.matched && g.matched < g.precincts),
        density: g && g.matched && r.sq_miles ? (g.pop * (g.precincts / g.matched)) / r.sq_miles : null,
        towns: g ? g.towns.length : null,
        margin: e?.margin ?? null, unopposed: e?.unopposed || false, electionYear: e?.year || null,
        filed: b.filed ?? null, bills: b.total ?? null,
        raised: money.get(r.member_code)?.raised ?? null,
        photo: photoUrl(d, r.member_code),
      };
    });
  });
}

// ---------- k-means over policy profiles ----------
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const unit = (v) => { const n = Math.sqrt(dot(v, v)); return n ? v.map((x) => x / n) : v; };

// Spherical k-means with k-means++ starts; best of several seeds. Deterministic.
function kmeans(vecs, k, tries = 8) {
  const n = vecs.length;
  if (!n) return { assign: [], centers: [] };
  k = Math.max(1, Math.min(k, n));
  let best = null;
  for (let t = 0; t < tries; t++) {
    const rnd = seeded(17 + t * 101);
    const centers = [vecs[Math.floor(rnd() * n)]];
    while (centers.length < k) {
      const dist = vecs.map((v) => Math.max(0, 1 - Math.max(...centers.map((c) => dot(v, c)))) ** 2);
      const tot = dist.reduce((a, b) => a + b, 0);
      if (!tot) break;
      let r = rnd() * tot, i = 0;
      while (i < n - 1 && (r -= dist[i]) > 0) i++;
      centers.push(vecs[i]);
    }
    let assign = new Array(n).fill(0);
    for (let it = 0; it < 40; it++) {
      let moved = false;
      assign = assign.map((a, i) => {
        let bi = 0, bs = -Infinity;
        centers.forEach((c, j) => { const s = dot(vecs[i], c); if (s > bs) { bs = s; bi = j; } });
        if (bi !== a) moved = true;
        return bi;
      });
      for (let j = 0; j < centers.length; j++) {
        const mem = vecs.filter((_, i) => assign[i] === j);
        if (mem.length) centers[j] = unit(mem[0].map((_, x) => mem.reduce((s, v) => s + v[x], 0)));
      }
      if (!moved && it) break;
    }
    const score = vecs.reduce((s, v, i) => s + dot(v, centers[assign[i]]), 0);
    if (!best || score > best.score) best = { score, assign, centers };
  }
  return best;
}

// ---------- Election results on member pages ----------
// The most recent state election (the Tuesday after the first Monday in
// November of an even year) on or before now: { year, date: "2026-11-03" }
function lastStateElection(now) {
  const dayOf = (y) => { const first = new Date(Date.UTC(y, 10, 1)).getUTCDay(); return 1 + ((8 - first) % 7) + 1; };
  let y = now.getFullYear() - (now.getFullYear() % 2);
  const at = (yy) => new Date(Date.UTC(yy, 10, dayOf(yy)));
  if (at(y) > now) y -= 2;
  return { year: y, date: at(y).toISOString().slice(0, 10) };
}
// What a seat's winner means for the sitting member: winner is a candidates
// row ({ name, party, pct }) or nothing; name is the sitting member's name
function seatChange(winner, name, election) {
  if (!winner) return null;
  const { nameScore } = require("../../staff");
  const same = !!name && nameScore(name, winner.name) >= 2;
  return { year: election.year, date: election.date, winner: winner.name, party: winner.party || null, pct: winner.pct ?? null,
    changes: !same, takesOffice: `January ${election.year + 1}` };
}

// ---------- Focus score ----------
// A member's name on a bill counts by role: filing it 1, joint filing 0.75,
// cosponsoring 0.2 (weights.js, the same weights as the network map's
// cluster names). Raw counts reward signing everything: a heavy cosponsor
// tops every term. Focus asks how much of a member's own weighted
// bill load is on a term, compared with the whole chamber:
//
//   p     = chamber's weighted matches / chamber's weighted bills (the average share)
//   share = (matches + a * p) / (total + a)    empirical-Bayes shrinkage toward p
//   focus = share / p                          1.0x is the chamber average
//
// a is the chamber's median weighted bill total, so a member with a typical
// load counts half their own record and half the chamber average, and a member
// with a handful of bills can't spike to 10x on one match.
const { ROLE_WEIGHT, roleWeight: roleW } = require("../../weights");

// matches: Map(member -> [weighted matches per term]); totals: Map(member ->
// weighted bills). Returns { p: [chamber share per term], a, focus: Map(member -> [per term]) }
function focusScores(matches, totals, nTerms) {
  const ms = [...totals.keys()];
  const sumTot = ms.reduce((s, m) => s + (totals.get(m) || 0), 0);
  const p = Array.from({ length: nTerms }, (_, t) => (sumTot ? ms.reduce((s, m) => s + (matches.get(m)?.[t] || 0), 0) / sumTot : 0));
  const a = Math.max(1, median(ms.map((m) => totals.get(m) || 0).filter((v) => v > 0)) || 1);
  const focus = new Map(ms.map((m) => [m, p.map((pt, t) => (pt > 0 ? ((matches.get(m)?.[t] || 0) + a * pt) / ((totals.get(m) || 0) + a) / pt : null))]));
  return { p, a, focus };
}

// bill id -> [{ id: member code, w: role weight, role }]
function sponsorRoles(d) {
  return d.memo("sponsorRoles", () => {
    const m = new Map();
    for (const r of d.all("select bill_id, sponsor_id, lower(role) role from ma_politics.bill_sponsors where sponsor_id is not null")) {
      if (!m.has(r.bill_id)) m.set(r.bill_id, []);
      m.get(r.bill_id).push({ id: r.sponsor_id, w: roleW(r.role), role: r.role });
    }
    return m;
  });
}
// member code -> weighted bill total across every bill
function weightedTotals(d) {
  return d.memo("weightedTotals", () => {
    const out = new Map();
    for (const list of sponsorRoles(d).values()) for (const s of list) out.set(s.id, (out.get(s.id) || 0) + s.w);
    return out;
  });
}

// Per-member term scores for a chamber and term set, plus clusters
function explore(d, { chamber, terms, k }) {
  chamber = chamberOf(chamber);
  if (chamber === "congress") return { chamber, terms: [], members: [], clusters: [], note: "Policy terms cover the State House and Senate bills only." };
  const list = cleanTerms(terms);
  const rows = districtRows(d, chamber).filter((r) => r.member);
  const codes = new Set(rows.map((r) => r.member));
  const sp = sponsorRoles(d);
  const zero = () => new Array(list.length).fill(0);
  // raw: bills in any role; filedN: bills they filed (lead or joint); counts: weighted
  const raw = new Map(rows.map((r) => [r.member, zero()]));
  const filedN = new Map(rows.map((r) => [r.member, zero()]));
  const counts = new Map(rows.map((r) => [r.member, zero()]));
  const termBills = list.map((t, i) => {
    const ids = termBillIds(d, t.terms);
    let inChamber = 0;
    for (const id of ids) {
      let hit = false;
      for (const s of sp.get(id) || []) {
        if (!codes.has(s.id)) continue;
        raw.get(s.id)[i]++; counts.get(s.id)[i] += s.w; hit = true;
        if (s.role !== "cosponsor") filedN.get(s.id)[i]++;
      }
      if (hit) inChamber++;
    }
    return { label: t.label, terms: t.terms, bills: ids.size, chamberBills: inChamber };
  });
  const wt = weightedTotals(d);
  const totals = new Map(rows.map((r) => [r.member, wt.get(r.member) || 0]));
  const F = focusScores(counts, totals, list.length);

  // Weight each term by how rare it is so a few huge topics don't swamp the shape
  const weight = termBills.map((t) => 1 / Math.sqrt(Math.max(1, t.chamberBills)));
  const active = rows.filter((r) => counts.get(r.member).some((v) => v > 0));
  const vecs = active.map((r) => unit(counts.get(r.member).map((v, i) => Math.sqrt(v) * weight[i])));
  const kk = Math.max(2, Math.min(8, +k || 5));
  const { assign } = kmeans(vecs, kk);

  // Share of each member's matched bills that fall on each term
  const share = (c) => { const s = c.reduce((a, b) => a + b, 0); return s ? c.map((v) => v / s) : c.map(() => 0); };
  const overall = share(list.map((_, i) => active.reduce((s, r) => s + counts.get(r.member)[i], 0)));
  const groups = new Map();
  active.forEach((r, i) => { const g = assign[i]; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); });
  const ordered = [...groups.values()].sort((a, b) => b.length - a.length);
  const clusterOf = new Map();
  const clusters = ordered.map((mem, id) => {
    for (const r of mem) clusterOf.set(r.member, id);
    const meanShare = list.map((_, i) => mem.reduce((s, r) => s + share(counts.get(r.member))[i], 0) / mem.length);
    const lift = meanShare.map((v, i) => (overall[i] ? v / overall[i] : 0));
    const meanCount = list.map((_, i) => mem.reduce((s, r) => s + counts.get(r.member)[i], 0) / mem.length);
    // Name a cluster by the terms it leans into most, weighted by how many bills that is
    const top = lift.map((v, i) => [i, (v - 1) * Math.sqrt(meanCount[i])]).filter(([i, s]) => s > 0 && meanCount[i] >= 0.5)
      .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([i]) => list[i].label);
    const parties = { D: 0, R: 0, I: 0 };
    for (const r of mem) parties[r.party] = (parties[r.party] || 0) + 1;
    return {
      id, size: mem.length, label: top.slice(0, 2).join(" and ") || "Mixed", top,
      meanShare, lift, meanCount, parties,
      medianMargin: median(mem.map((r) => r.margin)),
      medianDensity: median(mem.map((r) => r.density)),
      members: mem.map((r) => r.member),
    };
  });

  return {
    chamber,
    terms: termBills,
    overall,
    // counts: weighted matches, raw: bills in any role, filed: bills they filed,
    // focus: share against the chamber average (1 = average), total: weighted bills
    members: rows.map((r) => ({
      key: r.key, member: r.member, counts: counts.get(r.member).map((v) => Math.round(v * 100) / 100), raw: raw.get(r.member), filed: filedN.get(r.member),
      focus: F.focus.get(r.member), total: Math.round((totals.get(r.member) || 0) * 10) / 10, cluster: clusterOf.has(r.member) ? clusterOf.get(r.member) : -1,
    })),
    clusters,
    focus: { chamberShare: F.p, prior: Math.round(F.a * 10) / 10, weights: ROLE_WEIGHT },
  };
}

module.exports = {
  id: "districts",
  label: "District map",
  order: 5,
  needs: ["ma_districts"],
  DEFAULT_TERMS, ftsQuery, cleanTerms, kmeans, focusScores, lastStateElection, seatChange,
  queries: {
    defaults() { return DEFAULT_TERMS; },

    // Shapes and per-district stats for one chamber
    map(d, { chamber } = {}) {
      chamber = chamberOf(chamber);
      const C = CHAMBERS[chamber];
      const shapes = d.memo("shapes:" + chamber, () => d.all(`select district_key name, geometry from ma_districts.${C.table}`));
      const rows = districtRows(d, chamber);
      return { chamber, label: C.label, features: shapes, districts: rows, electionYear: rows.find((r) => r.electionYear)?.electionYear || null, hasBills: !!C.branch && d.has("ma_politics"), raisedLabel: RAISED_LABEL };
    },

    explore(d, args = {}) { return explore(d, args); },

    // The districts holding a point (a geocoded address): House, Senate and
    // Congress, each with its member. near is set when the point fell just
    // outside every (simplified) shape and the closest one was taken.
    locate(d, { lon, lat } = {}) {
      const pt = [Number(lon), Number(lat)];
      if (!pt.every(Number.isFinite)) throw new Error("No location given");
      const out = {};
      for (const chamber of ["house", "senate", "congress"]) {
        const C = CHAMBERS[chamber];
        const shapes = d.memo("shapes:" + chamber, () => d.all(`select district_key name, geometry from ma_districts.${C.table}`));
        const hit = geo.locate(shapes, pt);
        if (!hit) { out[chamber] = null; continue; }
        const r = districtRows(d, chamber).find((x) => x.key === hit.row.name);
        out[chamber] = r ? { key: r.key, name: r.name, member: r.member, rep: r.rep, party: r.partyName, vacant: r.vacant, near: hit.km > 0 } : null;
      }
      return out;
    },

    // The latest state election for a member's seat (member pages): who won,
    // and whether that's someone else (they take office in January). Null
    // before ElectionStats has results for it.
    seatResult(d, { member, name, branch } = {}) {
      if (!member || !d.has("ma_elections")) return null;
      const chamber = /^sen/i.test(branch || "") ? "senate" : "house";
      const row = districtRows(d, chamber).find((x) => x.member === member);
      if (!row) return null;
      const year = lastStateElection(new Date());
      const rows = d.all(`select e.id, e.year, c.name, c.party, c.pct from ma_elections.elections e
        join ma_elections.candidates c on c.election_id = e.id
        where e.district_key = ? and e.stage = 'General' and e.special = 0 and e.year = ? and c.is_winner = 1`, row.key, year.year);
      return seatChange(rows[0], name, year);
    },

    // Your members' districts (My reps): for each of rep and senator, the seat
    // they hold and the towns in it, biggest share first
    mine(d, { rep, senator } = {}) {
      const find = (chamber, code) => {
        if (!code) return null;
        const rows = districtRows(d, chamber);
        const r = rows.find((x) => x.member === code) || rows.find((x) => String(x.member || "").toLowerCase() === String(code).toLowerCase());
        if (!r) return null;
        const g = geography(d, chamber, rows.length).get(r.key);
        return { chamber, key: r.key, name: r.name, member: r.member, rep: r.rep,
          towns: (g ? g.towns : []).map((t) => ({ name: t.name, key: townKey(t.name), whole: t.whole, precincts: t.precincts })) };
      };
      // A member set in the wrong slot still finds their seat
      const house = find("house", rep) || find("house", senator);
      const senate = find("senate", senator) || find("senate", rep);
      return { house, senate };
    },

    // Who represents a town: every House and Senate seat with precincts in a
    // town whose name starts with q (Beacon's search box uses this)
    townReps(d, { q } = {}) {
      const s = String(q || "").trim().toLowerCase();
      if (s.length < 3 || !d.has("ma_elections")) return [];
      const out = [];
      for (const chamber of ["house", "senate"]) {
        const rows = districtRows(d, chamber);
        const geo = geography(d, chamber, rows.length);
        for (const r of rows) {
          const towns = (geo.get(r.key)?.towns || []).filter((t) => String(t.name).toLowerCase().startsWith(s));
          for (const t of towns) out.push({ town: t.name, whole: t.whole, chamber, district: r.name, member: r.member || null, rep: r.rep || null, party: r.partyName || r.party || null, vacant: !!r.vacant });
        }
      }
      return out.sort((a, b) => a.town.localeCompare(b.town) || a.chamber.localeCompare(b.chamber)).slice(0, 12);
    },

    // One district in full
    district(d, { chamber, key, terms } = {}) {
      chamber = chamberOf(chamber);
      const all = districtRows(d, chamber);
      const row = all.find((r) => r.key === key);
      if (!row) return null;
      const out = { ...row };
      // Each number against the chamber: median and percentile (no peers;
      // the comparison is the other seats in the same chamber)
      out.context = describeAll(all, row, ["pop", "density", "sqMiles", "raised", "filed"]);
      const n = districtRows(d, chamber).length;
      const g = geography(d, chamber, n).get(key);
      out.townList = g ? g.towns : [];
      out.precincts = g ? g.precincts : null;
      // Election history for this seat
      if (d.has("ma_elections")) {
        const hist = d.all(`select e.id, e.year, e.special, e.total_votes, c.name, c.party, c.votes, c.pct
          from ma_elections.elections e join ma_elections.candidates c on c.election_id = e.id
          where e.district_key = ? and e.stage = 'General' and c.name not in ('All Others', 'Blanks')
          order by e.year desc, e.id, c.votes desc`, key);
        const by = new Map();
        for (const h of hist) {
          if (!by.has(h.id)) by.set(h.id, { year: h.year, special: !!h.special, totalVotes: h.total_votes, cands: [] });
          by.get(h.id).cands.push({ name: h.name, party: h.party, pct: h.pct, votes: h.votes });
        }
        out.history = [...by.values()].slice(0, 8).map((e) => ({ ...e, margin: e.cands[0] ? (e.cands[1] ? +(e.cands[0].pct - e.cands[1].pct).toFixed(1) : 100) : null, cands: e.cands.slice(0, 3) }));
      }
      if (row.member && d.has("ma_politics")) {
        const m = row.member;
        out.committees = d.all(`select c.code, coalesce(c.short_name, c.full_name) name,
            case when c.house_chair = ? or c.senate_chair = ? then 1 else 0 end chair
          from ma_politics.committee_members cm join ma_politics.committees c on c.code = cm.committee_code
          where cm.member_code = ? order by chair desc, name`, m, m, m);
        out.recentBills = d.all(`select b.id, b.bill_number, b.docket_number, b.title, b.url
          from ma_politics.bill_sponsors s join ma_politics.bills b on b.id = s.bill_id
          where s.sponsor_id = ? and s.role = 'primary' order by b.bill_number is null, cast(substr(b.bill_number, 2) as integer) desc limit 8`, m);
        out.donors = d.all(`select trim(coalesce(i.first_name || ' ', '') || coalesce(i.name, '')) donor, sum(i.amount) amount, count(*) gifts
          from ma_politics.legislator_ocpf lo join ma_politics.ocpf_reports r on r.cpf_id = lo.cpf_id
          join ma_politics.ocpf_report_items i on i.report_id = r.report_id
          where lo.member_code = ? and i.record_type_id in (${DONOR_TYPES.join(",")}) and coalesce(r.report_type_description, '') <> 'Bank Report'
            and r.report_id not in (select amendment_to_report_id from ma_politics.ocpf_reports where amendment_to_report_id is not null)
          group by lower(donor) order by amount desc limit 8`, m);
        if (chamber === "senate" || chamber === "house") {
          const v = d.get(`select count(*) n, sum(vote = 'Yeas') yeas, sum(vote = 'Nays') nays, sum(vote not in ('Yeas', 'Nays')) other
            from ma_politics.roll_call_votes where member_code = ?`, m);
          out.votes = v && v.n ? v : null;
        }
        // Where this member ranks on each term
        const ex = explore(d, { chamber, terms, k: 5 });
        const me = ex.members.find((x) => x.member === m);
        if (me) {
          // Ranked by Focus (their share of their own bills against the chamber's),
          // with the bill counts behind it
          out.terms = ex.terms.map((t, i) => {
            const all = ex.members.map((x) => x.focus?.[i] ?? 0).sort((a, b) => b - a);
            const f = me.focus?.[i] ?? null;
            return { label: t.label, focus: f, count: me.raw[i], filed: me.filed[i], weighted: me.counts[i],
              rank: me.raw[i] && f != null ? all.indexOf(f) + 1 : null, of: all.length };
          }).sort((a, b) => (b.count ? 1 : 0) - (a.count ? 1 : 0) || (b.focus ?? 0) - (a.focus ?? 0));
          out.cluster = me.cluster >= 0 ? { id: me.cluster, label: ex.clusters[me.cluster].label } : null;
        }
      }
      return out;
    },

    // Bills behind one term, optionally for one member. For a member, the
    // bills behind their Focus score: the ones they filed first (role says how
    // they're on it), then joint, then cosponsored.
    termBills(d, { terms, member } = {}) {
      const ids = termBillIds(d, (Array.isArray(terms) ? terms : [terms]).map(String).filter(Boolean).slice(0, 12));
      if (!ids.size) return [];
      const sp = sponsorRoles(d);
      const roleOf = (id) => (sp.get(id) || []).find((s) => s.id === member)?.role || null;
      const pick = [...ids].filter((id) => !member || roleOf(id));
      if (!pick.length) return [];
      const rows = [];
      for (let i = 0; i < pick.length; i += 400) {
        const part = pick.slice(i, i + 400);
        rows.push(...d.all(`select id, bill_number, docket_number, title, primary_sponsor_name sponsor, url from ma_politics.bills where id in (${part.map(() => "?").join(",")})`, ...part));
      }
      const order = { primary: 0, joint: 1, cosponsor: 2 };
      return rows.map((b) => ({ ...b, cosponsors: (sp.get(b.id) || []).length, role: member ? roleOf(b.id) : null }))
        .sort((a, b) => (member ? (order[a.role] ?? 3) - (order[b.role] ?? 3) : 0) || b.cosponsors - a.cosponsors).slice(0, 200);
    },
  },
};
