const test = require("node:test");
const assert = require("node:assert");
const { countyOf, termsQuery, DEFAULT_KEYWORDS, REGIONS } = require("../apps/beacon/network");

test("county comes from the first county named in a district", () => {
  assert.strictEqual(countyOf("15th Essex"), "Essex");
  assert.strictEqual(countyOf("2nd Plymouth and Norfolk"), "Plymouth");
  assert.strictEqual(countyOf("Norfolk, Worcester and Middlesex"), "Norfolk");
  assert.strictEqual(countyOf("Cape and Islands"), "Barnstable");
  assert.strictEqual(countyOf("Barnstable, Dukes and Nantucket"), "Barnstable");
  assert.strictEqual(countyOf(""), null);
});

test("keyword terms become OR'd FTS phrases with punctuation stripped", () => {
  assert.strictEqual(termsQuery(["rent control", "eviction"]), '"rent control" OR "eviction"');
  assert.strictEqual(termsQuery(['ICE"; drop', "long-term care"]), '"ice drop" OR "long term care"');
  assert.strictEqual(termsQuery(["", "  "]), null);
});

test("thirty starting keywords with unique labels", () => {
  assert.strictEqual(DEFAULT_KEYWORDS.length, 30);
  assert.strictEqual(new Set(DEFAULT_KEYWORDS.map((k) => k.label.toLowerCase())).size, 30);
  for (const k of DEFAULT_KEYWORDS) assert.ok(termsQuery(k.terms), k.label);
  assert.strictEqual(REGIONS.length, 5);
});

const net = require("../apps/beacon/network");

// An in-memory ma_politics.db with just the tables the network maps read
function fixture() {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(`create table legislators (member_code text, name text, branch text, district text, party text, leadership_position text);
    create table leadership (member_code text, position text);
    create table committee_members (member_code text, committee_code text);
    create table committees (code text, full_name text, short_name text, branch text);
    create table roll_call_votes (roll_call_id text, member_code text, vote text);
    create table bill_sponsors (bill_id text, sponsor_id text, role text);
    create table bill_actions (bill_id text, date text);`);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const bills = [];
  const index = () => ({ bills, byId: new Map(bills.map((b) => [b.id, b])) });
  const map = net.create({ all, billIndex: index, stageSet: () => null });
  return {
    db, map, bills,
    member: (code, branch, party = "Democrat") => db.prepare("insert into legislators values (?, ?, ?, '1st Essex', ?, null)").run(code, `${branch} ${code}`, branch, party),
    vote: (rc, code, v) => db.prepare("insert into roll_call_votes values (?, ?, ?)").run(rc, code, v),
    bill: (id, sponsors, type = "Bill") => {
      bills.push({ id, stage: "filed", legislation_type: type, title: "An Act " + id });
      sponsors.forEach((s, i) => db.prepare("insert into bill_sponsors values (?, ?, ?)").run(id, s, i ? "cosponsor" : "primary"));
    },
  };
}
const pairsOf = (g) => g.links.map((l) => [l.source, l.target].sort().join("-")).sort();

test("votes: members are compared only on roll calls that split their own party", () => {
  const f = fixture();
  for (const x of ["a", "b", "c", "d", "e", "f"]) f.member("H" + x, "House");
  for (const x of ["a", "b", "c", "d"]) f.member("S" + x, "Senate");
  // 25 House roll calls split the House Democrats into two blocs of three
  for (let n = 1; n <= 25; n++) {
    for (const x of ["a", "b", "c"]) f.vote(`House-${n}`, "H" + x, "Yeas");
    for (const x of ["d", "e", "f"]) f.vote(`House-${n}`, "H" + x, "Nays");
  }
  // Only 5 Senate roll calls split the Senate Democrats: too few to compare anyone
  for (let n = 1; n <= 5; n++) {
    for (const x of ["a", "b"]) f.vote(`Senate-${n}`, "S" + x, "Yeas");
    for (const x of ["c", "d"]) f.vote(`Senate-${n}`, "S" + x, "Nays");
  }
  const g = f.map.people({ link: "votes" });
  assert.deepStrictEqual(pairsOf(g), ["Ha-Hb", "Ha-Hc", "Hb-Hc", "Hd-He", "Hd-Hf", "He-Hf"]);
  assert.strictEqual(g.clusters.length, 2);
  const cl = (id) => g.nodes.find((n) => n.id === id).cluster;
  assert.strictEqual(cl("Ha"), cl("Hc"));
  assert.notStrictEqual(cl("Ha"), cl("Hd"));
  assert.strictEqual(cl("Sa"), -1);
  assert.match(g.note, /House Democrats split on 25 roll calls/);
  assert.match(g.note, /Senate Democrats split on only 5 roll calls, too few/);
  assert.ok(g.explain);
});

