// Small shared helpers for Public Data tabs: formatting, escaping, controls.
// Everything hangs off window.UI so tab scripts can use it without imports.
"use strict";

(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const fdate = (iso) => {
    if (!iso) return "";
    const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
    return m ? `${MON[m - 1]} ${d}, ${y}` : String(iso);
  };
  const num = (n, digits = 0) => (n == null || Number.isNaN(+n) ? "" : (+n).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits }));
  const money = (n) => (n == null ? "" : (n < 0 ? "-$" : "$") + Math.abs(Math.round(n)).toLocaleString());
  // $1.2B, $34.5M, $12k, $950
  const kmoney = (n) => {
    if (n == null) return "";
    const a = Math.abs(n), s = n < 0 ? "-" : "";
    return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`
      : a >= 1e3 ? `${s}$${Math.round(a / 1e3)}k` : `${s}$${Math.round(a)}`;
  };
  // Short money for context lines: $498, $7.4k, $48k, $4.2M, $42M
  const smoney = (n) => {
    if (n == null) return "";
    const a = Math.abs(n), s = n < 0 ? "-" : "";
    const one = (v, u) => `${s}$${v >= 10 ? Math.round(v) : +v.toFixed(1)}${u}`;
    return a >= 1e9 ? one(a / 1e9, "B") : a >= 1e6 ? one(a / 1e6, "M") : a >= 1e3 ? one(a / 1e3, "k") : `${s}$${Math.round(a)}`;
  };
  const knum = (n) => (n == null ? "" : Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e4 ? `${Math.round(n / 1e3)}k` : num(n));
  const pct = (n, digits = 1) => (n == null || Number.isNaN(+n) ? "" : `${(+n).toFixed(digits)}%`);
  // 1st, 2nd, 3rd, 11th, 22nd
  const ordinal = (n) => {
    if (n == null) return "";
    const v = Math.round(n), t = v % 100;
    return `${v}${t >= 11 && t <= 13 ? "th" : ["th", "st", "nd", "rd"][v % 10] || "th"}`;
  };
  // Context for a number, from the worker's context.describe():
  // { value, median, pct, n, peerMedian, peerN }. Returns { line, tip }: a
  // short muted line (fmt is compact, like kmoney) and a full sentence for
  // the hover tip (full is the exact formatter, like money).
  // where: "towns" or "districts"; scope: "state", or a chamber like "House"
  // The line is two short lines: the percentile, then the medians ("median"
  // alone means the state's; the tip says so).
  function context(c, fmt, { full = fmt, where = "towns", scope = "state", peers = "peer towns" } = {}) {
    if (!c || c.median == null) return null;
    const Scope = scope.replace(/^./, (x) => x.toUpperCase());
    const meds = [`${scope === "state" ? "Median" : `${Scope} median`} ${fmt(c.median)}`, c.peerMedian != null ? `peers ${fmt(c.peerMedian)}` : null].filter(Boolean).join(", ");
    const line = [c.pct != null ? `${ordinal(c.pct)} percentile` : null, meds].filter(Boolean).join("\n");
    const tip = [c.pct != null ? `Higher than ${c.pct}% of ${c.n.toLocaleString()} ${where}.` : null,
      `${Scope} median ${full(c.median)}.`,
      c.peerMedian != null ? `Median of ${c.peerN} ${peers}: ${full(c.peerMedian)}.` : null].filter(Boolean).join(" ");
    return { line, tip };
  }
  const partyCode = (p) => (/^Dem/i.test(p || "") ? "D" : /^Rep/i.test(p || "") ? "R" : "I");
  const partyDot = (p) => `<span class="party ${partyCode(p)}" title="${esc(p || "No party")}"></span>`;
  const loading = (msg = "Loading") => `<div class="loading"><span class="spin"></span>${esc(msg)}</div>`;
  const error = (err) => `<div class="err">${esc(err && err.message ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : err)}</div>`;
  const debounce = (fn, ms = 220) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // A titled block. right is optional text or html on the title line.
  const section = (title, body, { right = "", id = "", cls = "" } = {}) =>
    `<section class="sec ${cls}"${id ? ` id="${id}"` : ""}><h3>${esc(title)}${right ? `<span class="hint">${right}</span>` : ""}</h3>${body}</section>`;

  // <select> from [[value, label], ...]
  const select = (id, options, value) => `<select id="${id}">${options.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(value) ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;

  // Segmented buttons from [[value, label], ...]
  const seg = (id, options, value) => `<div class="seg" id="${id}">${options.map(([v, l]) => `<button type="button" data-v="${esc(v)}" class="${String(v) === String(value) ? "on" : ""}">${esc(l)}</button>`).join("")}</div>`;
  function wireSeg(root, id, onChange) {
    const el = $(`#${id}`, root);
    if (!el) return;
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-v]");
      if (!b) return;
      $$("button", el).forEach((x) => x.classList.toggle("on", x === b));
      onChange(b.dataset.v);
    });
  }

  // A search box with a dropdown of matches. options are [[value, label, sub]].
  // Calls onPick(value) when one is chosen.
  function searchPick(root, id, { placeholder = "Search", options, value, onPick }) {
    const el = $(`#${id}`, root);
    if (!el) return;
    const label = (v) => (options.find((o) => String(o[0]) === String(v)) || [])[1] || "";
    el.innerHTML = `<label class="field"><i class="ph-light ph-magnifying-glass"></i><input placeholder="${esc(placeholder)}" value="${esc(label(value))}" spellcheck="false" autocomplete="off"></label><div class="sp-pop" hidden></div>`;
    el.classList.add("sp");
    const input = $("input", el), pop = $(".sp-pop", el);
    let sel = 0, hits = [];
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      hits = options.filter(([, l]) => !q || l.toLowerCase().includes(q)).slice(0, 40);
      sel = Math.min(sel, Math.max(0, hits.length - 1));
      pop.innerHTML = hits.map(([v, l, sub], i) => `<button type="button" data-v="${esc(v)}" class="${i === sel ? "sel" : ""}"><span>${esc(l)}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ""}</button>`).join("") || `<div class="empty">No matches</div>`;
      pop.hidden = false;
    };
    const pick = (v) => { input.value = label(v); pop.hidden = true; input.blur(); onPick(v); };
    input.addEventListener("focus", () => { input.select(); draw(); });
    input.addEventListener("input", () => { sel = 0; draw(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { sel = Math.min(sel + 1, hits.length - 1); draw(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
      else if (e.key === "Enter" && hits[sel]) { pick(hits[sel][0]); }
      else if (e.key === "Escape") { pop.hidden = true; input.blur(); }
    });
    pop.addEventListener("mousedown", (e) => { const b = e.target.closest("button[data-v]"); if (b) { e.preventDefault(); pick(b.dataset.v); } });
    input.addEventListener("blur", () => setTimeout(() => { pop.hidden = true; input.value = label(value) || input.value; }, 120));
    return { set(v) { value = v; input.value = label(v); } };
  }

  // Hover tips: any element with data-tip shows it near the cursor
  const tip = () => $("#tip");
  document.addEventListener("mousemove", (e) => {
    const t = tip();
    if (!t) return;
    const el = e.target.closest && e.target.closest("[data-tip]");
    if (!el) { t.hidden = true; return; }
    t.textContent = el.dataset.tip;
    t.hidden = false;
    const w = t.offsetWidth;
    t.style.left = `${Math.min(e.clientX + 12, innerWidth - w - 8)}px`;
    t.style.top = `${e.clientY - 34}px`;
  });

  // Links to the web open in the browser
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-href]");
    if (a) { e.preventDefault(); window.atlasHost.external(a.dataset.href); }
  });
  const link = (url, text) => (url ? `<a data-href="${esc(url)}" title="${esc(url)}">${esc(text)}</a>` : esc(text));

  window.UI = {
    $, $$, esc, fdate, num, money, kmoney, smoney, knum, pct, ordinal, context, partyCode, partyDot, loading, error, debounce,
    section, select, seg, wireSeg, searchPick, link, MON,
  };
})();
