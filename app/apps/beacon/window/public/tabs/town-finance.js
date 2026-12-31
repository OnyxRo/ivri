// Town finance tab: the state's Municipal Databank for all 351 cities and
// towns. One town in depth, or every town ranked and mapped.
"use strict";

(() => {
  const { $, esc, num, money, kmoney, knum, pct, ordinal, loading, error, section, select, seg, wireSeg, searchPick } = window.UI;
  const C = window.Charts;
  const UI = window.UI;
  let shapes = null;

  // Statewide measures: [key, label, format, higher-is-darker]
  const MEASURES = [
    ["bill", "Average single-family tax bill", money],
    ["pctIncome", "Tax bill as a share of income", (v) => pct(v)],
    ["homeValue", "Average single-family home value", kmoney],
    ["rate", "Residential tax rate per $1,000", (v) => (v == null ? "" : `$${(+v).toFixed(2)}`)],
    ["aidPerCapita", "Net state aid per resident", money],
    ["levyPerCapita", "Property tax levy per resident", money],
    ["spendPerCapita", "General fund spending per resident", money],
    ["debtPerCapita", "Long-term debt per resident", money],
    ["income", "Income per resident", money],
    ["unemployment", "Unemployment rate", (v) => pct(v)],
    ["population", "Population", num],
  ];
  const mfmt = (k) => (MEASURES.find((m) => m[0] === k) || [])[2] || num;
  const mlabel = (k) => (MEASURES.find((m) => m[0] === k) || [])[1] || k;

  // Only the years a town's rating changed, newest first
  function ratingChanges(ratings) {
    const out = [], last = {};
    for (const r of [...ratings].sort((a, b) => a.year - b.year)) {
      if (last[r.agency] !== r.value) out.push(r);
      last[r.agency] = r.value;
    }
    return out.reverse();
  }

  async function render(el, api) {
    const [towns, mine] = await Promise.all([api.q("towns"), api.myDistricts()]);
    const S = Object.assign({ view: "town", code: (towns.find((t) => t.name === "Boston") || towns[0]).code, measure: "bill" }, api.load("state", {}));
    const save = () => api.save("state", S);
    const codeOf = (key) => towns.find((t) => t.key === key)?.code || null;
    // Your district's towns (the rep's, or the senator's when there's no rep),
    // biggest share first. The tab opens on the first one.
    const dist = mine.house || mine.senate;
    const mineTowns = dist ? dist.towns.map((t) => ({ ...t, code: codeOf(t.key) })).filter((t) => t.code) : [];
    if (mineTowns.length) { S.view = "town"; S.code = mineTowns[0].code; }
    const asked = api.takeGo();
    if (asked?.town && codeOf(asked.town)) { S.view = "town"; S.code = codeOf(asked.town); }

    el.innerHTML = `
      <div class="controls">
        ${seg("t-view", [["town", "One town"], ["state", "Every town"]], S.view)}
        <span id="t-pickbox"></span>
        <span class="spacer"></span><span class="label">Source: DLS Municipal Databank</span>
      </div>
      <div id="t-body">${loading()}</div>`;
    wireSeg(el, "t-view", (v) => { S.view = v; save(); draw(); });
    api.onGo((p) => { const c = codeOf(p.town); if (c) openTown(c); });

    const openTown = (code) => {
      S.code = code; S.view = "town"; save();
      el.querySelectorAll("#t-view button").forEach((b) => b.classList.toggle("on", b.dataset.v === "town"));
      draw();
    };

    async function draw() {
      const box = $("#t-pickbox", el);
      if (S.view === "town") {
        box.innerHTML = `<span id="t-pick"></span>`;
        searchPick(box, "t-pick", { placeholder: "Find a city or town", value: S.code, options: towns.map((t) => [t.code, t.name, t.county]), onPick: (v) => { S.code = v; save(); draw(); } });
        if (mineTowns.length) {
          box.insertAdjacentHTML("beforeend", `<span class="label" style="margin-left:6px">${esc(dist.name)}:</span>${mineTowns.map((t) => `<button type="button" class="chip${t.code === S.code ? " on" : ""}" data-mt="${esc(t.code)}">${esc(t.name)}${t.whole === false ? `<span class="sub">part</span>` : ""}</button>`).join(" ")}`);
          box.querySelectorAll("[data-mt]").forEach((b) => b.addEventListener("click", () => openTown(b.dataset.mt)));
        }
        return drawTown();
      }
      box.innerHTML = select("t-measure", MEASURES.map(([k, l]) => [k, l]), S.measure);
      $("#t-measure", el).addEventListener("change", (e) => { S.measure = e.target.value; save(); drawState(); });
      return drawState();
    }

    async function drawTown() {
      const body = $("#t-body", el);
      body.innerHTML = loading();
      try {
        // Context is extra: if it fails, the town still shows
        const [t, med, cx] = await Promise.all([api.q("town", { code: S.code }), api.q("medians"), api.q("context", { code: S.code }).catch(() => null)]);
        if (cx && cx.code !== t.town.code) return;
        const last = (arr, k) => [...arr].reverse().find((x) => x[k] != null);
        const bill = last(t.bills, "bill"), rate = last(t.rates, "residential"), aid = last(t.aid, "net"), debt = last(t.debt, "per_capita");
        const pop = last(t.population, "value"), inc = last(t.income, "value"), lab = last(t.labor, "rate");
        const levy = last(t.levy.filter((l) => l.total > 0), "total"), spend = last(t.perCapita.filter((x) => x.exp > 0), "exp");
        const moodys = t.ratings.find((r) => r.agency === "Moodys");
        const fy = (y) => `FY${String(y).slice(2)}`;
        // Percentile, state median and peer median for one number, only when
        // the context is for the same year as the figure on the card
        const ctx = (k, year, fmt, full = fmt) => {
          const c = cx?.measures?.[k];
          return c && (year == null || c.year == null || c.year === year) ? UI.context(c, fmt, { full }) : null;
        };
        const rate$ = (v) => `$${(+v).toFixed(2)}`;
        const peers = cx?.peers || [];
        body.innerHTML = `
          <div class="race-head" style="margin:4px 0 10px"><div class="d-title">${esc(t.town.name)}</div><span class="d-sub">${esc(t.town.county || "")} County</span></div>
          ${C.metrics([
            pop && { k: `Population ${pop.year}`, v: num(pop.value), ctx: ctx("population", pop.year, knum, num) },
            bill && { k: `Avg single-family tax bill ${fy(bill.fy)}`, v: money(bill.bill), ctx: ctx("bill", bill.fy, UI.smoney, money) },
            rate && { k: `Residential rate ${fy(rate.fy)}`, v: rate$(rate.residential), s: rate.commercial ? `commercial ${rate$(rate.commercial)} per $1,000` : "per $1,000 of value", ctx: ctx("rate", rate.fy, rate$) },
            levy && { k: `Property tax levy ${fy(levy.fy)}`, v: kmoney(levy.total), s: pop ? `${money(levy.total / pop.value)} per resident` : "", ctx: ctx("levyPerCapita", levy.fy, UI.smoney, money), tip: "Context is per resident" },
            aid && { k: `Net state aid ${fy(aid.fy)}`, v: kmoney(aid.net), s: pop ? `${money(aid.net / pop.value)} per resident` : "", ctx: ctx("aidPerCapita", aid.fy, UI.smoney, money), tip: "Aid received minus state charges and assessments. Context is per resident" },
            spend && { k: `General fund spending ${fy(spend.fy)}`, v: money(spend.exp), s: "per resident", ctx: ctx("spendPerCapita", spend.fy, UI.smoney, money) },
            debt && { k: `Debt per resident ${fy(debt.fy)}`, v: money(debt.per_capita), ctx: ctx("debtPerCapita", debt.fy, UI.smoney, money) },
            moodys && { k: "Moody's rating", v: esc(moodys.value), s: String(moodys.year) },
            inc && { k: `Income per resident ${inc.year}`, v: money(inc.value), ctx: ctx("income", inc.year, UI.smoney, money) },
            lab && { k: `Unemployment ${lab.year}`, v: pct(lab.rate), ctx: ctx("unemployment", null, (v) => pct(v)) },
          ])}
          ${peers.length ? `<div class="ctx-line" data-tip="${esc(`Peers are ${cx.peerBasis}. Hover a number above for its exact median and percentile.`)}"><b>Peer towns</b> ${peers.map((p) => `<a data-peer="${esc(p.code)}">${esc(p.name)}</a>`).join(", ")}</div>` : ""}
          <div id="t-expected"></div>
          <div class="grid2">
            ${section("Average single-family tax bill", C.lineChart([
              { name: t.town.name, color: "var(--accent)", points: t.bills.map((b) => [b.fy, b.bill]) },
              { name: "State median", color: "var(--faint)", dash: true, points: med.bill.filter((m) => t.bills.length && m[0] >= t.bills[0].fy) },
              ...(cx?.peerBills?.length ? [{ name: "Peer towns' median", color: "var(--bar-2)", dash: true, points: cx.peerBills.filter((m) => t.bills.length && m[0] >= t.bills[0].fy) }] : []),
            ], { fmtY: money, unit: "$", fmtX: fy, height: 180 }))}
            ${section("Tax rate per $1,000", C.lineChart([
              { name: "Residential", color: "var(--accent)", points: t.rates.map((r) => [r.fy, r.residential]) },
              { name: "Commercial", color: "var(--now)", points: t.rates.map((r) => [r.fy, r.commercial]) },
              { name: "State median residential", color: "var(--faint)", dash: true, points: med.rate },
            ], { fmtY: rate$, unit: "$", yLabel: "per $1,000 of value", fmtX: fy, height: 180 }))}
          </div>
          <div class="grid2">
            ${section("Property tax levy by class", C.stackedBars(t.levy.filter((l) => l.total).map((l) => ({ x: l.fy, parts: [l.res, l.com, l.ind, l.pp, l.open] })),
              [{ label: "Residential", color: "var(--bar)" }, { label: "Commercial", color: "var(--now)" }, { label: "Industrial", color: "var(--warn)" }, { label: "Personal property", color: "var(--ind)" }, { label: "Open space", color: "var(--good)" }],
              { fmtY: kmoney, fmtX: fy, height: 180 }))}
            ${section("Where the budget comes from", C.stackedBars(t.revenue.filter((r) => r.total).map((r) => ({ x: r.fy, parts: [r.levy, r.aid, r.local, r.other] })),
              [{ label: "Property tax", color: "var(--bar)" }, { label: "State aid", color: "var(--good)" }, { label: "Local receipts", color: "var(--now)" }, { label: "Other", color: "var(--bar-2)" }],
              { share: true, fmtTip: kmoney, fmtX: fy, height: 180 }), { right: "share of receipts" })}
          </div>
          <div class="grid2">
            ${section("State aid (cherry sheet)", C.lineChart([
              { name: "Aid received", color: "var(--good)", points: t.aid.map((a) => [a.fy, a.receipts]) },
              { name: "Charges and assessments", color: "var(--bad)", points: t.aid.map((a) => [a.fy, a.charges]) },
              { name: "Net aid", color: "var(--accent)", points: t.aid.map((a) => [a.fy, a.net]) },
            ], { fmtY: kmoney, fmtX: fy, height: 170 }))}
            ${section("Long-term debt per resident", C.lineChart([{ name: "Debt per resident", color: "var(--warn)", points: t.debt.map((x) => [x.fy, x.per_capita]) }],
              { fmtY: money, unit: "$", yLabel: "per resident", fmtX: fy, height: 170, area: true }))}
          </div>
          <div class="grid2">
            ${section("Population", C.lineChart([{ name: "Population", color: "var(--bar)", points: t.population.map((p) => [p.year, p.value]) }], { fmtY: num, unit: "", yLabel: "residents", height: 150, area: true, zero: false }))}
            ${section("Unemployment rate", C.lineChart([{ name: "Unemployment", color: "var(--now)", points: t.labor.map((l) => [l.year, l.rate]) }], { fmtY: (v) => pct(v), unit: "%", height: 150, area: true }))}
          </div>
          ${t.ratings.length ? section("Bond rating changes", C.table(ratingChanges(t.ratings), [
            { label: "Since", value: (r) => r.year }, { label: "Agency", value: (r) => (r.agency === "Moodys" ? "Moody's" : r.agency) }, { label: "Rating", value: (r) => r.value },
          ]), { right: `${t.ratings.length} ratings on file, ${t.ratings[t.ratings.length - 1].year} to ${t.ratings[0].year}` }) : ""}`;
        // Expected vs actual from the town model (town-gaps.js), filled in when it arrives
        const exp = $("#t-expected", body);
        if (window.TownModel) window.TownModel.block(api, t.town.code).then((h) => { if (h && exp.isConnected) { exp.innerHTML = h; window.TownModel.wire(exp); } });
        body.querySelectorAll("[data-peer]").forEach((a) => a.addEventListener("click", () => openTown(a.dataset.peer)));
      } catch (err) { body.innerHTML = error(err); }
    }

    async function drawState() {
      const body = $("#t-body", el);
      body.innerHTML = loading();
      try {
        const [rk, geo] = await Promise.all([api.q("rankings"), shapes || api.q("shapes")]);
        shapes = geo;
        const k = S.measure, fmt = mfmt(k);
        const rows = rk.towns.filter((t) => t[k] != null);
        const byKey = new Map(rk.towns.map((t) => [t.key, t]));
        const vals = rows.map((t) => t[k]).sort((a, b) => a - b);
        // Color by rank so a few outliers don't wash out everyone else
        const rankOf = (v) => { let lo = 0, hi = vals.length; while (lo < hi) { const m = (lo + hi) >> 1; vals[m] < v ? (lo = m + 1) : (hi = m); } return lo / Math.max(1, vals.length - 1); };
        const sorted = [...rows].sort((a, b) => b[k] - a[k]);
        const yearNote = k === "bill" || k === "pctIncome" || k === "homeValue" ? `FY${rk.billYear}` : k === "aidPerCapita" ? `FY${rk.aidYear}`
          : k === "levyPerCapita" ? `FY${rk.levyYear}` : k === "spendPerCapita" ? `FY${rk.spendYear}` : "latest year on file";
        const mid = vals.length >> 1;
        const med = vals.length ? (vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2) : null;
        // Share of other towns below, ties split (same rule as the worker's context.percentile)
        const pctOf = (v) => { let below = 0, same = 0; for (const x of vals) { if (x < v) below++; else if (x === v) same++; } return vals.length > 1 ? Math.round((100 * (below + (same - 1) / 2)) / (vals.length - 1)) : null; };
        body.innerHTML = `
          ${C.metrics([
            { k: "Towns with data", v: num(rows.length) },
            { k: "Median", v: esc(fmt(med)) },
            { k: "Highest", v: esc(fmt(sorted[0]?.[k])), s: esc(sorted[0]?.name || "") },
            { k: "Lowest", v: esc(fmt(sorted[sorted.length - 1]?.[k])), s: esc(sorted[sorted.length - 1]?.name || "") },
          ])}
          ${section(mlabel(k), C.choropleth(shapes, {
            maxHeight: 440,
            value: (name) => byKey.get(shapes.find((s) => s.name === name)?.key),
            color: (t) => (t && t[k] != null ? C.ramp(rankOf(t[k])) : null),
            tip: (name, t) => (t && t[k] != null ? `${t.name}. ${fmt(t[k])}, ${ordinal(pctOf(t[k]))} percentile` : `${name}. No data`),
            onClick: (name) => { const t = byKey.get(shapes.find((s) => s.name === name)?.key); if (t) openTown(t.code); },
            legend: `${vals.length ? C.scaleLegend(vals[0], med, vals[vals.length - 1], fmt) : ""}<span class="hint">${esc(yearNote)}. Click a town to open it</span>`,
          }))}
          <div class="grid2">
            ${section("Highest", C.barList(sorted.slice(0, 15).map((t) => ({ label: t.name, sub: t.county, value: t[k], key: t.code })), { fmt }), { id: "t-hi" })}
            ${section("Lowest", C.barList(sorted.slice(-15).reverse().map((t) => ({ label: t.name, sub: t.county, value: t[k], key: t.code })), { fmt, max: sorted[0]?.[k] }), { id: "t-lo" })}
          </div>
          ${section("Every town", `<div id="t-all"></div>`, { right: "Click a column to sort, a row to open the town" })}`;
        body.querySelectorAll("#t-hi [data-key], #t-lo [data-key]").forEach((b) => b.addEventListener("click", () => openTown(b.dataset.key)));
        C.mountTable($("#t-all", body), rk.towns, [
          { label: "Town", value: (t) => t.name },
          { label: "County", value: (t) => t.county || "" },
          { label: "Population", value: (t) => num(t.population), sort: (t) => t.population, right: true },
          { label: "Tax bill", value: (t) => money(t.bill), sort: (t) => t.bill, right: true },
          { label: "Share of income", value: (t) => pct(t.pctIncome), sort: (t) => t.pctIncome, right: true },
          { label: "Home value", value: (t) => kmoney(t.homeValue), sort: (t) => t.homeValue, right: true },
          { label: "Tax rate", value: (t) => (t.rate != null ? `$${(+t.rate).toFixed(2)}` : ""), sort: (t) => t.rate, right: true },
          { label: "Aid per resident", value: (t) => money(t.aidPerCapita), sort: (t) => t.aidPerCapita, right: true },
          { label: "Levy per resident", value: (t) => money(t.levyPerCapita), sort: (t) => t.levyPerCapita, right: true },
          { label: "Spending per resident", value: (t) => money(t.spendPerCapita), sort: (t) => t.spendPerCapita, right: true },
          { label: "Debt per resident", value: (t) => money(t.debtPerCapita), sort: (t) => t.debtPerCapita, right: true },
          { label: "Moody's", value: (t) => t.moodys || "" },
        ], { sort: [3, -1], limit: 40, onRow: (t) => openTown(t.code) });
      } catch (err) { body.innerHTML = error(err); }
    }

    draw();
  }

  window.Atlas.register({ id: "town-finance", label: "Town finance", icon: "buildings", order: 20, needs: ["ma_local_finance"], render });
})();
