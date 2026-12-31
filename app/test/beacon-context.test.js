// Context for Beacon's town and district numbers (apps/beacon/public/context.js):
// percentile, state median, peer towns, and the window's wording of it
// (UI.ordinal and UI.context in window/public/ui.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { percentile, featureSpace, peersOf, describe, describeAll } = require("../apps/beacon/public/context");

test("percentile: lowest 0, highest 100, middle 50, ties split", () => {
  const xs = [10, 20, 30, 40, 50];
  assert.equal(percentile(xs, 10), 0);
  assert.equal(percentile(xs, 50), 100);
  assert.equal(percentile(xs, 30), 50);
  assert.equal(percentile(xs, 40), 75);
  // Two towns tied at the top: each is above the three below and level with one
  assert.equal(percentile([1, 2, 3, 9, 9], 9), 88);
  // Every town the same: all in the middle
  assert.equal(percentile([5, 5, 5], 5), 50);
  // A value not in the list: share of the list below it
  assert.equal(percentile([1, 2, 3, 4], 2.5), 50);
  // Nulls and junk are ignored; nothing to compare with gives null
  assert.equal(percentile([null, 1, NaN, 3], 3), 100);
  assert.equal(percentile([7], 7), null);
  assert.equal(percentile(xs, null), null);
});

// Three clusters of towns: small rural, mid suburbs, big cities
function towns() {
  const out = [];
  const add = (name, population, density, eqvPerCapita, income) => out.push({ code: name, name, population, density, eqvPerCapita, income, bill: population / 10 });
  for (let i = 0; i < 6; i++) add(`Rural ${i}`, 800 + i * 50, 20 + i, 150000 + i * 1000, 40000 + i * 500);
  for (let i = 0; i < 6; i++) add(`Suburb ${i}`, 25000 + i * 1000, 2500 + i * 50, 450000 + i * 5000, 120000 + i * 1000);
  for (let i = 0; i < 6; i++) add(`City ${i}`, 90000 + i * 5000, 8000 + i * 200, 110000 + i * 1000, 28000 + i * 500);
  add("No income", 30000, 3000, 400000, null);
  return out;
}

test("peers are the nearest towns on population, density, property wealth and income", () => {
  const rows = towns();
  const space = featureSpace(rows);
  assert.ok(!space.vec.has("No income"), "a town missing a feature isn't placed");
  const p = peersOf(rows, "Suburb 0", { k: 5, space });
  assert.equal(p.length, 5);
  assert.ok(p.every((r) => r.name.startsWith("Suburb ")), p.map((r) => r.name).join(", "));
  assert.ok(!p.some((r) => r.code === "Suburb 0"), "never its own peer");
  // Closest first: Suburb 1 is the next one along every feature
  assert.equal(p[0].name, "Suburb 1");
  const c = peersOf(rows, "City 5", { k: 3, space });
  assert.deepEqual(c.map((r) => r.name), ["City 4", "City 3", "City 2"]);
  assert.deepEqual(peersOf(rows, "No income", { space }), []);
  assert.deepEqual(peersOf(rows, "nowhere"), []);
});

test("describe gives value, state median, percentile and peer median", () => {
  const rows = towns();
  const me = rows.find((r) => r.name === "Suburb 2");
  const peers = peersOf(rows, me.code, { k: 4 });
  const c = describe(rows, me, "bill", peers);
  assert.equal(c.value, 2700);
  assert.equal(c.n, rows.length);
  // 19 bills: the median is the 10th smallest
  assert.equal(c.median, [...rows.map((r) => r.bill)].sort((a, b) => a - b)[9]);
  assert.equal(c.pct, percentile(rows.map((r) => r.bill), 2700));
  assert.equal(c.peerN, 4);
  assert.ok(c.peerMedian > 2400 && c.peerMedian < 3000);
  // Fewer than 3 peers with the number: no peer median
  assert.equal(describe(rows, me, "bill", peers.slice(0, 2)).peerMedian, null);
  assert.equal(describe(rows, { bill: null }, "bill"), null);
  const all = describeAll(rows, me, ["bill", "income", "missing"]);
  assert.deepEqual(Object.keys(all), ["bill", "income"]);
});

function loadUI() {
  const win = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "apps", "beacon", "window", "public", "ui.js"), "utf8"), {
    window: win, document: { addEventListener() {} },
  });
  return win.UI;
}

test("ordinal suffixes", () => {
  const { ordinal } = loadUI();
  assert.deepEqual([0, 1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 100, 101, 111].map(ordinal),
    ["0th", "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "100th", "101st", "111th"]);
  assert.equal(ordinal(null), "");
});

test("short money for context lines", () => {
  const { smoney } = loadUI();
  assert.deepEqual([498, 6755, 9601, 48405, 4.2e6, 41915925, 3.5e9, -2063, null].map(smoney),
    ["$498", "$6.8k", "$9.6k", "$48k", "$4.2M", "$42M", "$3.5B", "-$2.1k", ""]);
});

test("context wording: a short line and a full tip", () => {
  const UI = loadUI();
  const c = { value: 9376, median: 6755, pct: 77, n: 351, peerMedian: 8939, peerN: 10 };
  const out = UI.context(c, UI.smoney, { full: UI.money });
  assert.equal(out.line, "77th percentile\nMedian $6.8k, peers $8.9k");
  assert.equal(out.tip, "Higher than 77% of 351 towns. State median $6,755. Median of 10 peer towns: $8,939.");
  const d = UI.context({ value: 5, median: 4, pct: 60, n: 160, peerMedian: null, peerN: 0 }, String, { where: "districts", scope: "House" });
  assert.equal(d.line, "60th percentile\nHouse median 4");
  assert.equal(d.tip, "Higher than 60% of 160 districts. House median 4.");
  assert.equal(UI.context(null, String), null);
});
