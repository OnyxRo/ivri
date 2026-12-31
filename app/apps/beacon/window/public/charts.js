// Chart helpers for Public Data tabs, in Beacon's SVG style.
//
// Plain html helpers (return a string): metrics, barList, table.
// Measured charts (lineChart, stackedBars, choropleth) also return a string,
// a placeholder that draws itself at the container's real width once it is in
// the page, and again when the window resizes. Text never scales, so labels
// stay at 10 to 11px however wide the window is.
// mountTable(el, rows, cols, opts) renders a sortable table into an element.
"use strict";

(() => {
  const { esc, num } = window.UI;
  const UI = window.UI;
  const specs = new Map();
  let nextId = 0;

  // ---------- Plain html ----------
  // items: [{ k: label, v: value html, s: small note, tip, ctx }], where ctx
  // is UI.context()'s { line, tip }: a muted line under the note, and its
  // sentence added to the hover tip
  const metrics = (items) => `<div class="cards">${items.filter(Boolean).map((m) => {
    const tip = [m.tip, m.ctx?.tip].filter(Boolean).join(" ");
    return `
    <div class="card"${tip ? ` data-tip="${esc(tip)}"` : ""}><div class="k">${esc(m.k)}</div><div class="v">${m.v ?? ""}</div>${m.s ? `<div class="s">${m.s}</div>` : ""}${m.ctx?.line ? `<div class="ctx">${esc(m.ctx.line)}</div>` : ""}</div>`;
  }).join("")}</div>`;

  // rows: [{ label, value, sub, key, color, tip }]; opts.fmt formats value.
  // Rows with a key render as buttons (data-key) so the tab can wire clicks.
  function barList(rows, { fmt = num, max, empty = "Nothing to show", sel } = {}) {
    if (!rows.length) return `<div class="chart"><div class="d-sub" style="padding:8px">${esc(empty)}</div></div>`;
    const top = max ?? Math.max(1e-9, ...rows.map((r) => Math.abs(r.value || 0)));
    return `<div class="chart bars" style="padding:6px 4px">${rows.map((r) => {
      const tag = r.key != null ? "button" : "div";
      const w = Math.max(0, Math.min(100, (Math.abs(r.value || 0) / top) * 100));
      return `<${tag} class="hbar${r.key != null ? " pickable" : ""}${sel != null && String(sel) === String(r.key) ? " on" : ""}"${r.key != null ? ` data-key="${esc(r.key)}" type="button"` : ""}${r.tip ? ` data-tip="${esc(r.tip)}"` : ""}>
        <div><div class="hl"><span>${r.labelHtml ?? esc(r.label)}</span>${r.sub ? `<span class="sub">${esc(r.sub)}</span>` : ""}</div>
        <div class="track2"><span style="width:${w}%;${r.color ? `background:${r.color}` : ""}"></span></div></div>
        <div class="amt">${esc(fmt(r.value))}</div></${tag}>`;
    }).join("")}</div>`;
  }

  // cols: [{ label, html(row) or value(row), right, sort(row) }]
  const cell = (c, r) => (c.html ? c.html(r) : esc(c.value ? c.value(r) : ""));
  const table = (rows, cols, { empty = "Nothing to show", rowAttr } = {}) => rows.length
    ? `<table class="t"><thead><tr>${cols.map((c) => `<th class="${c.right ? "r" : ""}">${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) =>
      `<tr${rowAttr ? " " + rowAttr(r) : ""}>${cols.map((c) => `<td class="${c.right ? "r" : ""}">${cell(c, r)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
    : `<div class="d-sub" style="padding:8px">${esc(empty)}</div>`;

  // A table you can sort by clicking a header. Sorting uses col.sort, then
  // col.value. opts: { sort: [colIndex, dir], limit, empty, rowAttr, onRow }
  function mountTable(el, rows, cols, opts = {}) {
    if (!el) return;
    let [si, dir] = opts.sort || [-1, 1];
    let limit = opts.limit || 50;
    const key = (c) => c.sort || c.value || ((r) => "");
    const text = (html) => { const d = document.createElement("div"); d.innerHTML = html; return d.textContent.replace(/\s+/g, " ").trim(); };
    el._export = () => rows.map((r) => Object.fromEntries(cols.map((c, i) => [c.label || `Column ${i + 1}`, c.value ? c.value(r) : c.html ? text(c.html(r)) : ""])));
    const draw = () => {
      const list = si >= 0 ? [...rows].sort((a, b) => {
        const x = key(cols[si])(a), y = key(cols[si])(b);
        if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
        return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * dir;
      }) : rows;
      el.innerHTML = rows.length ? `<table class="t sortable"><thead><tr>${cols.map((c, i) => `<th class="${c.right ? "r" : ""}" data-i="${i}">${esc(c.label)}${i === si ? `<i class="ph-light ph-caret-${dir > 0 ? "up" : "down"}"></i>` : ""}</th>`).join("")}</tr></thead>
        <tbody>${list.slice(0, limit).map((r, i) => `<tr data-row="${rows.indexOf(r)}"${opts.onRow ? ` class="click"` : ""}${opts.rowAttr ? " " + opts.rowAttr(r) : ""}>${cols.map((c) => `<td class="${c.right ? "r" : ""}">${cell(c, r)}</td>`).join("")}</tr>`).join("")}</tbody></table>
        ${list.length > limit ? `<button class="btn more" type="button" data-more>Show ${Math.min(100, list.length - limit)} more${list.length - limit > 100 ? ` of ${(list.length - limit).toLocaleString()}` : ""}</button>` : ""}`
        : `<div class="d-sub" style="padding:8px">${esc(opts.empty || "Nothing to show")}</div>`;
    };
    el.onclick = (e) => {
      const th = e.target.closest("th[data-i]");
      if (th) { const i = +th.dataset.i; dir = i === si ? -dir : (cols[i].right ? -1 : 1); si = i; draw(); return; }
      if (e.target.closest("[data-more]")) { limit += 100; draw(); return; }
      const tr = e.target.closest("tr[data-row]");
      if (tr && opts.onRow && !e.target.closest("a")) opts.onRow(rows[+tr.dataset.row]);
    };
    draw();
  }

  // ---------- Measured charts ----------
  function placeholder(kind, spec, height) {
    const id = `ch${++nextId}`;
    specs.set(id, { kind, spec });
    return `<div class="chart measured" data-chart="${id}" style="min-height:${height + 20}px"></div>`;
  }

  // series: [{ name, color, points: [[x, y], ...], dash }]
  // opts: { height, fmtY, fmtX, zero (true: start y at 0, false: fit the data,
  // unset: fit when every value sits well above 0), band: [x0, x1] shaded,
  // unit ("$", "%" or "": axis ticks as $1.2M, 12%, 1.2k; picked from fmtY
  // when it's UI.kmoney or UI.knum), fmtAxis (tick labels, overrides unit),
  // yLabel (small note above the axis, like "per resident") }
  const lineChart = (series, opts = {}) => placeholder("line", { series, opts }, opts.height || 170);
  // rows: [{ x, parts: [n, ...] }], keys: [{ label, color }]; opts.share draws
  // 100% bars. Bars always start at 0. opts also take unit, fmtAxis, yLabel.
  const stackedBars = (rows, keys, opts = {}) => placeholder("stack", { rows, keys, opts }, opts.height || 170);
  // features: [{ name, geometry }], value(name) -> number or null,
  // color(value, name) -> css color, tip(name, value) -> text, sel (name to
  // outline), bounds ([west, south, east, north] to zoom in)
  const choropleth = (features, opts = {}) => placeholder("map", { features, opts }, opts.height || 300);

  // Fit the y axis to the data when every value is on one side of 0 and the
  // smallest is more than a third of the largest (otherwise 0 is close anyway)
  const fitsAxis = (ys) => {
    const lo = Math.min(...ys), hi = Math.max(...ys);
    if (lo >= 0) return lo > hi * 0.35;
    if (hi <= 0) return hi < lo * 0.35;
    return false;
  };

  // Round tick steps; whole-number data never gets fractional ticks
  const yTicks = (lo, hi, n = 4, whole = false) => {
    if (hi === lo) hi = lo + 1;
    const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw));
    let step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    if (whole) step = Math.max(1, Math.round(step));
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  };

  // Tick labels that are exact and short: one scale for the whole axis
  // ($0, $500k, $1M, $1.5M, never $1.0M next to $1.3M for 1.25M), only as many
  // decimals as the ticks need. unit is "$", "%" or "".
  function axisFormat(ticks, unit = "") {
    const top = Math.max(0, ...ticks.map((v) => Math.abs(v)));
    const [div, sfx] = top >= 1e9 ? [1e9, "B"] : top >= 1e6 ? [1e6, "M"] : top >= (unit === "$" ? 1e3 : 1e4) ? [1e3, "k"] : [1, ""];
    let dp = 0;
    while (dp < 3 && ticks.some((v) => Math.abs(+(v / div).toFixed(dp) - v / div) > 1e-9 * Math.max(1, Math.abs(v / div)))) dp++;
    return (v) => {
      const a = Math.abs(v) / div;
      // Trailing zeros go: $0.5M next to $0.25M, $0 rather than $0.00M
      const n = div === 1 && dp === 0 ? Math.round(a).toLocaleString("en-US") : String(+a.toFixed(dp));
      return `${v < 0 ? "-" : ""}${unit === "$" ? "$" : ""}${n}${a === 0 ? "" : sfx}${unit === "%" ? "%" : ""}`;
    };
  }
  // The tick formatter for a chart: fmtAxis, else unit, else a known
  // formatter's unit, else fmtY itself
  function tickFormat(ticks, opts, fmtY) {
    if (opts.fmtAxis) return opts.fmtAxis;
    const unit = opts.unit != null ? opts.unit : fmtY === UI.kmoney || fmtY === UI.money ? "$" : fmtY === UI.knum || fmtY === num ? "" : null;
    return unit != null ? axisFormat(ticks, unit) : fmtY;
  }
  // Left padding that fits the widest tick label (about 6px a character at 10px)
  const padFor = (labels) => Math.max(34, 10 + Math.max(0, ...labels.map((s) => String(s).length)) * 6);
  // Show every nth x label so labels never touch: width per label from the
  // longest one
  const labelEvery = (labels, width) => {
    const w = Math.max(30, 12 + Math.max(0, ...labels.map((s) => String(s).length)) * 6);
    return Math.max(1, Math.ceil(labels.length / Math.max(1, Math.floor(width / w))));
  };
  const yLabelHtml = (opts) => (opts.yLabel ? `<div class="axis-label">${esc(opts.yLabel)}</div>` : "");

  function drawLine(el, { series, opts }) {
    const W = Math.max(280, el.clientWidth - 28), H = opts.height || 170;
    const pad = { l: 52, r: 10, t: 10, b: 22 };
    const pts = series.flatMap((s) => s.points.filter((p) => p[1] != null));
    if (!pts.length) { el.innerHTML = `<div class="d-sub" style="padding:8px">No data</div>`; return; }
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    // A $5.6B to $6.1B budget drawn from $0 looks flat. Lines fit their axis
    // to the data unless the values already reach most of the way to 0.
    const fit = opts.zero === false || (opts.zero !== true && fitsAxis(ys));
    let y0 = fit ? Math.min(...ys) : Math.min(0, ...ys), y1 = Math.max(...ys);
    if (fit) { const m = (y1 - y0) * 0.12 || Math.abs(y1) * 0.05 || 1; y0 -= m; y1 += m; if (Math.min(...ys) >= 0) y0 = Math.max(0, y0); }
    const ticks = yTicks(y0, y1, 4, ys.every((v) => Number.isInteger(v)));
    // The axis runs from a gridline to a gridline, so the top and bottom of
    // the plot are labeled round numbers
    const tstep = ticks.length > 1 ? ticks[1] - ticks[0] : 0;
    if (tstep && ticks[0] > y0 + 1e-9) ticks.unshift(+(ticks[0] - tstep).toFixed(10));
    if (tstep && ticks[ticks.length - 1] < y1 - 1e-9) ticks.push(+(ticks[ticks.length - 1] + tstep).toFixed(10));
    y0 = Math.min(y0, ticks[0]); y1 = Math.max(y1, ticks[ticks.length - 1]);
    const fmtY = opts.fmtY || num, fmtX = opts.fmtX || String;
    const fmtT = tickFormat(ticks, opts, fmtY);
    pad.l = padFor(ticks.map(fmtT));
    const X = (v) => pad.l + (x1 === x0 ? (W - pad.l - pad.r) / 2 : ((v - x0) / (x1 - x0)) * (W - pad.l - pad.r));
    const Y = (v) => H - pad.b - ((v - y0) / (y1 - y0 || 1)) * (H - pad.t - pad.b);
    const allX = [...new Set(xs)].sort((a, b) => a - b);
    const every = labelEvery(allX.map(fmtX), W - pad.l - pad.r);
    const paths = series.map((s) => {
      const p = s.points.filter((q) => q[1] != null).sort((a, b) => a[0] - b[0]);
      if (!p.length) return "";
      const d = p.map((q, i) => `${i ? "L" : "M"}${X(q[0]).toFixed(1)},${Y(q[1]).toFixed(1)}`).join("");
      const area = opts.area && series.length === 1 ? `<path d="${d}L${X(p[p.length - 1][0])},${Y(Math.max(y0, 0))}L${X(p[0][0])},${Y(Math.max(y0, 0))}Z" style="fill:${s.color};opacity:0.12"/>` : "";
      return `${area}<path d="${d}" fill="none" style="stroke:${s.color};stroke-width:2;${s.dash ? "stroke-dasharray:4 4;" : ""}" stroke-linejoin="round" stroke-linecap="round"/>
        ${p.length <= 40 ? p.map((q) => `<circle cx="${X(q[0])}" cy="${Y(q[1])}" r="2.6" style="fill:${s.color}"/>`).join("") : ""}`;
    }).join("");
    // One hover column per x, listing every series
    const step = allX.length > 1 ? (X(allX[1]) - X(allX[0])) : W;
    const hits = allX.map((x) => {
      const lines = series.map((s) => { const p = s.points.find((q) => q[0] === x); return p && p[1] != null ? `${s.name}: ${fmtY(p[1])}` : null; }).filter(Boolean);
      return `<rect class="hit" x="${X(x) - step / 2}" y="${pad.t}" width="${step}" height="${H - pad.t - pad.b}" data-tip="${esc(`${fmtX(x)}. ${lines.join(", ")}`)}"/>`;
    }).join("");
    const band = opts.band ? `<rect x="${X(opts.band[0])}" y="${pad.t}" width="${Math.max(0, X(opts.band[1]) - X(opts.band[0]))}" height="${H - pad.t - pad.b}" style="fill:var(--tint)"/>` : "";
    el.innerHTML = `${yLabelHtml(opts)}<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${band}
      ${ticks.map((v) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${pad.l - 6}" y="${Y(v) + 3}" text-anchor="end">${esc(fmtT(v))}</text>`).join("")}
      ${allX.map((x, i) => i % every === 0 ? `<text class="axis" x="${X(x)}" y="${H - 6}" text-anchor="middle">${esc(fmtX(x))}</text>` : "").join("")}
      ${paths}${hits}</svg>
      ${series.length > 1 || opts.legend ? `<div class="legend">${series.map((s) => `<span style="--c:${s.color}">${esc(s.name)}</span>`).join("")}</div>` : ""}`;
  }

  function drawStack(el, { rows, keys, opts }) {
    const W = Math.max(280, el.clientWidth - 28), H = opts.height || 170;
    const pad = { l: 52, r: 6, t: 8, b: 22 };
    if (!rows.length) { el.innerHTML = `<div class="d-sub" style="padding:8px">No data</div>`; return; }
    const tot = (r) => r.parts.reduce((a, b) => a + (b || 0), 0);
    const max = opts.share ? 100 : Math.max(1e-9, ...rows.map(tot));
    const ticks = opts.share ? yTicks(0, 100) : yTicks(0, max, 4, rows.every((r) => r.parts.every((v) => v == null || Number.isInteger(v))));
    // The axis tops out at the first tick at or above the tallest bar (160 seats
    // on 0/50/100/150 ticks gets a 200 line), so no bar runs past the chart
    if (!opts.share && ticks.length > 1 && ticks[ticks.length - 1] < max - 1e-9) ticks.push(+(ticks[ticks.length - 1] + (ticks[1] - ticks[0])).toFixed(10));
    const top = opts.share ? 100 : ticks[ticks.length - 1];
    const Y = (v) => H - pad.b - (v / top) * (H - pad.t - pad.b);
    const fmtY = opts.share ? (v) => `${Math.round(v)}%` : (opts.fmtY || num);
    const fmtT = opts.share ? fmtY : tickFormat(ticks, opts, fmtY);
    pad.l = padFor(ticks.map(fmtT));
    const step = (W - pad.l - pad.r) / rows.length, bw = Math.max(3, Math.min(34, step * 0.7));
    const fmtX = opts.fmtX || String;
    const every = labelEvery(rows.map((r) => fmtX(r.x)), W - pad.l - pad.r);
    const bars = rows.map((r, i) => {
      const t = tot(r) || 1;
      let acc = 0;
      const x = pad.l + i * step + (step - bw) / 2;
      const segs = r.parts.map((v, k) => {
        const val = opts.share ? ((v || 0) / t) * 100 : (v || 0);
        const y1 = Y(acc), y2 = Y(acc + val); acc += val;
        return val > 0 ? `<rect x="${x}" y="${y2}" width="${bw}" height="${Math.max(0, y1 - y2)}" style="fill:${keys[k].color}"/>` : "";
      }).join("");
      const tipText = `${opts.fmtX ? opts.fmtX(r.x) : r.x}. ${keys.map((k, j) => `${k.label}: ${(opts.fmtTip || opts.fmtY || num)(r.parts[j] || 0)}`).join(", ")}`;
      return `<g data-tip="${esc(tipText)}"><rect class="hit" x="${pad.l + i * step}" y="${pad.t}" width="${step}" height="${H - pad.t - pad.b}"/>${segs}
        ${i % every === 0 ? `<text class="axis" x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(opts.fmtX ? opts.fmtX(r.x) : r.x)}</text>` : ""}</g>`;
    }).join("");
    el.innerHTML = `${yLabelHtml(opts)}<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${ticks.map((v) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${pad.l - 6}" y="${Y(v) + 3}" text-anchor="end">${esc(fmtT(v))}</text>`).join("")}
      ${bars}</svg>${keys.length > 1 || opts.legend ? `<div class="legend">${keys.map((k) => `<span style="--c:${k.color}">${esc(k.label)}</span>`).join("")}</div>` : ""}`;
  }

  // GeoJSON polygons in an equirectangular projection scaled for latitude
  function drawMap(el, { features, opts }) {
    const W = Math.max(280, el.clientWidth - 28);
    const rings = (g) => (g.type === "Polygon" ? g.coordinates : g.type === "MultiPolygon" ? g.coordinates.flat() : []);
    let shapes = features.map((f) => ({ ...f, g: typeof f.geometry === "string" ? JSON.parse(f.geometry) : f.geometry })).filter((f) => f.g);
    // opts.bounds [west, south, east, north] zooms in: keep shapes that touch the box
    const B = opts.bounds;
    if (B) shapes = shapes.filter((f) => rings(f.g).some((r) => r.some(([x, y]) => x >= B[0] && x <= B[2] && y >= B[1] && y <= B[3])));
    if (!shapes.length) { el.innerHTML = `<div class="d-sub" style="padding:8px">No map shapes</div>`; return; }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    if (B) [minX, minY, maxX, maxY] = B;
    else for (const f of shapes) for (const r of rings(f.g)) for (const [x, y] of r) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    const k = Math.cos(((minY + maxY) / 2) * Math.PI / 180);
    const sx = W / ((maxX - minX) * k || 1);
    const H = Math.min(opts.maxHeight || 520, Math.round((maxY - minY) * sx) + 4);
    const s = Math.min(sx, (H - 4) / (maxY - minY || 1));
    const ox = (W - (maxX - minX) * k * s) / 2;
    const P = ([x, y]) => `${(ox + (x - minX) * k * s).toFixed(1)},${(2 + (maxY - y) * s).toFixed(1)}`;
    const paths = shapes.map((f) => {
      const v = opts.value ? opts.value(f.name) : null;
      const fill = opts.color ? opts.color(v, f.name) : "var(--tint)";
      const d = rings(f.g).map((r) => `M${r.map(P).join("L")}Z`).join("");
      const t = opts.tip ? opts.tip(f.name, v) : f.name;
      const on = opts.sel != null && String(opts.sel) === String(f.name);
      return `<path d="${d}" style="fill:${fill || "var(--tint)"}" class="shape${opts.onClick ? " pick" : ""}${on ? " sel" : ""}" data-name="${esc(f.name)}" data-tip="${esc(t)}"/>`;
    });
    // The selected shape goes last so its outline sits on top
    const order = shapes.map((f, i) => [opts.sel != null && String(opts.sel) === String(f.name), i]).sort((a, b) => a[0] - b[0]).map(([, i]) => paths[i]).join("");
    el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="map${B ? " zoomed" : ""}">${B ? `<clipPath id="${el.dataset.chart}-clip"><rect width="${W}" height="${H}"/></clipPath><g clip-path="url(#${el.dataset.chart}-clip)">${order}</g>` : order}</svg>${opts.legend ? `<div class="legend">${opts.legend}</div>` : ""}`;
    if (opts.onClick) el.onclick = (e) => { const p = e.target.closest("path[data-name]"); if (p) opts.onClick(p.dataset.name); };
  }

  // Sequential color from faint to the accent bar color; t in [0, 1]
  const ramp = (t, base = "var(--bar)") => (t == null || Number.isNaN(t) ? "var(--tint)" : `color-mix(in srgb, ${base} ${Math.round(12 + Math.max(0, Math.min(1, t)) * 88)}%, var(--card-solid))`);

  // A key for a map colored by rank: the faint end is the lowest town, the
  // middle the median, the dark end the highest
  const scaleLegend = (lo, mid, hi, fmt = num, base = "var(--bar)") =>
    `<span class="scale"><span>${esc(fmt(lo))}</span><i style="background:linear-gradient(to right, ${ramp(0, base)}, ${ramp(0.5, base)}, ${ramp(1, base)})"></i><span>${esc(fmt(hi))}</span></span>${mid != null ? `<span class="hint">median ${esc(fmt(mid))}</span>` : ""}`;

  const DRAW = { line: drawLine, stack: drawStack, map: drawMap };
  function draw(el) {
    const s = specs.get(el.dataset.chart);
    if (!s) return;
    try { DRAW[s.kind](el, s.spec); } catch (err) { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    el.style.minHeight = "";
    el.dataset.drawn = String(el.clientWidth);
  }
  // Draw placeholders as they appear; forget specs whose element is gone
  const mountAll = (root = document) => root.querySelectorAll(".measured[data-chart]").forEach((el) => { if (!el.dataset.drawn) draw(el); });
  new MutationObserver(() => {
    mountAll();
    for (const id of specs.keys()) if (!document.querySelector(`[data-chart="${id}"]`)) specs.delete(id);
  }).observe(document.documentElement, { childList: true, subtree: true });
  let rt;
  addEventListener("resize", () => {
    clearTimeout(rt);
    rt = setTimeout(() => document.querySelectorAll(".measured[data-chart]").forEach((el) => { if (el.dataset.drawn !== String(el.clientWidth)) draw(el); }), 120);
  });

  // Party colors used across tabs
  const PARTY = { D: "var(--dem)", R: "var(--rep)", I: "var(--ind)" };

  window.Charts = { metrics, barList, table, mountTable, lineChart, stackedBars, choropleth, ramp, PARTY, yTicks, fitsAxis, axisFormat, labelEvery, scaleLegend };
})();
