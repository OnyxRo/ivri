// Public data tabs inside the Beacon Hill Data window (what used to be the
// separate Public Data app). Tab scripts in public/tabs/ call
// Atlas.register({ id, label, icon, order, needs, render(el, api) }). This
// shell adds their buttons to the window's tab bar after the Legislature
// tabs, shows #board instead of the bills split while one is open, and
// renders a tab the first time it is opened (later visits keep its state).
"use strict";

(() => {
  const host = window.atlasHost;
  const { $, esc, loading, error } = window.UI;
  const tabs = [];
  const panes = new Map();
  // Opening a tab at something (a town, your district's local aid): params
  // wait in pending until the tab has rendered, then go to its onGo handler
  const pending = new Map(), goTo = new Map();
  let info = { present: [], missing: [] };
  let current = null;
  const board = $("#board");
  const split = document.querySelector("main.split");

  const remember = (k, v) => { try { localStorage.setItem(`atlas.${k}`, JSON.stringify(v)); } catch {} };
  const recall = (k, d) => { try { const v = localStorage.getItem(`atlas.${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } };

  function apiFor(tab) {
    return {
      // Run one of this tab's queries (public/tabs/<id>.queries.js)
      q: (name, args) => host.q(`${tab.id}.${name}`, args),
      // Run another tab's query, for sharing lookups between tabs
      qOther: (method, args) => host.q(method, args),
      has: (db) => info.present.includes(db),
      info: () => info,
      // Per-tab saved state (survives restarts, per viewer)
      save: (key, value) => remember(`${tab.id}.${key}`, value),
      load: (key, fallback) => recall(`${tab.id}.${key}`, fallback),
      go: (id, params) => show(id, params),
      // A tab opened at something: render() reads takeGo() for the first
      // visit, and onGo(fn) hears later ones
      takeGo: () => { const p = pending.get(tab.id) || null; pending.delete(tab.id); return p; },
      onGo: (fn) => goTo.set(tab.id, fn),
      // Your rep's and senator's districts and towns (mine.js), or nulls
      myDistricts: () => (window.myDistricts ? window.myDistricts() : Promise.resolve({ house: null, senate: null })),
      UI: window.UI,
      Charts: window.Charts,
    };
  }

  function register(tab) {
    if (!tab || !tab.id || tabs.some((t) => t.id === tab.id)) return;
    tabs.push(tab);
  }

  // The group label and one button per tab, appended to Beacon's tab bar
  function drawNav() {
    tabs.sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
    document.querySelectorAll("#tabs .pd").forEach((el) => el.remove());
    const nav = $("#tabs");
    const missing = info.missing && info.missing.length ? ` title="Not loaded: ${esc(info.missing.join(", "))}"` : "";
    nav.insertAdjacentHTML("beforeend", `<span class="tab-break pd"></span><span class="tab-group pd"${missing}>Public data</span>` + tabs.map((t) => {
      const gone = (t.needs || []).filter((n) => !info.present.includes(n));
      return `<button class="pd${t.id === current ? " on" : ""}" data-ptab="${esc(t.id)}"${gone.length ? ` title="Not loaded yet: ${esc(gone.join(", "))}"` : ""}><i class="ph-light ph-${esc(t.icon || "chart-bar")}"></i>${esc(t.label)}</button>`;
    }).join(""));
  }

  // Leaving for a Legislature tab (beacon.js calls this from showTab)
  function leave() {
    current = null;
    board.hidden = true;
    split.hidden = false;
    document.querySelectorAll("#tabs [data-ptab]").forEach((b) => b.classList.remove("on"));
    remember("tab", null);
  }

  async function show(id, params) {
    const tab = tabs.find((t) => t.id === id) || tabs[0];
    if (!tab) return;
    if (params) {
      if (panes.has(tab.id) && goTo.has(tab.id)) setTimeout(() => goTo.get(tab.id)(params), 0);
      else pending.set(tab.id, params);
    }
    current = tab.id;
    remember("tab", current);
    split.hidden = true;
    board.hidden = false;
    document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.ptab === tab.id));
    for (const [tid, el] of panes) el.hidden = tid !== tab.id;
    if (panes.has(tab.id)) return;
    const el = document.createElement("div");
    el.className = "tabpane";
    el.dataset.tab = tab.id;
    board.appendChild(el);
    panes.set(tab.id, el);
    const gone = (tab.needs || []).filter((n) => !info.present.includes(n));
    if (gone.length) {
      el.innerHTML = `<div class="blank"><div><i class="ph-light ph-database"></i>${esc(tab.label)} hasn't been downloaded on this computer yet.<div class="d-sub">It needs ${esc(gone.join(", "))}.db. Ask the Ivri assistant to download it.</div></div></div>`;
      return;
    }
    el.innerHTML = loading();
    try { await tab.render(el, apiFor(tab)); } catch (err) { el.innerHTML = error(err); }
  }

  const loadScript = (src) => new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = src; s.onload = resolve; s.onerror = resolve;
    document.body.appendChild(s);
  });

  async function boot() {
    try { info = await host.info(); } catch (err) { info = { present: [], missing: [], error: err.message }; }
    const files = await host.tabs();
    for (const f of files) await loadScript(`public/tabs/${f}`);
    drawNav();
    $("#tabs").addEventListener("click", (e) => { const b = e.target.closest("button[data-ptab]"); if (b) show(b.dataset.ptab); });
    // ?tab=<public tab id> opens straight to it, otherwise the last one you had open
    const want = new URLSearchParams(location.search).get("tab") || recall("tab", null);
    if (want && tabs.some((t) => t.id === want)) show(want);
  }

  // Atlas.show(id, params) opens a tab, at params when given ({ town } for
  // Town finance, { view: "aid", towns } for the state budget)
  window.Atlas = { register, show, leave, current: () => current };
  boot();
})();
