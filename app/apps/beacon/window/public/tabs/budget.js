// State budget tab: the Commonwealth's budget by year and stage, where it
// goes, what changed, local aid to cities and towns, and any line item's
// history with its language and earmarks.
"use strict";

(() => {
  const { $, esc, num, money, kmoney, pct, loading, error, section, select, seg, wireSeg, link, debounce } = window.UI;
  const C = window.Charts;
  const fyx = (y) => `FY${String(y).slice(2)}`;
  const change = (now, prev) => (prev ? `${now >= prev ? "+" : ""}${pct(((now - prev) / prev) * 100)}` : "");
  const signed = (v) => (v == null ? "" : `${v >= 0 ? "+" : "-"}${kmoney(Math.abs(v))}`);
  // Department names are long; keep the part after "Office of the Secretary of" and cap the length
  const short = (s, n = 34) => { const t = String(s || "").replace(/^Office of the Secretary of /, "").replace(/^Department of /, ""); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

  async function render(el, api) {
    const [ov, mine] = await Promise.all([api.q("overview"), api.myDistricts()]);
    const years = ov.years.filter((y) => ov.final[y.fy] && ov.final[y.fy] !== "expended").map((y) => y.fy).reverse();
    const S = Object.assign({ view: "year", fy: years[0], account: null }, api.load("state", {}));
    if (!years.includes(S.fy)) S.fy = years[0];
    const save = () => api.save("state", S);
    // Local aid opens on your member's district (the rep's, else the senator's);
    // a member page can open it on theirs. AID.on false shows every town.
    const dist = mine.house || mine.senate;
    const AID = dist ? { on: true, towns: dist.towns.map((t) => t.key), label: dist.name } : { on: false, towns: [], label: "" };
    const goAid = (p) => {
      if (!p || p.view !== "aid") return;
      if (Array.isArray(p.towns) && p.towns.length) Object.assign(AID, { on: true, towns: p.towns, label: p.label || "This district" });
      S.view = "aid"; save();
    };
    goAid(api.takeGo());

    el.innerHTML = `
      <div class="controls">
        ${seg("b-view", [["year", "Budget"], ["aid", "Local aid"], ["items", "Line items"]], S.view === "item" ? "items" : S.view)}
        <span id="b-pick"></span>
        <span class="spacer"></span><span class="label">Source: budget.digital.mass.gov</span>
      </div>
      <div id="b-body">${loading()}</div>`;
    wireSeg(el, "b-view", (v) => { S.view = v; save(); draw(); });
    api.onGo((p) => { goAid(p); el.querySelectorAll("#b-view button").forEach((b) => b.classList.toggle("on", b.dataset.v === "aid")); draw(); });

    const openItem = (account) => {
      S.view = "item"; S.account = account; save();
      el.querySelectorAll("#b-view button").forEach((b) => b.classList.toggle("on", b.dataset.v === "items"));
      draw();
    };
    const wireItems = (root) => root.querySelectorAll("[data-key]").forEach((b) => b.addEventListener("click", () => openItem(b.dataset.key)));

    function draw() {
      const pick = $("#b-pick", el);
      pick.innerHTML = "";
      if (S.view === "year") {
        pick.innerHTML = select("b-fy", years.map((y) => [y, `Fiscal year ${y}`]), S.fy);
        $("#b-fy", el).addEventListener("change", (e) => { S.fy = +e.target.value; save(); drawYear(); });
        return drawYear();
      }
      if (S.view === "aid") {
        if (AID.towns.length) {
          pick.innerHTML = seg("b-aidscope", [["mine", AID.label], ["all", "Every town"]], AID.on ? "mine" : "all");
          wireSeg(el, "b-aidscope", (v) => { AID.on = v === "mine"; drawAid(); });
        }
        return drawAid();
      }
      if (S.view === "item" && S.account) return drawItem();
      return drawSearch();
    }

    // ---------- One year ----------
    async function drawYear() {
      const body = $("#b-body", el);
      body.innerHTML = loading();
      try {
        const y = await api.q("year", { fy: S.fy });
        const gov = y.stages.find((s) => s.key === "governor");
        const series = (key, name, color, dash) => ({ name, color, dash, points: ov.years.filter((r) => r[key] > 0).map((r) => [r.fy, r[key]]) });
        body.innerHTML = `
          ${C.metrics([
            { k: `${y.stageLabel} ${fyx(y.fy)}`, v: kmoney(y.total), s: y.prevTotal ? `${change(y.total, y.prevTotal)} from ${fyx(y.fy - 1)}` : "", tip: "On-budget accounts. Federal grants and trusts are left out so every stage compares." },
            gov && y.stage !== "governor" && { k: "Governor proposed", v: kmoney(gov.total), s: `${signed(y.total - gov.total)} by the end` },
            { k: "Line items", v: num(y.secretariats.reduce((a, s) => a + s.items, 0)) },
            y.earmarks?.n ? { k: "Earmarks", v: num(y.earmarks.n), s: `${kmoney(y.earmarks.total)} in ${num(y.earmarks.items)} line items` } : null,
            y.outsideSections ? { k: "Outside sections", v: num(y.outsideSections), s: "policy riders in the budget bill" } : null,
            y.vetoes ? { k: "Vetoed", v: kmoney(Math.abs(y.vetoes)), s: y.overrides ? `${kmoney(y.overrides)} overridden` : "none overridden" } : null,
          ])}
          <div class="grid2">
            ${section("Budget by year", C.lineChart([
              series("governor", "Governor", "var(--faint)", true),
              series("gaa", "Final budget", "var(--accent)"),
              series("expended", "Actual spending", "var(--now)"),
            ], { fmtY: kmoney, fmtX: fyx, height: 190, zero: false }), { right: "actual spending includes supplementals and fund transfers" })}
            ${section(`How the ${fyx(y.fy)} budget moved`, C.table(y.stages.map((s, i) => ({ ...s, step: i ? s.total - y.stages[i - 1].total : null })), [
              { label: "Stage", value: (s) => s.label },
              { label: "Total", value: (s) => money(s.total), right: true },
              { label: "Change from the step before", value: (s) => (s.step == null ? "" : signed(s.step)), right: true },
              { label: "From the Governor", value: (s) => (gov && s.key !== "governor" ? signed(s.total - gov.total) : ""), right: true },
            ]))}
          </div>
          <div class="grid2">
            ${section("By secretariat", C.barList(y.secretariats.map((s) => ({ label: s.name, value: s.amount, sub: s.prev ? change(s.amount, s.prev) : "new", tip: `${s.name}. ${money(s.amount)} across ${s.items} line items` })), { fmt: kmoney }))}
            ${section("By kind of spending", C.barList(y.categories.map((c) => ({ label: c.name, value: c.amount })), { fmt: kmoney, empty: "No category data for this year" }),
              { right: y.categoryStage === "expended" ? "actual spending" : y.categoryStage === "projected" ? "projected spending" : "final budget" })}
          </div>
          ${section("Biggest line items", `<div id="b-top"></div>`, { right: "Click a line item for its history" })}
          <div class="grid2">
            ${section(`Biggest increases from ${fyx(y.fy - 1)}`, C.barList(y.increases.map((r) => ({ label: r.name || r.account, sub: short(r.dept), value: r.change, key: r.account, color: "var(--good)", tip: `${r.account}. ${money(r.prev)} to ${money(r.amount)}` })), { fmt: signed }), { id: "b-up" })}
            ${section(`Biggest cuts from ${fyx(y.fy - 1)}`, C.barList(y.decreases.map((r) => ({ label: r.name || r.account, sub: short(r.dept), value: r.change, key: r.account, color: "var(--bad)", tip: `${r.account}. ${money(r.prev)} to ${money(r.amount)}` })), { fmt: signed, empty: "No line item went down" }), { id: "b-down" })}
          </div>
          <div class="grid2">
            ${section("Biggest departments", C.barList(y.departments.slice(0, 15).map((r) => ({ label: r.name.replace(/^Office of the Secretary of /, "Secretary of "), sub: r.sec, value: r.amount })), { fmt: kmoney }))}
            ${section("New this year", C.barList(y.newItems.map((r) => ({ label: r.name || r.account, sub: short(r.dept), value: r.amount, key: r.account })), { fmt: kmoney, empty: "No new line items" }), { id: "b-new" })}
          </div>`;
        wireItems($("#b-up", body)); wireItems($("#b-down", body)); wireItems($("#b-new", body));
        C.mountTable($("#b-top", body), y.top, [
          { label: "Line item", value: (r) => r.account },
          { label: "Name", value: (r) => r.name || "" },
          { label: "Department", value: (r) => r.dept || r.sec },
          { label: fyx(y.fy), value: (r) => kmoney(r.amount), sort: (r) => r.amount, right: true },
          { label: fyx(y.fy - 1), value: (r) => kmoney(r.prev), sort: (r) => r.prev, right: true },
          { label: "Change", value: (r) => (r.prev ? change(r.amount, r.prev) : "new"), sort: (r) => (r.prev ? (r.amount - r.prev) / r.prev : null), right: true },
        ], { sort: [3, -1], limit: 15, onRow: (r) => openItem(r.account) });
      } catch (err) { body.innerHTML = error(err); }
    }

    // ---------- Local aid ----------
    async function drawAid() {
      const body = $("#b-body", el);
      body.innerHTML = loading();
      try {
        const scoped = AID.on && AID.towns.length > 0;
        const a = await api.q("localAid", scoped ? { towns: AID.towns } : {});
        const colors = ["var(--bar)", "var(--good)", "var(--now)", "var(--warn)"];
        const total = a.towns.reduce((s, t) => s + t.amount, 0);
        const prev = a.towns.reduce((s, t) => s + t.prev, 0);
        body.innerHTML = `
          ${C.metrics([
            { k: `Local aid ${fyx(a.fy)}`, v: kmoney(total), s: prev ? `${change(total, prev)} from ${fyx(a.fy - 1)}` : "" },
            ...a.programs.map((p) => ({ k: p, v: kmoney(a.towns.reduce((s, t) => s + (t.programs[p] || 0), 0)) })),
            { k: scoped ? "Cities and towns" : "Cities, towns and districts", v: num(a.towns.length) },
            a.perCapita && { k: `Median per resident ${fyx(a.fy)}`, v: money(a.perCapita.median), s: `across ${num(a.perCapita.n)} cities and towns`, tip: "Each city or town's local aid divided by its population, then the middle one statewide. Chapter 70 paid to regional school districts isn't in a town's figure." },
          ])}
          ${scoped ? `<div class="lede">${esc(AID.label)}: aid to its cities and towns, whole or in part. Chapter 70 paid to a regional school district isn't counted here; switch to Every town to see it.</div>` : ""}
          ${section("Aid by year", C.stackedBars(a.years.map((y) => ({ x: y.fy, parts: a.programs.map((p) => y.programs[p] || 0) })),
            a.programs.map((p, i) => ({ label: p, color: colors[i % colors.length] })), { fmtY: kmoney, fmtX: fyx, height: 190 }),
            { right: a.gaps.length ? `No data for ${a.gaps.map(fyx).join(", ")} in the source` : "" })}
          <div class="grid2">
            ${section("Most aid", C.barList(a.towns.slice(0, 15).map((t) => ({ label: t.town, value: t.amount, sub: t.prev ? change(t.amount, t.prev) : "",
              tip: t.perCapita != null ? `${t.town}. ${money(t.perCapita)} per resident, ${window.UI.ordinal(t.perCapitaPct)} percentile statewide` : "" })), { fmt: kmoney }))}
            ${section("Biggest increases", C.barList([...a.towns].filter((t) => t.prev).sort((x, y) => (y.amount - y.prev) - (x.amount - x.prev)).slice(0, 15)
              .map((t) => ({ label: t.town, value: t.amount - t.prev, sub: change(t.amount, t.prev), color: "var(--good)" })), { fmt: signed }))}
          </div>
          ${section(scoped ? `Every town in ${AID.label}` : "Every city, town and school district", `<div id="b-aid"></div>`, { right: "Chapter 70 goes to the district that runs the schools" })}`;
        C.mountTable($("#b-aid", body), a.towns, [
          { label: "Recipient", value: (t) => t.town },
          ...a.programs.map((p) => ({ label: p.replace(/ aid$/, ""), value: (t) => kmoney(t.programs[p]), sort: (t) => t.programs[p] || 0, right: true })),
          { label: fyx(a.fy), value: (t) => kmoney(t.amount), sort: (t) => t.amount, right: true },
          { label: "Change", value: (t) => (t.prev ? change(t.amount, t.prev) : ""), sort: (t) => (t.prev ? (t.amount - t.prev) / t.prev : null), right: true },
          ...(a.perCapita ? [{ label: "Per resident", value: (t) => money(t.perCapita), sort: (t) => t.perCapita, right: true },
            { label: "Percentile", value: (t) => (t.perCapitaPct != null ? window.UI.ordinal(t.perCapitaPct) : ""), sort: (t) => t.perCapitaPct, right: true }] : []),
        ], { sort: [a.programs.length + 1, -1], limit: 30 });
      } catch (err) { body.innerHTML = error(err); }
    }

    // ---------- Line item search ----------
    function drawSearch() {
      const body = $("#b-body", el);
      body.innerHTML = `
        <div class="controls" style="position:static;padding:0 0 10px">
          <label class="field" style="flex:1;max-width:520px"><i class="ph-light ph-magnifying-glass"></i><input id="b-q" placeholder="Search line items by name, number or language" spellcheck="false" autocomplete="off" value="${esc(S.q || "")}"></label>
        </div>
        <div id="b-results"></div>`;
      const run = debounce(async () => {
        const box = $("#b-results", body);
        const q = $("#b-q", body).value.trim();
        S.q = q; save();
        if (q.length < 2) { box.innerHTML = `<div class="lede">Try "school meals", "MBTA", "7061" or a department.</div>`; return; }
        box.innerHTML = loading();
        try {
          const rows = await api.q("search", { text: q });
          box.innerHTML = section(`${num(rows.length)}${rows.length === 60 ? "+" : ""} line items`, `<div id="b-res"></div>`);
          C.mountTable($("#b-res", box), rows, [
            { label: "Line item", value: (r) => r.account },
            { label: "Name", value: (r) => r.name || "" },
            { label: "Department", value: (r) => r.dept || "" },
            { label: "Type", value: (r) => (r.type || "").replace("Budgetary ", "") },
            { label: "Latest", value: (r) => (r.latest ? `${kmoney(r.latest.amount)} ${fyx(r.latest.fy)}` : ""), sort: (r) => r.latest?.amount, right: true },
          ], { limit: 60, onRow: (r) => openItem(r.account) });
        } catch (err) { box.innerHTML = error(err); }
      });
      $("#b-q", body).addEventListener("input", run);
      run();
      setTimeout(() => $("#b-q", body)?.focus(), 0);
    }

    // ---------- One line item ----------
    async function drawItem() {
      const body = $("#b-body", el);
      body.innerHTML = loading();
      try {
        const it = await api.q("item", { account: S.account });
        const last = it.years[it.years.length - 1] || {};
        const fin = ["gaa", "conference", "governor"].find((k) => last[k] != null);
        const latestText = it.text.find((t) => t.language) || it.text[0];
        const earFy = it.earmarks[0]?.fy;
        const ear = it.earmarks.filter((e) => e.fy === earFy);
        const cats = [...new Set(it.categories.map((c) => c.category))];
        const catYears = [...new Set(it.categories.map((c) => c.fy))].sort();
        const colors = ["var(--bar)", "var(--now)", "var(--good)", "var(--warn)", "var(--bar-2)", "var(--ind)"];
        const STAGE_NAMES = Object.fromEntries(it.stages);
        const shown = ["governor", "house", "senate", "conference", "gaa", "expended"];
        body.innerHTML = `
          <div class="race-head" style="margin:4px 0 10px">
            <button class="btn" type="button" id="b-back"><i class="ph-light ph-arrow-left"></i>Line items</button>
            <div class="d-title">${esc(it.name)}</div><span class="d-sub">${esc(it.account)}. ${esc(it.dept || it.sec)}${it.type ? `. ${esc(it.type)}` : ""}</span>
          </div>
          ${C.metrics([
            fin && { k: `${STAGE_NAMES[fin]} ${fyx(last.fy)}`, v: kmoney(last[fin]) },
            last.governor != null && fin !== "governor" && { k: "Governor proposed", v: kmoney(last.governor), s: signed(last[fin] - last.governor) },
            ...it.years.filter((y) => y.expended != null).slice(-1).map((y) => ({ k: `Actual spending ${fyx(y.fy)}`, v: kmoney(y.expended) })),
            ear.length ? { k: `Earmarks ${fyx(earFy)}`, v: num(ear.length), s: kmoney(ear.reduce((a, e) => a + (e.amount || 0), 0)) } : null,
          ])}
          <div class="grid2">
            ${section("Amount by year", C.lineChart([
              { name: "Governor", color: "var(--faint)", dash: true, points: it.years.filter((y) => y.governor != null).map((y) => [y.fy, y.governor]) },
              { name: "Final budget", color: "var(--accent)", points: it.years.filter((y) => y.gaa != null).map((y) => [y.fy, y.gaa]) },
              { name: "Actual spending", color: "var(--now)", points: it.years.filter((y) => y.expended != null).map((y) => [y.fy, y.expended]) },
            ], { fmtY: kmoney, fmtX: fyx, height: 190 }))}
            ${cats.length ? section("Actual spending by kind", C.stackedBars(catYears.map((fy) => ({ x: fy, parts: cats.map((c) => it.categories.find((x) => x.fy === fy && x.category === c)?.amount || 0) })),
              cats.map((c, i) => ({ label: c, color: colors[i % colors.length] })), { fmtY: kmoney, fmtX: fyx, height: 190 })) : section("Every stage", `<div id="b-stages"></div>`)}
          </div>
          ${cats.length ? section("Every stage", `<div id="b-stages"></div>`) : ""}
          ${latestText?.language ? section(`Language ${fyx(latestText.fy)}`, `<div class="lede" style="white-space:pre-line;overflow-wrap:anywhere">${esc(latestText.language.replace(/[^\S\n]*\.{3,}[^\S\n]*/g, " ").replace(/[^\S\n]+/g, " "))}</div>`,
            { right: latestText.url ? link(latestText.url, "Open on the budget site") : "" }) : ""}
          ${ear.length ? section(`Earmarks ${fyx(earFy)}`, C.table(ear, [
            { label: "", value: (e) => e.seq },
            { label: "Amount", value: (e) => `${e.qualifier ? `${e.qualifier} ` : ""}${money(e.amount)}` },
            { label: "Text", value: (e) => e.text },
          ])) : ""}`;
        $("#b-back", body).addEventListener("click", () => { S.view = "items"; save(); draw(); });
        C.mountTable($("#b-stages", body), [...it.years].reverse(), [
          { label: "Year", value: (y) => fyx(y.fy) },
          ...shown.filter((k) => it.years.some((y) => y[k] != null)).map((k) => ({ label: STAGE_NAMES[k].replace(" (GAA)", ""), value: (y) => kmoney(y[k]), sort: (y) => y[k], right: true })),
        ], { limit: 20 });
      } catch (err) { body.innerHTML = error(err); }
    }

    draw();
  }

  window.Atlas.register({ id: "budget", label: "State budget", icon: "bank", order: 30, needs: ["ma_budget"], render });
})();