test("votes: a party-line roll call (no split inside either party) adds nothing", () => {
  const f = fixture();
  for (const x of ["a", "b", "c"]) f.member("D" + x, "House", "Democrat");
  for (const x of ["a", "b", "c"]) f.member("R" + x, "House", "Republican");
  for (let n = 1; n <= 30; n++) {
    for (const x of ["a", "b", "c"]) { f.vote(`House-${n}`, "D" + x, "Yeas"); f.vote(`House-${n}`, "R" + x, "Nays"); }
  }
  const g = f.map.people({ link: "votes" });
  assert.strictEqual(g.links.length, 0);
  assert.strictEqual(g.clusters.length, 0);
});

test("equal links are drawn without favoring whoever sorts first", () => {
  // 40 members all tied with each other: the old tie-break (list order) gave the first few names every line
  const n = 40, edges = [];
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) edges.push({ a, b, w: 1, s: 1 });
  const drawn = net.strongest(n, edges, 3);
  const deg = new Array(n).fill(0);
  for (const e of drawn) { deg[e.a]++; deg[e.b]++; }
  assert.ok(Math.max(...deg) <= 12, `max lines per member ${Math.max(...deg)}`);
  assert.ok(deg[0] <= 12 && deg[1] <= 12);
  assert.deepStrictEqual(net.strongest(n, edges, 3), drawn, "same lines every time");
});

test("hypergeometric tail matches a brute-force sum", () => {
  const lf = net.logFactorials(60);
  const C = (a, b) => Math.exp(lf[a] - lf[b] - lf[a - b]);
  for (const [k, K, m, N] of [[3, 10, 8, 50], [1, 5, 5, 20], [6, 12, 12, 60], [0, 4, 4, 10], [5, 4, 4, 10]]) {
    let p = 0;
    for (let x = k; x <= Math.min(K, m); x++) p += (C(K, x) * C(N - K, m - x)) / C(N, m);
    assert.ok(Math.abs(net.hyperTail(k, K, m, N, lf) - Math.min(1, p)) < 1e-9, `${k} ${K} ${m} ${N}`);
  }
});

test("Benjamini-Hochberg keeps the right p-values", () => {
  // q = 0.1 with 5 tests: thresholds 0.02, 0.04, 0.06, 0.08, 0.1
  assert.deepStrictEqual([...net.passBH([0.01, 0.5, 0.03, 0.9, 0.055], 0.1)].sort(), [0, 2, 4]);
  assert.strictEqual(net.passBH([0.5, 0.6], 0.1).size, 0);
});

