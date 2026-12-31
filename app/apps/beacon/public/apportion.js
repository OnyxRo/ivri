// Splitting money between places that don't nest: ZIP codes into towns, and
// towns into House, Senate and Congressional districts. Used by the federal
// aid by district view (tabs/fedspend.queries.js).
//
// A weight table maps each source key to [{ to, share }], shares adding up to
// 1 per source. Money in a source with no weights is counted as unplaced.
const { townKey } = require("./lib");

// amounts: Map or object of key -> number. Returns { out: Map(to -> amount), unplaced }.
// Shares that add up to less than 1 (see compose) leave the rest unplaced.
function spread(amounts, weights) {
  const out = new Map();
  let unplaced = 0;
  const entries = amounts instanceof Map ? amounts.entries() : Object.entries(amounts);
  for (const [key, amount] of entries) {
    const w = weights.get(key);
    if (!w || !w.length) { unplaced += amount; continue; }
    let placed = 0;
    for (const { to, share } of w) { out.set(to, (out.get(to) || 0) + amount * share); placed += share; }
    if (placed < 1 - 1e-9) unplaced += amount * (1 - placed);
  }
  return { out, unplaced };
}

// Chain two weight tables: ZIP -> town and town -> district give ZIP ->
// district. A middle key the second table doesn't know drops out, so its
// share stays unplaced rather than being spread over the others.
function compose(first, second) {
  const table = new Map();
  for (const [from, ws] of first) {
    const acc = new Map();
    for (const { to: mid, share } of ws) {
      for (const { to, share: s2 } of second.get(mid) || []) acc.set(to, (acc.get(to) || 0) + share * s2);
    }
    if (acc.size) table.set(from, [...acc].map(([to, share]) => ({ to, share })));
  }
  return table;
}

// Turn [{ from, to, weight }] into a weight table. A source whose weights are
// all zero (no population matched) is split evenly by row count instead.
function weightTable(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.from)) by.set(r.from, new Map());
    const m = by.get(r.from);
    const cur = m.get(r.to) || { weight: 0, n: 0 };
    cur.weight += Math.max(0, +r.weight || 0); cur.n++;
    m.set(r.to, cur);
  }
  const table = new Map();
  for (const [from, m] of by) {
    const total = [...m.values()].reduce((a, v) => a + v.weight, 0);
    const count = [...m.values()].reduce((a, v) => a + v.n, 0);
    table.set(from, [...m].map(([to, v]) => ({ to, share: total > 0 ? v.weight / total : v.n / count, basis: total > 0 ? "population" : "precincts" })));
  }
  return table;
}

// One spelling for a precinct across ElectionStats and the census precincts
function precinctKey(town, ward, precinct) {
  return `${townKey(town)}|${String(ward ?? "").replace(/^-$/, "").replace(/^0+(?=\d)/, "")}|${String(precinct ?? "").replace(/^0+(?=\d)/, "").toUpperCase()}`;
}

// Town -> district weights from election precincts. precincts: [{ district,
// town, ward, precinct }] from one general election; census: Map(precinctKey ->
// 2020 population). Each town's share in a district is the population of its
// precincts there. A precinct that doesn't match the census counts as the
// town's average matched precinct; a town with none matched splits by count.
function townDistricts(precincts, census) {
  const rows = precincts.map((p) => ({ from: townKey(p.town), to: p.district, pop: census.get(precinctKey(p.town, p.ward, p.precinct)) }));
  const avg = new Map();
  for (const r of rows) {
    if (r.pop == null) continue;
    const a = avg.get(r.from) || { sum: 0, n: 0 };
    a.sum += r.pop; a.n++; avg.set(r.from, a);
  }
  return weightTable(rows.map((r) => {
    const a = avg.get(r.from);
    return { from: r.from, to: r.to, weight: r.pop != null ? r.pop : a && a.n ? a.sum / a.n : 0 };
  }));
}

module.exports = { spread, weightTable, compose, precinctKey, townDistricts };
