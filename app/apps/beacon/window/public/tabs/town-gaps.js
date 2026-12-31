// Expected vs actual: the town model's biggest gaps (towns furthest above or
// below what their population, income, property values and the rest predict),
// and window.TownModel.block(), the "Expected vs actual" block on each town's
// page in Town finance. Method in docs/town-model.md.
"use strict";

(() => {
  const { $, esc, num, money, loading, error, section, seg, wireSeg } = window.UI;
  const C = window.Charts;

  if (!document.getElementById("tm-style")) {
    document.head.insertAdjacentHTML("beforeend", `<style id="tm-style">
      .tm-rows { display: grid; gap: 2px; }
      .tm-row { display: grid; grid-template-columns: minmax(150px, 1.1fr) minmax(160px, 1fr) minmax(220px, 1.6fr); gap: 14px; align-items: center; padding: 8px 10px; border-radius: var(--r-row); background: var(--card); }
      .tm-row .lab { font-size: 12px; }
      .tm-row .lab .sub { display: block; font-size: 11px; color: var(--faint); }
      .tm-row .nums { font-size: 12px; font-variant-numeric: tabular-nums; }
      .tm-row .nums b { font-weight: 600; }
      .tm-row .why { font-size: 11px; color: var(--muted); line-height: 1.45; }
      .tm-range { position: relative; height: 14px; margin: 4px 0 2px; }
      .tm-range .band { position: absolute; top: 5px; height: 4px; border-radius: 2px; background: var(--bar-2); }
      .tm-range .exp { position: absolute; top: 1px; width: 2px; height: 12px; background: var(--muted); }
      .tm-range .act { position: absolute; top: 2px; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: var(--accent); border: 2px solid var(--card-solid); }
      .tm-tag { font-size: 11px; padding: 1px 7px; border-radius: 9px; white-space: nowrap; }
      .tm-tag.hi { color: var(--accent); background: var(--accent-soft); }
      .tm-tag.lo { color: var(--warn); background: rgb(183 121 31 / 0.13); }
      .tm-tag.in { color: var(--muted); background: var(--tint); }
      .tm-why { font-size: 11px; color: var(--muted); }
      @media (max-width: 900px) { .tm-row { grid-template-columns: 1fr; } }
    </style>`);
  }

  const signed = (p) => (p == null ? "" : `${p > 0 ? "+" : ""}${Math.round(p)}%`);
  const fy = (y) => `FY${String(y).slice(2)}`;

  // Where actual sits against expected: outside the interval above, below, or within
  function tag(r) {
    if (!r) return "";
    if (r.gap_score > 1) return `<span class="tm-tag hi">${signed(r.gap_pct)} above expected</span>`;
    if (r.gap_score < -1) return `<span class="tm-tag lo">${signed(r.gap_pct)} below expected</span>`;
    return `<span class="tm-tag in">within the expected range (${signed(r.gap_pct)})</span>`;
  }

  // A line from the low to the high end of the interval, a tick at expected, a dot at actual
  function range(r) {
    const lo = Math.min(r.low, r.actual), hi = Math.max(r.high, r.actual);
    const pad = (hi - lo) * 0.08 || 1;
    const x = (v) => (((v - (lo - pad)) / (hi - lo + 2 * pad)) * 100).toFixed(1);
    return `<div class="tm-range" data-tip="80% range ${money(r.low)} to ${money(r.high)}. Expected ${money(r.expected)}, actual ${money(r.actual)}">
      <span class="band" style="left:${x(r.low)}%;width:${(x(r.high) - x(r.low)).toFixed(1)}%"></span>
      <span class="exp" style="left:${x(r.expected)}%"></span><span class="act" style="left:${x(r.actual)}%"></span></div>`;
  }

  const drivers = (r) => (r.drivers || []).slice(0, 3).map((d) => esc(d.words)).join("<br>");

  // The block on a town's page. Resolves to html ("" when the model hasn't run yet).
  async function block(api, code) {
    let t;
    try { t = await api.qOther("town-gaps.town", { code }); } catch { return ""; }
    if (!t.ready || !t.outcomes.length) return "";
    const shown = t.outcomes.filter((o) => o.shown && o.town);
    const weak = t.outcomes.filter((o) => !o.shown);
    if (!shown.length) return "";
    const rows = shown.map((o) => {
      const r = o.town;
      return `<div class="tm-row">
        <div class="lab">${esc(o.label)}<span class="sub">${fy(r.fiscal_year)}. Model fits ${Math.round(o.r2_log * 100)}% of the variation across towns</span></div>
        <div class="nums">Actual <b>${money(r.actual)}</b>, expected ${money(r.expected)}${range(r)}<div class="tm-why">80% range ${money(r.low)} to ${money(r.high)}</div></div>
        <div class="why">${tag(r)}<div style="margin-top:4px">${drivers(r)}</div></div>
      </div>`;
    }).join("");
    const note = weak.length ? ` ${weak.map((o) => `${o.label} is left out: the model explains only ${Math.round(o.r2_log * 100)}% of it.`).join(" ")}` : "";
    return section("Expected vs actual", `<p class="lede">What towns like this one have, given population, income, property values, density and business base. Expected values come from a model that never saw this town.${esc(note)}</p><div class="tm-rows">${rows}</div>`,
      { right: `<a href="#" data-tm-gaps>Biggest gaps</a>` });
  }

  // Wire the block's link once it's in the page
  function wire(root) {
    root.querySelectorAll("[data-tm-gaps]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); window.Atlas.show("town-gaps"); }));
  }

  window.TownModel = { block, wire };

  async function render(el, api) {
    const S = Object.assign({ outcome: null }, api.load("state", {}));
    el.innerHTML = `<div class="controls"><span id="g-pick"></span><span class="spacer"></span><span class="label">Model: ridge regression, 10-fold cross-validated</span></div><div id="g-body">${loading()}</div>`;

    async function draw() {
      const body = $("#g-body", el);
      body.innerHTML = loading();
      try {
        const g = await api.q("gaps", { outcome: S.outcome, limit: 20 });
        if (!g.ready) { body.innerHTML = `<div class="blank"><div><i class="ph-light ph-function"></i>The town model hasn't run yet.<div class="d-sub">It runs after the weekly town finance refresh, or by hand: python servers/datasette/ma-money/town_model.py</div></div></div>`; return; }
        const shown = g.outcomes.filter((o) => o.shown);
        if (!g.outcome) { body.innerHTML = `<div class="blank"><div>No outcome is predicted well enough to show.</div></div>`; return; }
        const o = g.outcome;
        S.outcome = o.outcome;
        $("#g-pick", el).innerHTML = seg("g-out", shown.map((x) => [x.outcome, x.label.replace(/ per resident$/, "")]), o.outcome);
        wireSeg(el, "g-out", (v) => { S.outcome = v; api.save("state", S); draw(); });
        const fmt = money;
        const weak = g.outcomes.filter((x) => !x.shown);
        const open = (code) => { const k = keyOf(code); if (k) window.Atlas.show("town-finance", { town: k }); };
        const list = (rows, dir) => C.table(rows, [
          { label: "Town", html: (r) => `${esc(r.municipality)}<div class="sub">${esc(r.county || "")}</div>` },
          { label: "Actual", value: (r) => fmt(r.actual), right: true },
          { label: "Expected", html: (r) => `${esc(fmt(r.expected))}<div class="sub">${esc(fmt(r.low))} to ${esc(fmt(r.high))}</div>`, right: true },
          { label: "Gap", html: (r) => `<span class="tm-tag ${dir}">${esc(signed(r.gap_pct))}</span>`, right: true },
          { label: "Main drivers of the expected value", html: (r) => `<div class="tm-why">${drivers(r)}</div>` },
        ], { rowAttr: (r) => `data-town="${esc(r.dor_code)}" style="cursor:pointer" title="Open ${esc(r.municipality)} in Town finance"` });
        body.innerHTML = `
          <p class="lede">${esc(o.label)}, ${fy(o.fiscal_year)}. Each town's expected value is predicted from structural drivers by a model trained on the other towns, so a town's own number never pulls its expectation toward itself. Towns are ranked by how far they sit outside their 80% range. A big gap isn't good or bad by itself: it can be a policy choice, something the drivers don't capture (a power plant, a prison, a college, second homes), or a data error.${o.note ? ` ${esc(o.note)}` : ""}</p>
          ${C.metrics([
            { k: "Towns", v: num(o.towns) },
            { k: "Variation explained", v: `${Math.round(o.r2_log * 100)}%`, s: `out-of-fold R², log scale (${Math.round(o.r2 * 100)}% in dollars)`, tip: "Share of the differences between towns the model predicts for towns it didn't train on" },
            { k: "Typical miss", v: `${Math.round(o.median_abs_pct_error)}%`, s: "median error, out of fold" },
            { k: "80% range", v: `${signed(o.interval_low_pct)} to ${signed(o.interval_high_pct)}`, s: `around expected; ${Math.round(o.coverage * 100)}% of towns inside on a re-run` },
            { k: "Outside the range", v: num(o.outside), s: "towns above or below" },
          ])}
          <div class="grid2">
            ${section("Furthest above expected", list(g.above, "hi"))}
            ${section("Furthest below expected", list(g.below, "lo"))}
          </div>
          ${section("Every town", `<div id="g-all"></div>`, { right: "Click a row to open the town" })}
          ${weak.length ? `<p class="lede" style="margin-top:14px">${weak.map((x) => `${esc(x.label)} isn't listed: the model explains only ${Math.round(x.r2_log * 100)}% of it across towns, too little to call a gap.${x.note ? ` ${esc(x.note)}` : ""}`).join(" ")}</p>` : ""}
          <p class="lede">Model fitted ${esc(String(o.trained_at || "").slice(0, 10))}. Gradient boosting, as a check, explains ${o.gbm_r2_log == null ? "n/a" : `${Math.round(o.gbm_r2_log * 100)}%`}.</p>`;
        body.querySelectorAll("[data-town]").forEach((b) => b.addEventListener("click", () => open(b.dataset.town)));
        C.mountTable($("#g-all", body), g.all, [
          { label: "Town", value: (r) => r.municipality },
          { label: "County", value: (r) => r.county || "" },
          { label: "Actual", value: (r) => fmt(r.actual), sort: (r) => r.actual, right: true },
          { label: "Expected", value: (r) => fmt(r.expected), sort: (r) => r.expected, right: true },
          { label: "Low", value: (r) => fmt(r.low), sort: (r) => r.low, right: true },
          { label: "High", value: (r) => fmt(r.high), sort: (r) => r.high, right: true },
          { label: "Gap", value: (r) => signed(r.gap_pct), sort: (r) => r.gap_pct, right: true },
          { label: "Gap vs range", value: (r) => (r.gap_score > 1 ? "above" : r.gap_score < -1 ? "below" : "within"), sort: (r) => r.gap_score },
        ], { sort: [7, -1], limit: 30, onRow: (r) => open(r.dor_code) });
      } catch (err) { body.innerHTML = error(err); }
    }
    draw();
  }

  // Town finance opens towns by their townKey; ask its towns list once
  let townKeys = null;
  function keyOf(code) { return townKeys ? townKeys.get(code) : null; }

  async function renderWithKeys(el, api) {
    try { townKeys = new Map((await api.qOther("town-finance.towns")).map((t) => [t.code, t.key])); } catch { townKeys = new Map(); }
    return render(el, api);
  }

  window.Atlas.register({ id: "town-gaps", label: "Expected vs actual", icon: "scales", order: 21, needs: ["ma_local_finance"], render: renderWithKeys });
})();
