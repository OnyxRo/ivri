// Statewide OCPF money stats. Every itemized contribution (about 850k rows)
// is packed once into typed columns, cached next to the database, and then
// every filter change is one pass over the columns (tens of milliseconds).
// Runs inside the Beacon query worker.
const fs = require("fs");
const path = require("path");
const v8 = require("v8");

const VERSION = 2;
const EPOCH = Date.UTC(2020, 0, 1);
const DAY = 864e5;
const TYPES = [201, 202, 203, 211]; // individual, committee, union or association, business
const TYPE_LABEL = ["Individuals", "PACs and committees", "Unions and associations", "Businesses"];
const BANDS = ["Up to $50", "$51 to $100", "$101 to $200", "$201 to $500", "$501 to $999", "Exactly $1,000", "Over $1,000"];
const PARTY_LABEL = { D: "Democratic", R: "Republican", O: "Other party", N: "No party listed" };
const PARTIES = ["D", "R", "O", "N"];
const PLACES = ["Massachusetts", "Out of state", "No address"];

const NOT_EMPLOYER = new Set(["retired", "not employed", "none", "n/a", "na", "self", "self employed", "selfemployed", "unemployed",
  "homemaker", "student", "information requested", "requested", "null", "", "disabled", "not applicable", "no employer", "not working",
  "information requested per best efforts", "best efforts", "unknown", "x"]);
const EMPLOYER_ALIAS = new Map([
  ["state of massachusetts", "commonwealth of massachusetts"], ["commonwealth of ma", "commonwealth of massachusetts"],
  ["state of ma", "commonwealth of massachusetts"], ["commonwealth of mass", "commonwealth of massachusetts"], ["state of mass", "commonwealth of massachusetts"], ["massachusetts", "commonwealth of massachusetts"],
  ["commonwealth", "commonwealth of massachusetts"], ["boston city", "city of boston"], ["boston", "city of boston"],
]);

