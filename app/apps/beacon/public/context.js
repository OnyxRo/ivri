// Context for a town or district number: the state median, where it falls
// (percentile), and the median of its peers. Plain functions over rows, so
// the query modules can use them and the tests can check them.
//
// Peers. Massachusetts has no peer list in the data we load (DOR's "kind of
// community" groups aren't in the Municipal Databank tables), so peers are
// the 10 towns closest on four things that drive local finance:
//   population, people per square mile, equalized property value (EQV) per
//   resident, and income per resident.
// Each is logged (Boston and Monroe differ by 4 orders of magnitude) and put
// on a z-score, then towns are ranked by straight-line distance. All four
// count equally. A town missing any of them gets no peers.
"use strict";

const { median } = require("./lib");

const ok = (v) => v != null && Number.isFinite(+v);

// Where v falls among values, 0 (lowest) to 100 (highest). The value itself
// is assumed to be in the list; ties count as half above, half below, so the
// middle town is 50. null when there's nothing to compare with.
function percentile(values, v) {
  if (!ok(v)) return null;
  const xs = values.filter(ok).map(Number);
  if (xs.length < 2) return null;
  let below = 0, same = 0;
  for (const x of xs) { if (x < v) below++; else if (x === +v) same++; }
  // Leave the town itself out of the ties when it's in the list
  const others = xs.length - (same ? 1 : 0);
  if (others < 1) return null;
  const tied = Math.max(0, same - 1);
  return Math.round((100 * (below + tied / 2)) / others);
}

const PEER_FEATURES = ["population", "density", "eqvPerCapita", "income"];

// Logged, z-scored feature vectors for every row that has all of them
function featureSpace(rows, features = PEER_FEATURES) {
  const usable = rows.filter((r) => features.every((f) => ok(r[f]) && r[f] > 0));
  const logs = usable.map((r) => features.map((f) => Math.log(r[f])));
  const stats = features.map((_, i) => {
    const xs = logs.map((v) => v[i]);
    const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length || 1)) || 1;
    return { mean, sd };
  });
  const vec = new Map(usable.map((r, j) => [r.code, logs[j].map((x, i) => (x - stats[i].mean) / stats[i].sd)]));
  return { vec, features };
}

// The k rows nearest to code, closest first. space is from featureSpace (pass
// it in to reuse it across calls).
function peersOf(rows, code, { k = 10, space } = {}) {
  const sp = space || featureSpace(rows);
  const me = sp.vec.get(code);
  if (!me) return [];
  const out = [];
  for (const r of rows) {
    if (r.code === code) continue;
    const v = sp.vec.get(r.code);
    if (!v) continue;
    let dist = 0;
    for (let i = 0; i < v.length; i++) dist += (v[i] - me[i]) ** 2;
    out.push({ row: r, dist: Math.sqrt(dist) });
  }
  return out.sort((a, b) => a.dist - b.dist || String(a.row.name).localeCompare(String(b.row.name))).slice(0, k).map((x) => x.row);
}

// Context for one measure: { value, median, pct, n, peerMedian, peerN }.
// rows: every town (or district); me: the one row; peers: rows or [].
function describe(rows, me, key, peers = []) {
  if (!me || !ok(me[key])) return null;
  const vals = rows.map((r) => r[key]).filter(ok);
  const pv = peers.map((r) => r[key]).filter(ok);
  return {
    value: +me[key],
    median: median(vals),
    pct: percentile(vals, +me[key]),
    n: vals.length,
    peerMedian: pv.length >= 3 ? median(pv) : null,
    peerN: pv.length,
  };
}

// describe() for several keys at once, as { key: context }
function describeAll(rows, me, keys, peers = []) {
  const out = {};
  for (const k of keys) { const c = describe(rows, me, k, peers); if (c) out[k] = c; }
  return out;
}

module.exports = { percentile, featureSpace, peersOf, describe, describeAll, PEER_FEATURES };
