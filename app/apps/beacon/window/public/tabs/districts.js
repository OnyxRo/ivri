// District map: click a House, Senate or Congressional district for its member
// and stats. Below the map, an explorer: type policy terms, color the map by
// how much each member files on them.
"use strict";

(() => {
  const { $, esc, num, knum, money, pct, partyDot, loading, error, section, select, seg, wireSeg, link } = window.UI;
  const C = window.Charts;
  const PC = C.PARTY;
  const CLUSTER = (i) => (i < 0 ? "var(--tint)" : `var(--k${i % 8})`);
  const BOSTON = [-71.32, 42.2, -70.92, 42.47];
  const ORD = (n) => `${n}${["th", "st", "nd", "rd"][(n % 100 - 20) % 10] || ["th", "st", "nd", "rd"][n % 100] || "th"}`;
  const COLORS = [
    ["party", "Party and margin"], ["term", "Policy term"], ["margin", "Close races"],
    ["filed", "Bills filed"], ["raised", "Money raised"], ["density", "People per sq mile"], ["pop", "Population"],
  ];

  // "Label: a, b" or "a, b" (label is the first phrase) or one phrase
  function parseTerm(text) {
    const t = String(text || "").trim();
    if (!t) return null;
    const m = t.match(/^([^:]{1,40}):\s*(.+)$/);
    const phrases = (m ? m[2] : t).split(/[,;]/).map((s) => s.trim()).filter(Boolean);
    if (!phrases.length) return null;
    const label = (m ? m[1] : phrases[0]).trim();
    return { label: label.charAt(0).toUpperCase() + label.slice(1), terms: phrases };
  }

  async function render(el, api) {
    const [defaults, mine] = await Promise.all([api.q("defaults"), api.myDistricts()]);
    const S = Object.assign({ chamber: "house", color: "party", term: 0, per: "focus", k: 5, view: "state", sel: null, cluster: null },
      api.load("state", {}));
    // "Per 100 filed" divided by every bill, not bills filed; Focus replaces it
    if (S.per !== "count") S.per = "focus";
    const avgLabel = () => `Focus (vs. ${S.chamber === "senate" ? "Senate" : "House"} average)`;
    // Your member's district opens first: the senator's when the map was last
    // on the Senate, otherwise the rep's
    const mineKey = (ch) => (ch === "house" ? mine.house?.key : ch === "senate" ? mine.senate?.key : null) || null;
    if (mine.house || mine.senate) {
      if (S.chamber === "congress" || !mineKey(S.chamber)) S.chamber = mine.house ? "house" : "senate";
      S.sel = mineKey(S.chamber);
    }
    let terms = api.load("terms", null) || defaults;
    const save = () => api.save("state", { chamber: S.chamber, color: S.color, term: S.term, per: S.per, k: S.k, view: S.view });
    let M = null, X = null; // map data, explore data

    el.innerHTML = `
      <div class="controls">
        ${seg("dm-ch", [["house", "House"], ["senate", "Senate"], ["congress", "Congress"]], S.chamber)}
        <span class="label">Color by</span><span id="dm-colorbox"></span>
        <span id="dm-termbox"></span>
        ${seg("dm-view", [["state", "Whole state"], ["boston", "Greater Boston"]], S.view)}
        ${mine.house || mine.senate ? `<button class="btn" type="button" id="dm-mine" title="Go back to your member's district"><i class="ph-light ph-star"></i>Your district</button>` : ""}
        <span class="spacer"></span><span class="label" id="dm-note"></span>
      </div>
      <div id="dm-explore"></div>
      <div class="dm-grid">
        <div id="dm-mapbox">${loading("Loading districts")}</div>
        <div id="dm-detail" class="dm-detail"></div>
      </div>
      <div id="dm-below"></div>`;

    wireSeg(el, "dm-ch", (v) => { S.chamber = v; S.sel = mineKey(v); S.cluster = null; save(); load(); });
    $("#dm-mine", el)?.addEventListener("click", () => {
      const ch = mineKey(S.chamber) ? S.chamber : mine.house ? "house" : "senate";
      S.sel = mineKey(ch);
      if (ch !== S.chamber) {
        S.chamber = ch; S.cluster = null; save();
        el.querySelectorAll("#dm-ch button").forEach((b) => b.classList.toggle("on", b.dataset.v === ch));
        load();
      } else { drawMap(); drawDetail(); }
    });
    wireSeg(el, "dm-view", (v) => { S.view = v; save(); drawMap(); });

    async function load() {
      $("#dm-mapbox", el).innerHTML = loading("Loading districts");
      $("#dm-detail", el).innerHTML = "";
      $("#dm-below", el).innerHTML = "";
      try {
        M = await api.q("map", { chamber: S.chamber });
        X = M.hasBills ? await api.q("explore", { chamber: S.chamber, terms, k: S.k }) : null;
        if (S.color === "cluster" || (!M.hasBills && ["term", "filed", "raised"].includes(S.color))) S.color = "party";
        if (S.term >= terms.length) S.term = 0;
        drawAll();
      } catch (err) { $("#dm-mapbox", el).innerHTML = error(err); }
    }

    async function reexplore() {
      api.save("terms", terms);
      if (!M || !M.hasBills) return;
      $("#dm-below", el).innerHTML = loading("Matching bills");
      try {
        X = await api.q("explore", { chamber: S.chamber, terms, k: S.k });
        if (S.term >= terms.length) S.term = Math.max(0, terms.length - 1);
        S.cluster = null;
        drawAll();
        if (S.sel) drawDetail();
      } catch (err) { $("#dm-below", el).innerHTML = error(err); }
    }

    const byKey = () => new Map(M.districts.map((r) => [r.key, r]));
    const exByKey = () => new Map((X?.members || []).map((m) => [m.key, m]));

    // The value each district gets under the current color mode
    function metric() {
      const ex = exByKey();
      const t = S.term;
      switch (S.color) {
        case "term": return (r) => {
          const m = ex.get(r.key); if (!m) return null;
          return S.per === "focus" ? (m.focus?.[t] ?? null) : (m.raw?.[t] ?? m.counts[t]);
        };
        case "cluster": return (r) => ex.get(r.key)?.cluster ?? -1;
        case "margin": return (r) => r.margin;
        case "filed": return (r) => r.filed;
        case "raised": return (r) => r.raised;
        case "density": return (r) => r.density;
        case "pop": return (r) => r.pop;
        default: return (r) => r.margin;
      }
    }
    const fmtMetric = (v) => {
      if (v == null) return "no data";
      switch (S.color) {
        case "term": return S.per === "focus" ? `${v.toFixed(1)}x` : `${num(v)} ${v === 1 ? "bill" : "bills"}`;
        case "margin": case "party": return v >= 100 ? "unopposed" : `won by ${v.toFixed(1)} pts`;
        case "filed": return `${num(v)} bills filed`;
        case "raised": return `${money(v)} raised`;
        case "density": return `${num(v)} per sq mile`;
        case "pop": return `${num(v)} people`;
        default: return String(v);
      }
    };

    function drawAll() {
      const colorOpts = COLORS.filter(([v]) => M.hasBills || !["cluster", "term", "filed", "raised"].includes(v));
      $("#dm-colorbox", el).innerHTML = select("dm-color", colorOpts, S.color);
      $("#dm-color", el).addEventListener("change", (e) => { S.color = e.target.value; S.cluster = null; save(); drawAll(); });
      $("#dm-termbox", el).innerHTML = S.color === "term" && X
        ? `${select("dm-term", terms.map((t, i) => [i, t.label]), S.term)} ${seg("dm-per", [["focus", avgLabel()], ["count", "Bills"]], S.per)}`
        : S.color === "cluster" && X ? select("dm-k", [2, 3, 4, 5, 6, 7, 8].map((k) => [k, `${k} clusters`]), S.k) : "";
      $("#dm-term", el)?.addEventListener("change", (e) => { S.term = +e.target.value; save(); drawAll(); });
      wireSeg(el, "dm-per", (v) => { S.per = v; save(); drawAll(); });
      $("#dm-k", el)?.addEventListener("change", (e) => { S.k = +e.target.value; save(); reexplore(); });
      $("#dm-note", el).textContent = `${num(M.districts.length)} districts${M.electionYear ? `. Margins from ${M.electionYear}` : ""}`;
      drawExplore();
      drawMap();
      drawBelow();
      drawDetail();
    }

    // ---------- Term bar ----------
    function drawExplore() {
      const box = $("#dm-explore", el);
      if (!X) { box.innerHTML = M.hasBills ? "" : `<div class="note"><i class="ph-light ph-info"></i>Policy terms, clusters, bills and money cover the State House and Senate. Congress shows party, margins and population.</div>`; return; }
      box.innerHTML = `
        <div class="dm-terms">
          <label class="field grow"><i class="ph-light ph-magnifying-glass"></i><input id="dm-add" placeholder="Add a policy term, like biosecurity, or Label: phrase, phrase" autocomplete="off"></label>
          <button class="btn" type="button" id="dm-reset" title="Go back to the starting term list"><i class="ph-light ph-arrow-counter-clockwise"></i>Reset terms</button>
        </div>
        <div class="chips dm-chips">${X.terms.map((t, i) => `
          <span class="chip${S.color === "term" && S.term === i ? " on" : ""}" data-tip="${esc(`${t.terms.join(", ")}. ${num(t.bills)} bills match, ${num(t.chamberBills)} with a ${M.label} sponsor`)}">
            <button type="button" data-term="${i}">${esc(t.label)}</button><span class="sub">${knum(t.chamberBills)}</span>
            <button type="button" data-drop="${i}" aria-label="Remove ${esc(t.label)}"><i class="ph-light ph-x"></i></button>
          </span>`).join("")}</div>`;
      const input = $("#dm-add", box);
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        const t = parseTerm(input.value);
        if (!t) return;
        const at = terms.findIndex((x) => x.label.toLowerCase() === t.label.toLowerCase());
        if (at >= 0) terms[at] = t; else terms = [...terms, t];
        S.term = at >= 0 ? at : terms.length - 1;
        S.color = "term"; save();
        reexplore();
      });
      $("#dm-reset", box).addEventListener("click", () => { terms = defaults; S.term = 0; reexplore(); });
      box.querySelector(".dm-chips").addEventListener("click", (e) => {
        const d = e.target.closest("[data-drop]");
        if (d) { terms = terms.filter((_, i) => i !== +d.dataset.drop); reexplore(); return; }
        const b = e.target.closest("[data-term]");
        if (b) { S.term = +b.dataset.term; S.color = "term"; save(); drawAll(); }
      });
    }

    // ---------- Map ----------
    function drawMap() {
      if (!M) return;
      const rows = byKey(), val = metric();
      const vals = M.districts.map(val).filter((v) => v != null && v >= 0);
      const sorted = [...vals].sort((a, b) => a - b);
      // Robust top so one outlier doesn't wash everything out
      const hi = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] || sorted[sorted.length - 1] : 1;
      const lo = sorted[0] ?? 0;
      const logScale = ["raised", "density", "pop"].includes(S.color);
      const tOf = (v) => {
        if (v == null) return null;
        if (logScale) return v > 0 && hi > 0 ? Math.log1p(v) / Math.log1p(hi) : 0;
        return hi > lo ? (v - lo) / (hi - lo) : v > 0 ? 1 : 0;
      };
      const inCluster = (key) => S.cluster == null || exByKey().get(key)?.cluster === S.cluster;
      const color = (v, key) => {
        const r = rows.get(key);
        if (!r || r.vacant) return "var(--tint)";
        if (!inCluster(key)) return "var(--tint)";
        if (S.color === "party") return C.ramp(r.margin == null ? 0.6 : 0.3 + 0.7 * Math.min(1, r.margin / 40), PC[r.party] || "var(--ind)");
        if (S.color === "cluster") return CLUSTER(v);
        if (S.color === "margin") return v == null ? "var(--tint)" : v >= 100 ? "var(--tint)" : C.ramp(1 - Math.min(1, v / 30), "var(--now)");
        return C.ramp(tOf(v), S.color === "term" ? "var(--accent)" : "var(--bar)");
      };
      const tip = (key, v) => {
        const r = rows.get(key); if (!r) return key;
        const head = `${r.name}. ${r.vacant ? "Vacant" : `${r.rep || "No member"}${r.party ? ` (${r.party})` : ""}`}`;
        if (S.color === "cluster") { const c = X?.clusters[v]; return `${head}. ${c ? `Cluster ${v + 1}: ${c.label}` : "No matched bills"}`; }
        if (S.color === "term") {
          const m = exByKey().get(key), t = S.term, label = terms[t]?.label || "";
          if (!m) return `${head}. No bills on ${label}`;
          const behind = `${num(m.raw[t])} ${m.raw[t] === 1 ? "bill" : "bills"} on ${label}: ${num(m.filed[t])} filed, ${num(m.raw[t] - m.filed[t])} cosponsored`;
          return S.per === "focus" ? `${head}. Focus ${m.focus?.[t] != null ? m.focus[t].toFixed(1) + "x" : "n/a"} the ${M.label} average. ${behind}` : `${head}. ${behind}`;
        }
        return `${head}. ${fmtMetric(v)}`;
      };
      let legend = "";
      if (S.color === "party") legend = `<span style="--c:var(--dem)">Democrat</span><span style="--c:var(--rep)">Republican</span><span style="--c:var(--ind)">Other</span><span class="hint">Deeper color, wider margin</span>`;
      else if (S.color === "cluster") legend = (X?.clusters || []).map((c) => `<span style="--c:${CLUSTER(c.id)}">${c.id + 1}. ${esc(c.label)}</span>`).join("") + `<span style="--c:var(--tint)">No matched bills or vacant</span>`;
      else if (S.color === "margin") legend = `<span class="dm-ramp" style="--a:${C.ramp(1, "var(--now)")};--b:${C.ramp(0, "var(--now)")}"></span><span class="hint">Closest race darkest. Unopposed seats blank</span>`;
      else legend = `<span class="hint">${esc(fmtMetric(logScale ? lo : lo))}</span><span class="dm-ramp" style="--a:${C.ramp(0, S.color === "term" ? "var(--accent)" : "var(--bar)")};--b:${C.ramp(1, S.color === "term" ? "var(--accent)" : "var(--bar)")}"></span><span class="hint">${esc(fmtMetric(hi))}${logScale ? ", log scale" : ""}</span>`;

      const title = S.color === "term" ? `${terms[S.term]?.label || "Term"} by district` : COLORS.find(([v]) => v === S.color)?.[1] || "Districts";
      $("#dm-mapbox", el).innerHTML = section(title,
        C.choropleth(M.features, {
          value: (key) => { const r = rows.get(key); return r ? val(r) : null; },
          color, tip, sel: S.sel, legend, maxHeight: 620, height: 520,
          bounds: S.view === "boston" ? BOSTON : null,
          onClick: (key) => { S.sel = key; drawMap(); drawDetail(); },
        }),
        { right: S.cluster != null ? `<button class="btn" type="button" id="dm-uncl">Showing cluster ${S.cluster + 1}. Show all</button>` : "Click a district" });
      $("#dm-uncl", el)?.addEventListener("click", () => { S.cluster = null; drawMap(); drawBelow(); });
    }

    // ---------- Clusters heatmap and ranking ----------
    function drawBelow() {
      const box = $("#dm-below", el);
      if (!M) return;
      const rows = byKey(), val = metric();
      const ranked = M.districts.map((r) => ({ r, v: val(r) })).filter((x) => x.v != null && !(S.color === "cluster"))
        .sort((a, b) => (S.color === "margin" || S.color === "party" ? a.v - b.v : b.v - a.v)).slice(0, 15);
      const rankTitle = S.color === "term" ? (S.per === "focus" ? `Most focused on ${terms[S.term]?.label}` : `Most bills on ${terms[S.term]?.label}`) : S.color === "margin" || S.color === "party" ? "Closest races" : `Top districts: ${COLORS.find(([v]) => v === S.color)?.[1].toLowerCase()}`;
      const rankList = S.color === "cluster" ? "" : section(rankTitle, C.barList(ranked.map(({ r, v }) => ({
        key: r.key, labelHtml: `${partyDot(r.partyName)}${esc(r.rep || "Vacant")}`, sub: r.name, value: S.color === "margin" || S.color === "party" ? (v >= 100 ? 0 : v) : v,
      })), { fmt: (v) => (S.color === "margin" || S.color === "party" ? `${v.toFixed(1)} pts` : S.color === "raised" ? knum(v) : S.color === "term" && S.per === "focus" ? `${v.toFixed(1)}x` : num(v)), sel: S.sel }),
        { id: "dm-rank", right: S.color === "term" ? (S.per === "focus" ? "share of their own bills vs. the average; filed counts 5x a cosponsor" : "bills filed or cosponsored") : "" });

      box.innerHTML = `<div class="grid2">${rankList || "<div></div>"}<div id="dm-bills"></div></div>`;
      $("#dm-rank", box)?.addEventListener("click", (e) => { const b = e.target.closest("[data-key]"); if (b) { S.sel = b.dataset.key; drawMap(); drawDetail(); } });
      if (S.color === "term" && X && terms[S.term]) drawTermBills();
    }

    let billSeq = 0;
    async function drawTermBills(member) {
      const box = $("#dm-bills", el);
      if (!box) return;
      const mine = ++billSeq;
      const t = terms[S.term];
      box.innerHTML = section(`Bills on ${t.label}`, loading());
      try {
        const bills = await api.q("termBills", { terms: t.terms, member });
        if (mine !== billSeq) return;
        const who = member ? M.districts.find((r) => r.member === member) : null;
        box.innerHTML = section(`Bills on ${t.label}${who ? ` with ${who.rep}` : ""}`, `<div id="dm-billt"></div>`,
          { right: `${num(bills.length)}${bills.length >= 200 ? "+" : ""} bills${who ? `, filed first <button class="btn" type="button" id="dm-allb">All members</button>` : ". Most cosponsored first"}` });
        C.mountTable($("#dm-billt", box), bills, [
          { label: "Bill", html: (b) => link(b.url, b.bill_number || b.docket_number || b.id), sort: (b) => b.bill_number },
          { label: "Title", html: (b) => `${esc(b.title || "")}<div class="sub">${esc(b.sponsor || "")}</div>`, sort: (b) => b.title },
          ...(member ? [{ label: "Their role", value: (b) => ({ primary: "Filed", joint: "Joint filer", cosponsor: "Cosponsor" }[b.role] || ""), sort: (b) => ({ primary: 0, joint: 1, cosponsor: 2 }[b.role] ?? 3) }] : []),
          { label: "Sponsors", value: (b) => num(b.cosponsors), sort: (b) => b.cosponsors, right: true },
        ], { limit: 12, sort: member ? [2, 1] : [2, -1] });
        $("#dm-allb", box)?.addEventListener("click", () => drawTermBills());
      } catch (err) { box.innerHTML = error(err); }
    }

    // ---------- One district ----------
    async function drawDetail() {
      const box = $("#dm-detail", el);
      if (!M) return;
      if (!S.sel || !M.districts.some((r) => r.key === S.sel)) {
        const tot = M.districts.reduce((a, r) => { a[r.party] = (a[r.party] || 0) + 1; return a; }, {});
        box.innerHTML = `<div class="dm-empty"><i class="ph-light ph-cursor-click"></i><div>Click a district for its member, people, money and record</div>
          <div class="d-sub" style="margin-top:10px"><span style="color:var(--dem)">${tot.D || 0} Democrats</span>, <span style="color:var(--rep)">${tot.R || 0} Republicans</span>${tot.I ? `, ${tot.I} other or vacant` : ""}</div></div>`;
        return;
      }
      box.innerHTML = loading();
      const key = S.sel;
      try {
        const r = await api.q("district", { chamber: S.chamber, key, terms });
        if (S.sel !== key) return;
        if (!r) { box.innerHTML = ""; return; }
        const termRows = (r.terms || []).filter((t) => t.count > 0).slice(0, 8);
        const focusRow = (t) => ({ key: t.label, label: t.label, value: t.focus ?? 0,
          sub: `${num(t.count)} ${t.count === 1 ? "bill" : "bills"}, ${num(t.filed)} filed`,
          tip: `${t.focus != null ? t.focus.toFixed(1) + "x" : "n/a"} the ${M.label} average share. ${num(t.filed)} filed, ${num(t.count - t.filed)} cosponsored${t.rank ? `. #${t.rank} of ${t.of}` : ""}. Click for the bills` });
        // Where this seat sits among the chamber's: percentile and median
        const cx = (k, fmt, full = fmt) => window.UI.context(r.context?.[k], fmt, { full, where: "districts", scope: M.label });
        box.innerHTML = `
          <div class="dm-head">
            ${r.photo ? `<img class="dm-face" src="${esc(r.photo)}" alt="">` : `<div class="dm-face none"><i class="ph-light ph-user"></i></div>`}
            <div class="grow">
              <div class="eyebrow">${esc(M.label)}. ${esc(r.name)}${r.leadership ? ` <span class="pill plain">${esc(r.leadership)}</span>` : ""}${r.key === mineKey(S.chamber) ? ` <span class="pill plain">Your district</span>` : ""}</div>
              <div class="d-title">${r.vacant ? "Vacant seat" : `${partyDot(r.partyName)}${r.member ? `<a data-go="member:${esc(r.member)}" title="Open their page in Beacon">${esc(r.rep || "")}</a>` : link(r.url, r.rep || "")}`}${r.member && window.mineBadge ? window.mineBadge(r.member) : ""}</div>
            </div>
          </div>
          ${C.metrics([
            r.pop != null ? { k: "People", v: knum(r.pop), s: r.popEstimated ? "about, 2020 census" : "2020 census", tip: "Summed from the 2020 census precincts the district's 2024 ballots were counted in.", ctx: cx("pop", knum, num) } : null,
            { k: "Area", v: `${num(r.sqMiles, r.sqMiles < 10 ? 1 : 0)}`, s: "sq miles", ctx: cx("sqMiles", (v) => num(v, v < 10 ? 1 : 0)) },
            r.density != null ? { k: "Density", v: knum(r.density), s: "per sq mile", ctx: cx("density", knum, num) } : null,
            r.margin != null ? (r.unopposed ? { k: `Race ${r.electionYear}`, v: "No rival", s: "unopposed" } : { k: `Margin ${r.electionYear}`, v: r.margin.toFixed(1), s: "points between first and second" }) : null,
            r.filed != null ? { k: "Bills filed", v: num(r.filed), s: `${num(r.bills - r.filed)} cosponsored`, ctx: cx("filed", num) } : null,
            r.raised != null ? { k: "Raised", v: "$" + knum(r.raised), s: "report receipts, 2025 on", tip: "Receipts on the campaign committee's own OCPF reports, the same figure as the member page.", ctx: cx("raised", window.UI.smoney, window.UI.money) } : null,
          ])}
          ${termRows.length ? section("Policy focus", C.barList(termRows.map(focusRow), { fmt: (v) => `${v.toFixed(1)}x` }), { right: `vs. the ${esc(M.label)} average`, id: "dm-focus" }) : ""}
          ${r.townList?.length ? section("Towns", `<div class="chips">${r.townList.map((t) => `<span class="chip">${esc(t.name)}${t.whole === false ? `<span class="sub">part, ${t.precincts} pct</span>` : ""}</span>`).join("")}</div>`, { right: `${num(r.precincts)} precincts` }) : ""}
          ${r.committees?.length ? section("Committees", `<div class="chips">${r.committees.map((c) => `<span class="chip">${c.chair ? "<b>Chair</b> " : ""}${esc(c.name)}</span>`).join("")}</div>`) : ""}
          ${r.recentBills?.length ? section("Recent bills filed", C.table(r.recentBills, [
            { label: "Bill", html: (b) => b.id ? `<a data-go="bill:${esc(b.id)}">${esc(b.bill_number || b.docket_number)}</a>` : link(b.url, b.bill_number || b.docket_number) },
            { label: "Title", value: (b) => b.title },
          ])) : ""}
          ${r.donors?.length ? section("Top donors", C.table(r.donors, [
            { label: "Donor", value: (x) => x.donor },
            { label: "Gifts", value: (x) => num(x.gifts), right: true },
            { label: "Total", value: (x) => money(x.amount), right: true },
          ]), { right: "2025 to 2026" }) : ""}
          ${r.history?.length ? section("Seat history", C.table(r.history, [
            { label: "Year", value: (h) => `${h.year}${h.special ? " special" : ""}` },
            { label: "Winner", html: (h) => h.cands[0] ? `${partyDot(h.cands[0].party)}${esc(h.cands[0].name)} <span class="d-sub">${pct(h.cands[0].pct, 0)}</span>` : "" },
            { label: "Runner-up", html: (h) => h.cands[1] ? `${partyDot(h.cands[1].party)}${esc(h.cands[1].name)} <span class="d-sub">${pct(h.cands[1].pct, 0)}</span>` : `<span class="d-sub">Unopposed</span>` },
          ]), { right: "lines redrawn for 2022" }) : ""}`;
        $("#dm-focus", box)?.addEventListener("click", (e) => {
          const b = e.target.closest("[data-key]"); if (!b) return;
          const i = terms.findIndex((t) => t.label === b.dataset.key);
          if (i < 0) return;
          S.term = i; S.color = "term"; save(); drawAll();
          drawTermBills(r.member);
        });
      } catch (err) { box.innerHTML = error(err); }
    }

    load();
  }

  window.Atlas.register({ id: "districts", label: "District map", icon: "map-trifold", order: 5, needs: ["ma_districts"], render });
})();