const squash = (s) => String(s || "").toLowerCase().replace(/[.,'"()]/g, "").replace(/[-/&]+/g, " ").replace(/\s+/g, " ").trim();
const orgKey = (s) => squash(s).replace(/\s(inc|llc|corp|corporation|co|company|llp|ltd|pc|lp)$/, "").trim();
// Shouting names read as names
const tidy = (s) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t && t === t.toUpperCase() && /[A-Z]{3}/.test(t) ? t.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : t;
};

function officeOf(f) {
  const held = f.office_type_held && f.office_type_held !== "N/A" ? f.office_type_held : null;
  const o = held || (f.office_type_sought && f.office_type_sought !== "N/A" ? f.office_type_sought : null);
  if (o) {
    if (o === "House") return "State House";
    if (o === "Senate") return "State Senate";
    if (o === "Statewide") return "Statewide office";
    if (o === "Governor's Council") return "Governor's Council";
    if (o === "Mayoral") return "Mayor";
    if (o === "City Councilor") return "City council";
    if (/County|Sheriff|Register|District Attorney|Clerk|Assembly|Treasurer/i.test(o)) return "County, sheriff, DA";
    return "Other local office";
  }
  return { P: "PACs", I: "Super PACs (IE PACs)", L: "Party committees", E: "Party committees", X: "Ballot questions", V: "Segregated accounts" }[f.account_type_code] || "Other committees";
}
const OFFICES = ["State House", "State Senate", "Statewide office", "Governor's Council", "Mayor", "City council", "County, sheriff, DA", "Other local office",
  "PACs", "Super PACs (IE PACs)", "Party committees", "Ballot questions", "Segregated accounts", "Other committees"];
const partyOf = (p) => (/^Democrat/i.test(p || "") ? "D" : /^Republican/i.test(p || "") ? "R" : !p || /^none$/i.test(p) ? "N" : "O");

// ---------------- Build ----------------
// Row by row where node:sqlite can (Electron); Node 22's iterate() is broken, so fall back to all()
function* scan(stmt) {
  let n = 0;
  try { for (const r of stmt.iterate()) { n++; yield r; } } catch (err) { if (n) throw err; yield* stmt.all(); }
}
function dict() {
  const map = new Map(), names = [""];
  return { names, id(key, label) { let i = map.get(key); if (i === undefined) { i = names.length; map.set(key, i); names.push(label); } return i; } };
}

function build(db) {
  const t0 = Date.now();
  const all = (sql) => db.prepare(sql).all();
  const replaced = new Set(all("select amendment_to_report_id a from ocpf_reports where amendment_to_report_id is not null").map((r) => r.a));
  const legis = new Set();
  try { for (const r of all("select cpf_id from legislator_ocpf")) legis.add(r.cpf_id); } catch {}
  const filers = new Map(all(`select cpf_id, comm_name, candidate_first_name, candidate_last_name, office_type_held, office_type_sought,
    district_name_held, district_name_sought, party_affiliation, account_type_code from ocpf_filers`).map((f) => [f.cpf_id, f]));
  // Recipients: one entry per committee that has a report
  const recip = { cpf: [], name: [], cand: [], office: [], party: [], legis: [] };
  const recipIdx = new Map();
  const reportRecip = new Map();
  for (const r of all("select report_id, cpf_id from ocpf_reports")) {
    if (replaced.has(r.report_id)) continue;
    let i = recipIdx.get(r.cpf_id);
    if (i === undefined) {
      const f = filers.get(r.cpf_id) || {};
      i = recip.cpf.length;
      recipIdx.set(r.cpf_id, i);
      recip.cpf.push(r.cpf_id);
      recip.name.push(f.comm_name || `Committee ${r.cpf_id}`);
      recip.cand.push([f.candidate_first_name, f.candidate_last_name].filter(Boolean).join(" "));
      recip.office.push(OFFICES.indexOf(officeOf(f)));
      recip.party.push(PARTIES.indexOf(partyOf(f.party_affiliation)));
      recip.legis.push(legis.has(r.cpf_id) ? 1 : 0);
    }
    reportRecip.set(r.report_id, i);
  }

  let cap = 1 << 20, n = 0;
  let c = alloc(cap);
  function alloc(size) {
    return { day: new Uint16Array(size), amount: new Float64Array(size), type: new Uint8Array(size), band: new Uint8Array(size), place: new Uint8Array(size),
      recip: new Uint16Array(size), donor: new Uint32Array(size), employer: new Uint32Array(size), city: new Uint32Array(size), occ: new Uint32Array(size) };
  }
  function grow() {
    const next = alloc(cap * 2);
    for (const k of Object.keys(c)) next[k].set(c[k]);
    c = next; cap *= 2;
  }
  const donors = dict(), employers = dict(), cities = dict(), occs = dict();
  const donorKind = [0], donorCity = [0], donorEmp = [0];
  const stmt = db.prepare(`select report_id, record_type_id, date, amount, name, first_name, city, state, employer, occupation
    from ocpf_report_items not indexed where record_type_id in (201,202,203,211)`);
  for (const r of scan(stmt)) {
    const ri = reportRecip.get(r.report_id);
    if (ri === undefined) continue; // an amended original
    if (n === cap) grow();
    const type = TYPES.indexOf(r.record_type_id);
    const amt = +r.amount || 0;
    const ms = Date.parse(String(r.date || "").slice(0, 10));
    const day = Number.isFinite(ms) ? Math.max(0, Math.min(65535, Math.round((ms - EPOCH) / DAY))) : 0;
    const st = String(r.state || "").trim().toUpperCase();
    const cityName = tidy(r.city);
    const city = cityName ? cities.id(`${cityName.toLowerCase()}|${st}`, st ? `${cityName}, ${st}` : cityName) : 0;
    let donor;
    if (type === 0) {
      const full = tidy(`${r.first_name || ""} ${r.name || ""}`);
      const key = squash(full).split(" ").filter((w) => w.length > 1).join(" ");
      donor = key ? donors.id(`p|${key}|${cityName.toLowerCase()}`, full) : 0;
    } else {
      const full = tidy(r.name || r.first_name);
      const key = orgKey(full);
      donor = key ? donors.id(`o|${key}`, full) : 0;
    }
    if (donor && donor === donorKind.length) { donorKind.push(type === 0 ? 0 : 1); donorCity.push(city); donorEmp.push(0); }
    let emp = 0;
    // Candidates funding their own campaigns list the state as employer; that is not company money
    if (type === 0 && r.employer && !/candidate/i.test(`${r.employer} ${r.occupation || ""}`)) {
      let key = orgKey(r.employer);
      key = EMPLOYER_ALIAS.get(key) || key;
      if (!NOT_EMPLOYER.has(key) && !NOT_EMPLOYER.has(key.replace(/\s/g, ""))) emp = employers.id(key, key === "commonwealth of massachusetts" ? "Commonwealth of Massachusetts" : tidy(r.employer));
    }
    if (donor && emp) donorEmp[donor] = emp;
    const occKey = squash(r.occupation);
    c.day[n] = day;
    c.amount[n] = amt;
    c.type[n] = type;
    c.band[n] = amt <= 50 ? 0 : amt <= 100 ? 1 : amt <= 200 ? 2 : amt <= 500 ? 3 : amt < 999.995 ? 4 : amt <= 1000.005 ? 5 : 6;
    c.place[n] = !st ? 2 : st === "MA" ? 0 : 1;
    c.recip[n] = ri;
    c.donor[n] = donor;
    c.employer[n] = emp;
    c.city[n] = city;
    c.occ[n] = occKey && !NOT_EMPLOYER.has(occKey) ? occs.id(occKey, tidy(r.occupation)) : 0;
    n++;
  }
  const cols = {};
  for (const k of Object.keys(c)) cols[k] = c[k].slice(0, n);
  return {
    version: VERSION, n, cols, recip,
    donors: { names: donors.names, kind: Uint8Array.from(donorKind), city: Uint32Array.from(donorCity), emp: Uint32Array.from(donorEmp) },
    employers: employers.names, cities: cities.names, occs: occs.names,
    builtIn: Date.now() - t0,
  };
}

// ---------------- Cache ----------------
function loadIndex(db, file) {
  let stat = null;
  try { stat = fs.statSync(file); } catch {}
  const key = stat ? `${VERSION}:${stat.size}:${Math.round(stat.mtimeMs)}` : null;
  const cacheFile = file ? path.join(path.dirname(file), ".cache", "ocpf-stats.bin") : null;
  if (key && cacheFile) {
    try {
      const got = v8.deserialize(fs.readFileSync(cacheFile));
      if (got.key === key) return got.index;
    } catch {}
  }
  const index = build(db);
  if (key && cacheFile) {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile + ".part", v8.serialize({ key, index }));
      fs.renameSync(cacheFile + ".part", cacheFile);
    } catch {}
  }
  return index;
}