test("shared-group backbone keeps real blocs and drops chance overlaps", () => {
  // 20 members, two blocs of 10. Each bloc files 100 bills together (6 signers
  // from the bloc); 40 more bills draw 3 signers from anyone.
  const rnd = (() => { let s = 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  const pick = (from, k) => { const p = [...from]; const out = []; while (out.length < k) out.push(p.splice(Math.floor(rnd() * p.length), 1)[0]); return out; };
  const A = [...Array(10).keys()], B = A.map((x) => x + 10), everyone = [...A, ...B];
  const groups = [];
  for (let i = 0; i < 100; i++) { groups.push(pick(A, 6)); groups.push(pick(B, 6)); }
  for (let i = 0; i < 40; i++) groups.push(pick(everyone, 3));
  const { edges } = net.sharedGroups(20, groups);
  const cross = edges.filter((e) => (e.a < 10) !== (e.b < 10)).length;
  assert.strictEqual(cross, 0, "no edges across blocs");
  assert.ok(edges.length >= 40, `within-bloc edges ${edges.length}`);
  for (const e of edges) assert.ok(e.p < 1e-4 && e.w > 0);
  // Newman weight: a 2-person bill adds 1 to the pair, a 5-person bill adds 1/4
  const w = net.sharedGroups(5, [[0, 1], [0, 1, 2, 3, 4]], { backbone: false }).edges.find((e) => e.a === 0 && e.b === 1).w;
  assert.ok(Math.abs(w - 1.25) < 1e-12);
});

test("consensus clustering finds planted groups and gives the same answer every time", () => {
  const edges = [];
  const clique = (ids) => { for (const a of ids) for (const b of ids) if (a < b) edges.push({ a, b, w: 1 }); };
  clique([0, 1, 2, 3, 4]); clique([5, 6, 7, 8, 9]); clique([10, 11, 12, 13]);
  edges.push({ a: 4, b: 5, w: 0.2 }, { a: 9, b: 10, w: 0.2 });
  const one = net.consensusClusters(16, edges, 1, 20), two = net.consensusClusters(16, edges, 1, 20, 4242);
  assert.deepStrictEqual([...one], [...two]);
  assert.strictEqual(new Set([one[0], one[1], one[2], one[3], one[4]]).size, 1);
  assert.notStrictEqual(one[0], one[5]);
  assert.notStrictEqual(one[5], one[10]);
  assert.strictEqual(one[14], -1, "a member with no edges is unclustered");
});

test("cosponsor map: clusters don't depend on the lines-per-member slider, and orders don't count", () => {
  const f = fixture();
  const ids = [];
  for (let i = 0; i < 16; i++) { const c = "M" + String(i).padStart(2, "0"); ids.push(c); f.member(c, "House"); }
  const [A, B] = [ids.slice(0, 8), ids.slice(8)];
  let n = 0;
  const rnd = (() => { let s = 3; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  const pick = (from, k) => { const p = [...from]; const out = []; while (out.length < k) out.push(p.splice(Math.floor(rnd() * p.length), 1)[0]); return out; };
  for (let r = 0; r < 120; r++) for (const bloc of [A, B]) f.bill("H" + n++, pick(bloc, 5));
  for (let r = 0; r < 40; r++) f.bill("O" + r, [A[r % 8], B[r % 8]], "Order");
  const few = f.map.people({ link: "cosponsor", topK: 1 }), many = f.map.people({ link: "cosponsor", topK: 10 });
  const cl = (g) => Object.fromEntries(g.nodes.map((x) => [x.id, x.cluster]));
  assert.deepStrictEqual(cl(few), cl(many));
  assert.ok(few.links.length < many.links.length);
  assert.strictEqual(new Set(A.map((x) => cl(few)[x])).size, 1);
  assert.notStrictEqual(cl(few)[A[0]], cl(few)[B[0]]);
  assert.ok(!many.links.some((l) => A.includes(l.source) !== A.includes(l.target)), "orders filed across blocs don't link them");
  for (const c of many.clusters) assert.ok(Array.isArray(c.issues));
  assert.ok(Array.isArray(many.between));
});

test("only bills and resolves count", () => {
  assert.ok(net.countable({ legislation_type: "Bill" }));
  assert.ok(net.countable({ legislation_type: "Resolve" }));
  assert.ok(!net.countable({ legislation_type: "Order" }));
  assert.ok(!net.countable({ legislation_type: "Amendment" }));
  assert.ok(net.countable({ legislation_type: null, title: "An Act relative to transit" }));
  assert.ok(!net.countable({ legislation_type: null, title: "Order relative to rules" }));
});

test("Transit no longer matches the MBTA Communities zoning law", () => {
  const transit = DEFAULT_KEYWORDS.find((k) => k.label === "Transit");
  assert.ok(!transit.terms.includes("mbta"));
});
