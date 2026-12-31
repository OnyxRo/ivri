// Public data charts (apps/beacon/window/public/charts.js), drawn into a fake
// element: no bar may run past the top of its chart.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function loadCharts() {
  let observer = null;
  const els = [];
  const win = {
    UI: { esc: (s) => String(s ?? ""), num: (n) => String(n) },
  };
  const ctx = {
    window: win,
    document: {
      documentElement: {},
      querySelectorAll: () => els,
      querySelector: (sel) => els.find((e) => sel.includes(e.dataset.chart)) || null,
    },
    MutationObserver: class { constructor(cb) { observer = cb; } observe() {} },
    addEventListener() {},
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "apps", "beacon", "window", "public", "charts.js"), "utf8"), ctx);
  // Mount a placeholder the way the page does: put it in, let the observer draw it
  const draw = (html) => {
    const id = /data-chart="([^"]+)"/.exec(html)[1];
    const el = { dataset: { chart: id }, clientWidth: 600, style: {}, innerHTML: "" };
    els.push(el);
    observer();
    return el.innerHTML;
  };
  return { Charts: win.Charts, draw };
}

test("stacked bars: the axis reaches the tallest bar, so none runs off the top", () => {
  const { Charts, draw } = loadCharts();
  // 160 seats: round ticks are 0/50/100/150, so the axis needs a 200 line
  const rows = [{ x: 2020, parts: [130, 30] }, { x: 2022, parts: [120, 20] }];
  const svg = draw(Charts.stackedBars(rows, [{ label: "D", color: "red" }, { label: "R", color: "blue" }], { height: 170 }));
  const ys = [...svg.matchAll(/<rect x="[^"]+" y="([-\d.]+)" width="[^"]+" height="[^"]+" style="fill:/g)].map((m) => +m[1]);
  assert.ok(ys.length >= 4, "drew the bar segments");
  assert.ok(Math.min(...ys) >= 8 - 1e-6, `every segment starts inside the plot (top at ${Math.min(...ys)})`);
  const labels = [...svg.matchAll(/text-anchor="end">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(labels, ["0", "50", "100", "150", "200"]);
});

test("stacked bars: a tallest bar right on a round tick adds no extra line", () => {
  const { Charts, draw } = loadCharts();
  const svg = draw(Charts.stackedBars([{ x: 1, parts: [100, 50] }], [{ label: "a", color: "red" }, { label: "b", color: "blue" }]));
  const labels = [...svg.matchAll(/text-anchor="end">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(labels, ["0", "50", "100", "150"]);
});

test("axis labels: one scale, exact, no needless decimals", () => {
  const { Charts } = loadCharts();
  const f = (ticks, unit) => ticks.map(Charts.axisFormat(ticks, unit));
  assert.deepEqual(f([0, 250000, 500000, 750000, 1000000], "$"), ["$0", "$0.25M", "$0.5M", "$0.75M", "$1M"]);
  assert.deepEqual(f([1000000, 1250000, 1500000], "$"), ["$1M", "$1.25M", "$1.5M"]);
  assert.deepEqual(f([0, 2e9, 4e9, 6e9], "$"), ["$0", "$2B", "$4B", "$6B"]);
  assert.deepEqual(f([0, 2500, 5000, 7500], "$"), ["$0", "$2.5k", "$5k", "$7.5k"]);
  assert.deepEqual(f([0, 200, 400], "$"), ["$0", "$200", "$400"]);
  assert.deepEqual(f([10, 12.5, 15], "$"), ["$10", "$12.5", "$15"]);
  assert.deepEqual(f([0, 2.5, 5, 7.5], "%"), ["0%", "2.5%", "5%", "7.5%"]);
  assert.deepEqual(f([0, 2000, 4000, 6000], ""), ["0", "2,000", "4,000", "6,000"]);
  assert.deepEqual(f([0, 20000, 40000], ""), ["0", "20k", "40k"]);
  assert.deepEqual(f([-5000, 0, 5000], "$"), ["-$5k", "$0", "$5k"]);
});

test("round ticks cover the range in 1, 2, 2.5 or 5 steps", () => {
  const { Charts } = loadCharts();
  assert.deepEqual([...Charts.yTicks(0, 9300)], [0, 2500, 5000, 7500]);
  assert.deepEqual([...Charts.yTicks(0, 100)], [0, 25, 50, 75, 100]);
  assert.deepEqual([...Charts.yTicks(0, 3, 4, true)], [0, 1, 2, 3]);
});

test("x labels thin out so they never touch", () => {
  const { Charts } = loadCharts();
  const years = Array.from({ length: 30 }, (_, i) => `FY${String(i).padStart(2, "0")}`);
  // "FY00" is about 36px wide with its gap; 300px fits 8, so every 4th of 30
  assert.equal(Charts.labelEvery(years, 300), 4);
  assert.equal(Charts.labelEvery(years.slice(0, 5), 600), 1);
  const months = Array.from({ length: 24 }, () => "Sep 2025");
  const every = Charts.labelEvery(months, 500);
  assert.ok(Math.ceil(24 / every) * (12 + 8 * 6) <= 500, "every shown label gets its width");
});

test("line chart axis: money ticks are exact and the unit note shows", () => {
  const { Charts, draw } = loadCharts();
  const kmoney = (n) => `$${Math.round(n / 1e3)}k`;
  const svg = draw(Charts.lineChart([{ name: "a", color: "red", points: [[1, 0], [2, 9300]] }], { fmtY: kmoney, unit: "$", yLabel: "per resident" }));
  const labels = [...svg.matchAll(/text-anchor="end">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(labels, ["$0", "$2.5k", "$5k", "$7.5k", "$10k"]);
  assert.match(svg, /class="axis-label">per resident</);
  assert.doesNotMatch(svg, /class="legend"/, "one series needs no legend");
});

test("stacked bars: one series has no legend, several do; bars start at 0", () => {
  const { Charts, draw } = loadCharts();
  const one = draw(Charts.stackedBars([{ x: 1, parts: [5] }, { x: 2, parts: [8] }], [{ label: "Paid", color: "red" }]));
  assert.doesNotMatch(one, /class="legend"/);
  const two = draw(Charts.stackedBars([{ x: 1, parts: [5, 2] }], [{ label: "a", color: "red" }, { label: "b", color: "blue" }]));
  assert.match(two, /class="legend"/);
  const labels = [...two.matchAll(/text-anchor="end">([^<]+)</g)].map((m) => m[1]);
  assert.equal(labels[0], "0");
});