// ---------------- Queries ----------------
const monthOfDay = (d) => { const t = new Date(EPOCH + d * DAY); return (t.getUTCFullYear() - 2020) * 12 + t.getUTCMonth(); };
const monthKey = (m) => `${2020 + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}`;
const monthIdx = (ym) => { const [y, m] = String(ym || "").split("-").map(Number); return y && m ? (y - 2020) * 12 + m - 1 : null; };
const dayOfMonthStart = (m) => Math.round((Date.UTC(2020 + Math.floor(m / 12), m % 12, 1) - EPOCH) / DAY);
const listOf = (v) => (Array.isArray(v) ? v : v != null && v !== "" ? [v] : []);

function create(db, file) {
  let X = null;
  let dayMonth = null;
  let scratch = null;
  const index = () => {
    if (X) return X;
    X = loadIndex(db, file);
    // Month of every day, for the monthly series
    dayMonth = new Uint16Array(65536);
    for (let d = 0, m = 0, next = dayOfMonthStart(1); d < 65536; d++) { if (d >= next) { m++; next = dayOfMonthStart(m + 1); } dayMonth[d] = m; }
    const nd = X.donors.names.length, ne = X.employers.length, nc = X.cities.length, no = X.occs.length, nr = X.recip.cpf.length;
    scratch = {
      dSum: new Float64Array(nd), dN: new Uint32Array(nd), dStamp: new Uint32Array(nd),
      eSum: new Float64Array(ne), eN: new Uint32Array(ne), eDonors: new Uint32Array(ne),
      cSum: new Float64Array(nc), cN: new Uint32Array(nc),
      oSum: new Float64Array(no), oN: new Uint32Array(no),
      rSum: new Float64Array(nr), rN: new Uint32Array(nr),
      hist: new Uint32Array(1002), epoch: 0,
    };
    return X;
  };

  // Turn filter args into fast checks
  function compile(a) {
    const x = index();
    const textMatch = (names, q) => {
      const s = String(q || "").trim().toLowerCase();
      if (!s) return null;
      const set = new Uint8Array(names.length);
      for (let i = 1; i < names.length; i++) if (names[i].toLowerCase().includes(s)) set[i] = 1;
      return set;
    };
    const fromM = monthIdx(a.from), toM = monthIdx(a.to);
    const recipOk = new Uint8Array(x.recip.cpf.length).fill(1);
    const offices = listOf(a.offices).map((o) => OFFICES.indexOf(o)).filter((i) => i >= 0);
    const parties = listOf(a.parties).map((p) => PARTIES.indexOf(p)).filter((i) => i >= 0);
    const rq = String(a.recipient || "").trim().toLowerCase();
    for (let i = 0; i < recipOk.length; i++) {
      if (offices.length && !offices.includes(x.recip.office[i])) recipOk[i] = 0;
      else if (parties.length && !parties.includes(x.recip.party[i])) recipOk[i] = 0;
      else if (a.legislators && !x.recip.legis[i]) recipOk[i] = 0;
      else if (rq && !`${x.recip.name[i]} ${x.recip.cand[i]}`.toLowerCase().includes(rq)) recipOk[i] = 0;
    }
    if (a.recipientId != null) { recipOk.fill(0); recipOk[+a.recipientId] = 1; }
    const types = listOf(a.types).map(Number);
    const bands = listOf(a.bands).map(Number);
    const places = listOf(a.places).map(Number);
    const cities = listOf(a.cities).map(Number);
    return {
      dayFrom: fromM != null ? dayOfMonthStart(fromM) : 0,
      dayTo: toM != null ? dayOfMonthStart(toM + 1) - 1 : 65535,
      recipOk,
      typeOk: types.length ? (t) => types.includes(t) : null,
      bandOk: bands.length ? new Uint8Array(BANDS.length).map((_, i) => (bands.includes(i) ? 1 : 0)) : null,
      placeOk: places.length ? new Uint8Array(3).map((_, i) => (places.includes(i) ? 1 : 0)) : null,
      cityOk: cities.length ? new Set(cities) : null,
      empSet: textMatch(x.employers, a.employer),
      donorSet: textMatch(x.donors.names, a.donor),
      occSet: textMatch(x.occs, a.occupation),
      employerId: a.employerId != null ? +a.employerId : null,
      donorId: a.donorId != null ? +a.donorId : null,
      cityId: a.cityId != null ? +a.cityId : null,
      minAmt: Number.isFinite(+a.min) && a.min !== "" && a.min != null ? +a.min : null,
      maxAmt: Number.isFinite(+a.max) && a.max !== "" && a.max != null ? +a.max : null,
    };
  }

  function topOf(touched, sum, cnt, limit, label, extra) {
    touched.sort((p, q) => sum[q] - sum[p]);
    return touched.slice(0, limit).map((i) => ({ id: i, name: label(i), total: sum[i], gifts: cnt[i], ...(extra ? extra(i) : {}) }));
  }

  return {
    // Everything the dashboard draws, for one set of filters
    stats(a = {}) {
      const x = index();
      const t0 = Date.now();
      const f = compile(a);
      const s = scratch;
      const epoch = ++s.epoch;
      const limit = Math.max(5, Math.min(200, +a.limit || 25));
      const { day, amount, type, band, place, recip, donor, employer, city, occ } = x.cols;
      const nowM = monthOfDay(Math.round((Date.now() - EPOCH) / DAY));
      const axisFrom = f.dayFrom ? dayMonth[f.dayFrom] : monthIdx("2025-01");
      const axisTo = Math.min(f.dayTo < 65535 ? dayMonth[f.dayTo] : nowM, nowM);
      const months = Math.max(1, axisTo - axisFrom + 1);
      const mSum = new Float64Array(months * 4), mN = new Uint32Array(months * 4);
      const bSum = new Float64Array(BANDS.length), bN = new Uint32Array(BANDS.length);
      const tSum = new Float64Array(4), tN = new Uint32Array(4);
      const pSum = new Float64Array(3), pN = new Uint32Array(3);
      const offSum = new Float64Array(OFFICES.length), offN = new Uint32Array(OFFICES.length);
      const partySum = new Float64Array(4), partyN = new Uint32Array(4);
      s.hist.fill(0);
      const dT = [], eT = [], cT = [], oT = [], rT = [];
      let total = 0, count = 0, donorsN = 0, outside = 0, outsideAmt = 0;
      for (let i = 0; i < x.n; i++) {
        const d = day[i];
        if (d < f.dayFrom || d > f.dayTo) continue;
        const r = recip[i];
        if (!f.recipOk[r]) continue;
        const t = type[i];
        if (f.typeOk && !f.typeOk(t)) continue;
        if (f.bandOk && !f.bandOk[band[i]]) continue;
        if (f.placeOk && !f.placeOk[place[i]]) continue;
        const ci = city[i];
        if (f.cityOk && !f.cityOk.has(ci)) continue;
        if (f.cityId != null && ci !== f.cityId) continue;
        const e = employer[i];
        if (f.employerId != null && e !== f.employerId) continue;
        if (f.empSet && !f.empSet[e]) continue;
        const dn = donor[i];
        if (f.donorId != null && dn !== f.donorId) continue;
        if (f.donorSet && !f.donorSet[dn]) continue;
        const o = occ[i];
        if (f.occSet && !f.occSet[o]) continue;
        const amt = amount[i];
        if (f.minAmt != null && amt < f.minAmt) continue;
        if (f.maxAmt != null && amt > f.maxAmt) continue;

        total += amt; count++;
        const m = dayMonth[d] - axisFrom;
        if (m >= 0 && m < months) { mSum[m * 4 + t] += amt; mN[m * 4 + t]++; } else { outside++; outsideAmt += amt; }
        bSum[band[i]] += amt; bN[band[i]]++;
        tSum[t] += amt; tN[t]++;
        pSum[place[i]] += amt; pN[place[i]]++;
        const off = x.recip.office[r]; offSum[off] += amt; offN[off]++;
        const pa = x.recip.party[r]; partySum[pa] += amt; partyN[pa]++;
        s.hist[amt <= 0 ? 0 : amt >= 1000 ? (amt > 1000.005 ? 1001 : 1000) : Math.ceil(amt)]++;
        if (dn) {
          if (s.dStamp[dn] !== epoch) {
            s.dStamp[dn] = epoch; s.dSum[dn] = 0; s.dN[dn] = 0; dT.push(dn); donorsN++;
          }
          s.dSum[dn] += amt; s.dN[dn]++;
        }
        if (e) {
          if (!s.eN[e]) { eT.push(e); s.eSum[e] = 0; s.eDonors[e] = 0; }
          s.eSum[e] += amt; s.eN[e]++;
        }
        if (ci) { if (!s.cN[ci]) { cT.push(ci); s.cSum[ci] = 0; } s.cSum[ci] += amt; s.cN[ci]++; }
        if (o) { if (!s.oN[o]) { oT.push(o); s.oSum[o] = 0; } s.oSum[o] += amt; s.oN[o]++; }
        if (!s.rN[r]) { rT.push(r); s.rSum[r] = 0; } s.rSum[r] += amt; s.rN[r]++;
      }
      // Distinct donors per employer, from each donor's own employer
      for (const dn of dT) { const e = x.donors.emp[dn]; if (e && s.eN[e]) s.eDonors[e]++; }
      // Median gift from the dollar histogram
      let median = null;
      if (count) {
        let acc = 0; const half = count / 2;
        for (let k = 0; k < s.hist.length; k++) { acc += s.hist[k]; if (acc >= half) { median = k <= 1000 ? k : 1001; break; } }
      }
      const indiv = dT.filter((d) => x.donors.kind[d] === 0);
      const orgs = dT.filter((d) => x.donors.kind[d] === 1);
      // Share of individual money from the biggest 1% of individual donors
      let top1 = null;
      if (indiv.length >= 100) {
        const sums = indiv.map((d) => s.dSum[d]).sort((p, q) => q - p);
        const k = Math.ceil(sums.length / 100);
        const indivTotal = sums.reduce((p, q) => p + q, 0);
        top1 = indivTotal ? sums.slice(0, k).reduce((p, q) => p + q, 0) / indivTotal : null;
      }
      const out = {
        total, count, donors: donorsN, individuals: indiv.length, recipients: rT.length, median, top1,
        outside: { count: outside, total: outsideAmt },
        months: Array.from({ length: months }, (_, m) => ({ month: monthKey(axisFrom + m), byType: [0, 1, 2, 3].map((t) => mSum[m * 4 + t]), counts: [0, 1, 2, 3].map((t) => mN[m * 4 + t]) })),
        bands: BANDS.map((label, i) => ({ id: i, label, total: bSum[i], count: bN[i] })),
        types: TYPE_LABEL.map((label, i) => ({ id: i, label, total: tSum[i], count: tN[i] })),
        places: PLACES.map((label, i) => ({ id: i, label, total: pSum[i], count: pN[i] })),
        offices: OFFICES.map((label, i) => ({ id: label, label, total: offSum[i], count: offN[i] })).filter((o) => o.count),
        parties: PARTIES.map((p, i) => ({ id: p, label: PARTY_LABEL[p], total: partySum[i], count: partyN[i] })),
        topDonors: topOf(indiv, s.dSum, s.dN, limit, (d) => x.donors.names[d], (d) => ({ city: x.cities[x.donors.city[d]] || "", employer: x.employers[x.donors.emp[d]] || "" })),
        topOrgs: topOf(orgs, s.dSum, s.dN, limit, (d) => x.donors.names[d]),
        topEmployers: topOf(eT, s.eSum, s.eN, limit, (e) => x.employers[e], (e) => ({ donors: s.eDonors[e] })),
        topCities: topOf(cT, s.cSum, s.cN, limit, (c) => x.cities[c]),
        topOccupations: topOf(oT, s.oSum, s.oN, limit, (o) => x.occs[o]),
        topRecipients: topOf(rT, s.rSum, s.rN, limit, (r) => x.recip.name[r], (r) => ({ cpfId: x.recip.cpf[r], candidate: x.recip.cand[r], office: OFFICES[x.recip.office[r]], party: PARTIES[x.recip.party[r]], legislator: !!x.recip.legis[r] })),
        totals: { employers: eT.length, cities: cT.length, occupations: oT.length, orgs: orgs.length },
        tookMs: Date.now() - t0,
      };
      // Reset the touched counters for the next pass
      for (const e of eT) s.eN[e] = 0;
      for (const ci of cT) s.cN[ci] = 0;
      for (const o of oT) s.oN[o] = 0;
      for (const r of rT) s.rN[r] = 0;
      return out;
    },

    // Filter choices: offices, parties and the cities with the most money
    statsMeta() {
      const x = index();
      const cSum = new Float64Array(x.cities.length);
      const { amount, city } = x.cols;
      for (let i = 0; i < x.n; i++) cSum[city[i]] += amount[i];
      const top = [];
      for (let i = 1; i < cSum.length; i++) if (cSum[i] > 0) top.push(i);
      top.sort((p, q) => cSum[q] - cSum[p]);
      let lo = 65535, hi = 0;
      for (let i = 0; i < x.n; i++) { const d = x.cols.day[i]; if (d > 0) { if (d < lo) lo = d; if (d > hi) hi = d; } }
      const nowM = monthOfDay(Math.round((Date.now() - EPOCH) / DAY));
      return {
        gifts: x.n, builtIn: x.builtIn,
        offices: OFFICES, types: TYPE_LABEL, bands: BANDS, places: PLACES, parties: PARTIES.map((p) => [p, PARTY_LABEL[p]]),
        cities: top.slice(0, 600).map((i) => [i, x.cities[i], cSum[i]]),
        firstMonth: monthKey(Math.max(monthIdx("2025-01"), dayMonth[lo])), lastMonth: monthKey(Math.min(nowM, dayMonth[hi])),
      };
    },

    // One donor: every gift, newest first
    statsDonor({ id }) {
      const x = index();
      const dn = +id;
      if (!x.donors.names[dn]) throw new Error("Donor not found");
      const { day, amount, type, recip, donor, employer, occ } = x.cols;
      const gifts = [];
      const emps = new Map(), occsSeen = new Map();
      for (let i = 0; i < x.n; i++) {
        if (donor[i] !== dn) continue;
        const r = recip[i];
        gifts.push({ date: new Date(EPOCH + day[i] * DAY).toISOString().slice(0, 10), amount: amount[i], type: type[i], cpfId: x.recip.cpf[r], recipient: x.recip.name[r],
          office: OFFICES[x.recip.office[r]], party: PARTIES[x.recip.party[r]] });
        if (employer[i]) emps.set(employer[i], (emps.get(employer[i]) || 0) + 1);
        if (occ[i]) occsSeen.set(occ[i], (occsSeen.get(occ[i]) || 0) + 1);
      }
      gifts.sort((p, q) => q.date.localeCompare(p.date));
      const byRecip = new Map();
      for (const g of gifts) { const k = g.cpfId; const v = byRecip.get(k) || { cpfId: k, name: g.recipient, office: g.office, party: g.party, total: 0, gifts: 0 }; v.total += g.amount; v.gifts++; byRecip.set(k, v); }
      return {
        id: dn, name: x.donors.names[dn], kind: x.donors.kind[dn] ? "org" : "person", city: x.cities[x.donors.city[dn]] || "",
        employers: [...emps].sort((p, q) => q[1] - p[1]).map(([e]) => ({ id: e, name: x.employers[e] })),
        occupations: [...occsSeen].sort((p, q) => q[1] - p[1]).map(([o]) => x.occs[o]),
        total: gifts.reduce((p, g) => p + g.amount, 0), gifts: gifts.slice(0, 500), giftCount: gifts.length,
        recipients: [...byRecip.values()].sort((p, q) => q.total - p.total),
      };
    },

    statsName({ kind, id }) {
      const x = index();
      const names = { employer: x.employers, city: x.cities, occupation: x.occs, recipient: x.recip.name }[kind];
      return names ? names[+id] || "" : "";
    },

    _statsIndex: () => index(),
  };
}

module.exports = { create, OFFICES, TYPE_LABEL, BANDS };
