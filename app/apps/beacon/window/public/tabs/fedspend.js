// Federal spending tab: what Washington obligated in Massachusetts each
// fiscal year, from USAspending.gov. By congressional district, county,
// agency, program and recipient, plus the largest awards. A second view
// splits the money by congressional, State House and State Senate district
// (and by town), through place-of-performance ZIP codes.
"use strict";

(() => {
  const { $, esc, num, kmoney, money, fdate, loading, error, section, select, seg, wireSeg, debounce, link } = window.UI;
  const C = window.Charts;
  let shapes = null;
  const GROUPS = [["", "Every kind"], ["contracts", "Contracts"], ["grants", "Grants"], ["loans", "Loans"], ["direct_payments", "Direct payments"]];
  const GLABEL = { contracts: "Contracts", grants: "Grants", loans: "Loans and guarantees", direct_payments: "Direct payments" };
  const GCOLOR = { contracts: "var(--bar)", grants: "var(--good)", loans: "var(--warn)", direct_payments: "var(--now)" };
  const fyl = (y) => `FY${String(y).slice(2)}`;
  const title = (s) => String(s || "").toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/(?<!^)\b(Of|And|For|The|In|On|At|To)\b/g, (w) => w.toLowerCase())
    .replace(/\b(Llc|Inc|Mit|Mbta|Usa|Ii|Iii)\b/gi, (w) => w.toUpperCase());

  async function render(el, api) {
    const years = await api.q("years");
    const full = years.filter((y) => y.fy < 2027);
    const aidYears = await api.q("aidYears").catch(() => []);
    const S = Object.assign({ year: (full[full.length - 1] || years[years.length - 1]).fy, group: "", q: "", per: "total", district: "", view: "state", level: "house", aidKey: "" }, api.load("state", {}));
    if (!years.some((y) => y.fy === +S.year)) S.year = years[years.length - 1].fy;
    const save = () => api.save("state", { year: S.year, group: S.group, per: S.per, district: S.district, view: S.view, level: S.level, aidKey: S.aidKey });

    el.innerHTML = `
      <div class="controls">
        ${seg("f-view", [["state", "Statewide"], ["districts", "By legislative district"]], S.view)}
        <span id="f-yearbox"></span>
        ${seg("f-per", [["total", "Total"], ["per", "Per resident"]], S.per)}
        <span class="spacer"></span><span class="label">Source: USAspending.gov, obligations to recipients in Massachusetts</span>
      </div>
      <div id="f-body">${loading()}</div>`;
    wireSeg(el, "f-per", (v) => { S.per = v; save(); draw(); });
    wireSeg(el, "f-view", (v) => { S.view = v; save(); draw(); });

    // The by-district view has its own years (the ones with spending by ZIP loaded)
    function yearBox() {
      const list = S.view === "districts" && aidYears.length ? aidYears.map((y) => y.fy) : years.map((y) => y.fy);
      if (!list.includes(+S.year)) S.year = list[list.length - 1];
      $("#f-yearbox", el).innerHTML = select("f-year", [...list].reverse().map((fy) => [fy, `Fiscal year ${fy}${fy >= 2027 ? ", started in October" : ""}`]), S.year);
      $("#f-year", el).addEventListener("change", (e) => { S.year = +e.target.value; save(); draw(); });
    }

    async function draw() {
      yearBox();
      if (S.view === "districts") return drawAid();
      const body = $("#f-body", el);
      body.innerHTML = loading();
      try {
        const [y, trend, geo] = await Promise.all([api.q("year", { year: S.year }), api.q("trend"), shapes || api.q("shapes")]);
        shapes = geo;
        const yr = years.find((x) => x.fy === +S.year);
        const per = S.per === "per";
        const val = (r) => (per ? r.per_capita : r.amount);
        const fmt = per ? money : kmoney;
        const dists = y.districts, byName = new Map(dists.map((d) => [d.name, d]));
        const top = [...dists].sort((a, b) => val(b) - val(a));
        const vals = dists.map(val).sort((a, b) => a - b);
        const rankOf = (v) => (vals.length > 1 ? vals.indexOf(v) / (vals.length - 1) : 1);
        if (!S.district || !byName.has(S.district)) S.district = top[0]?.name || "";
        const stateTotal = yr.county_total;
        const pop = y.counties.reduce((a, c) => a + (c.population || 0), 0);

        // Every year, by district (lines) and the statewide county total
        const maxTotal = Math.max(...years.map((x) => x.county_total || 0));
        const partial = new Set(years.filter((x) => (x.county_total || 0) < 0.25 * maxTotal).map((x) => x.fy));
        const years8 = [...new Set(trend.map((t) => t.fy))].filter((fy) => !partial.has(fy));
        const distNames = [...new Set(trend.filter((t) => t.layer === "district").map((t) => t.name))].sort();
        const PAL = ["var(--bar)", "var(--now)", "var(--good)", "var(--warn)", "var(--dem)", "var(--rep)", "var(--accent)", "var(--ind)", "var(--bar-2)"];

        body.innerHTML = `
          ${yr.fy >= 2027 ? `<div class="note"><i class="ph-light ph-info"></i><span>Fiscal year ${yr.fy} began October 1, so it only has its first weeks of spending.</span></div>` : ""}
          ${C.metrics([
            { k: `Federal spending in Massachusetts, ${fyl(yr.fy)}`, v: kmoney(stateTotal), s: pop ? `${money(stateTotal / pop)} per resident` : "", tip: "Sum of the 14 county totals" },
            { k: "Placed in a congressional district", v: kmoney(yr.district_total), s: `${Math.round((100 * yr.district_total) / Math.max(1, stateTotal))}% of the state total` },
            top[0] && { k: per ? "Most per resident" : "Largest district", v: esc(top[0].name), s: esc(fmt(val(top[0]))) },
            y.agencies[0] && { k: "Largest agency", v: esc(y.agencies[0].code || y.agencies[0].name), s: `${esc(kmoney(y.agencies[0].amount))}, ${esc(y.agencies[0].name)}` },
            y.programs[0] && { k: "Largest program", v: esc(kmoney(y.programs[0].amount)), s: esc(y.programs[0].name) },
          ])}
          <p class="lede">USAspending puts every award in a county but leaves many without a congressional district, so the district totals add up to less than the state.</p>
          <div class="grid2">
            ${section(per ? "Per resident by congressional district" : "By congressional district", C.choropleth(shapes, {
              maxHeight: 340,
              value: (name) => byName.get(name),
              color: (d) => (d ? C.ramp(rankOf(val(d))) : null),
              tip: (name, d) => (d ? `${name}. ${fmt(val(d))}${per ? " per resident" : ""}` : name),
              onClick: (name) => { S.district = name; save(); drawDistrict(); },
              legend: `<span class="hint">Darker means more. Click a district for its agencies</span>`,
            }))}
            ${section("Districts", C.barList(top.map((d) => {
              const s = shapes.find((x) => x.name === d.name);
              return { label: d.name, sub: s ? s.rep : "", value: val(d), key: d.name };
            }), { fmt, sel: S.district }), { id: "f-dists" })}
          </div>
          <div id="f-district"></div>
          <div class="grid2">
            ${section("Spending by year", C.lineChart([
              { name: "Statewide (counties)", color: "var(--ink)", points: years8.map((fy) => [fy, trend.filter((t) => t.fy === fy && t.layer === "county").reduce((a, t) => a + t.amount, 0)]) },
              { name: "In a district", color: "var(--bar)", dash: true, points: years8.map((fy) => [fy, trend.filter((t) => t.fy === fy && t.layer === "district").reduce((a, t) => a + t.amount, 0)]) },
            ], { fmtY: kmoney, fmtX: fyl, height: 190 }), { right: partial.size ? `${[...partial].map(fyl).join(", ")} left out, it has only just started` : "" })}
            ${section(per ? "Each district per resident, by year" : "Each district by year", C.lineChart(distNames.map((n, i) => ({
              name: n, color: PAL[i % PAL.length], points: years8.map((fy) => { const r = trend.find((t) => t.fy === fy && t.layer === "district" && t.name === n); return [fy, r ? val(r) : null]; }),
            })), { fmtY: fmt, unit: "$", yLabel: per ? "per resident" : "", fmtX: fyl, height: 190 }))}
          </div>
          <div class="grid2">
            ${section("By county", C.barList([...y.counties].sort((a, b) => val(b) - val(a)).map((c) => ({ label: c.name.replace(/ County$/, ""), sub: per ? "" : `${money(c.per_capita)} per resident`, value: val(c) })), { fmt }))}
            ${section("By agency", C.barList(y.agencies.slice(0, 14).map((a) => ({ label: a.name, value: a.amount })), { fmt: kmoney }))}
          </div>
          <div class="grid2">
            ${section("Largest programs", C.barList(y.programs.slice(0, 14).map((p) => ({ label: p.name, sub: p.code || "", value: p.amount })), { fmt: kmoney }), { right: "CFDA assistance listings" })}
            ${section("Largest recipients", C.barList(y.recipients.filter((r) => !/^MULTIPLE RECIPIENTS$/i.test(r.name)).slice(0, 14).map((r) => ({ label: title(r.name), value: r.amount })), { fmt: kmoney }),
              { right: y.recipients.some((r) => /^MULTIPLE RECIPIENTS$/i.test(r.name)) ? `plus ${kmoney(y.recipients.find((r) => /^MULTIPLE/i.test(r.name)).amount)} to many people at once (benefits)` : "" })}
          </div>
          ${section("Largest awards", `
            <div class="controls" style="position:static;margin:0 0 8px">
              ${seg("f-group", GROUPS, S.group)}
              <label class="field grow"><i class="ph-light ph-magnifying-glass"></i><input id="f-q" placeholder="Search recipient, agency or description" value="${esc(S.q)}" spellcheck="false"></label>
            </div>
            <div id="f-mix"></div><div class="count" id="f-count"></div><div id="f-awards"></div>`,
            { right: "amount is the award's total over its life" })}`;

        body.querySelector("#f-dists").addEventListener("click", (e) => { const b = e.target.closest("[data-key]"); if (b) { S.district = b.dataset.key; save(); drawDistrict(); } });
        wireSeg(body, "f-group", (v) => { S.group = v; drawAwards(); });
        $("#f-q", body).addEventListener("input", debounce((e) => { S.q = e.target.value; drawAwards(); }, 250));
        drawDistrict(true);
        drawAwards(y.byGroup);
      } catch (err) { body.innerHTML = error(err); }
    }

    async function drawDistrict(quiet) {
      const box = $("#f-district", el);
      if (!box || !S.district) return;
      el.querySelectorAll("#f-dists [data-key]").forEach((b) => b.classList.toggle("on", b.dataset.key === S.district));
      try {
        const r = await api.q("district", { year: S.year, district: S.district });
        const total = r.agencies.reduce((a, x) => a + x.amount, 0);
        box.innerHTML = `<div class="grid2">
          ${section(`${r.district} by agency, ${fyl(S.year)}`, C.barList(r.agencies.slice(0, 12).map((a) => ({ label: a.agency, sub: `${Math.round((100 * a.amount) / Math.max(1, total))}%`, value: a.amount })), { fmt: kmoney }),
            { right: r.rep ? `${esc(r.rep.rep_name)} (${esc(r.rep.rep_party)})` : "" })}
          ${section(`${r.district} by year`, C.lineChart([
            { name: "Total", color: "var(--bar)", points: r.trend.filter((t) => t.amount > 0.25 * Math.max(...r.trend.map((x) => x.amount))).map((t) => [t.fy, t.amount]) },
          ], { fmtY: kmoney, fmtX: fyl, height: 200, area: true }), { right: r.trend.length ? `${money(r.trend.find((t) => t.fy === +S.year)?.per_capita)} per resident in ${fyl(S.year)}` : "" })}
        </div>`;
        if (!quiet) box.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } catch (err) { box.innerHTML = error(err); }
    }

    let seq = 0;
    async function drawAwards(byGroup) {
      const n = ++seq;
      const box = $("#f-awards", el);
      if (!box) return;
      try {
        const yr = years.find((x) => x.fy === +S.year);
        const groups = Object.keys(yr.awards || {});
        const missing = ["contracts", "grants", "loans", "direct_payments"].filter((g) => !groups.includes(g));
        if (byGroup) {
          $("#f-mix", el).innerHTML = (byGroup.length ? C.barList(byGroup.sort((a, b) => b.amount - a.amount).map((g) => ({ label: GLABEL[g.grp] || g.grp, sub: `${num(g.n)} largest awards`, value: g.amount, color: GCOLOR[g.grp] })), { fmt: kmoney }) : "")
            + (missing.length ? `<p class="lede" style="margin-top:6px">Not loaded for ${fyl(yr.fy)} yet: ${missing.map((g) => GLABEL[g].toLowerCase()).join(", ")}. Run the Congress loader's spending step to fill them in.</p>` : "");
        }
        const r = await api.q("awards", { year: S.year, group: S.group, q: S.q, limit: 400 });
        if (n !== seq) return;
        $("#f-count", el).innerHTML = `<span>${num(r.total)} ${r.total === 1 ? "award" : "awards"}, ${kmoney(r.amount)} in all</span><span>largest first</span>`;
        C.mountTable(box, r.rows, [
          { label: "Recipient", html: (a) => `${link(a.url, title(a.recipient))}<div class="sub">${esc(a.zip5 || "")}</div>` },
          { label: "What for", html: (a) => `${esc((a.description || "").slice(0, 140))}<div class="sub">${esc(a.sub_agency || a.agency || "")}</div>` },
          { label: "Kind", value: (a) => GLABEL[a.grp] || a.grp },
          { label: "Years", value: (a) => { const s = String(a.start_date || "").slice(0, 4), e = String(a.end_date || "").slice(0, 4); return s && e && s !== e ? `${s} to ${e}` : s || e; }, sort: (a) => a.start_date },
          { label: "Amount", value: (a) => kmoney(a.amount), sort: (a) => a.amount, right: true },
        ], { sort: [4, -1], limit: 30, empty: "No awards match" });
      } catch (err) { box.innerHTML = error(err); }
    }

    // ---------------------------------------------------------- by legislative district
    const LEVELS = [["congress", "Congressional"], ["house", "State House"], ["senate", "State Senate"], ["town", "Towns"]];
    const LNAME = { congress: "congressional district", house: "House district", senate: "Senate district", town: "town" };
    const H3 = `style="font-size:11px;font-weight:500;text-transform:uppercase;letter-spacing:0.07em;color:var(--faint);margin:12px 0 6px"`;
    const outlines = {};
    function aidOutlines(level) {
      if (!outlines[level]) {
        outlines[level] = (level === "town"
          ? api.q("townOutlines").then((t) => t.map((s) => ({ name: s.key, label: s.name, geometry: s.geometry })))
          : api.qOther("districts.map", { chamber: level }).then((m) => m.features)).catch(() => []);
      }
      return outlines[level];
    }

    async function drawAid() {
      const body = $("#f-body", el);
      body.innerHTML = loading("Splitting ZIP codes into districts");
      try {
        const [r, mine, geo] = await Promise.all([api.q("districtAid", { year: S.year, level: S.level }), api.myDistricts().catch(() => ({})), aidOutlines(S.level)]);
        const head = `<div class="controls" style="position:static;margin:0 0 10px">${seg("f-level", LEVELS, S.level)}</div>`;
        const wireLevel = () => wireSeg(body, "f-level", (v) => { S.level = v; S.aidKey = ""; save(); drawAid(); });
        if (r.missing) { body.innerHTML = `${head}<div class="note"><i class="ph-light ph-info"></i><span>${esc(r.missing)}</span></div>`; wireLevel(); return; }

        // Your districts, from My reps. A congressional district or town is
        // yours when it holds a town in your House district.
        const myTowns = new Set([...(mine.house?.towns || []), ...(mine.senate?.towns || [])].map((t) => t.key));
        const myHouseTowns = new Set((mine.house?.towns || []).map((t) => t.key));
        const isMine = (u) => (S.level === "house" ? u.key === mine.house?.key : S.level === "senate" ? u.key === mine.senate?.key
          : S.level === "town" ? myTowns.has(u.key) : (u.towns || []).some((t) => myHouseTowns.has(t.key)));
        const per = S.per === "per";
        const val = (u) => (per ? u.perResident : u.total);
        const fmt = per ? money : kmoney;
        const units = r.units.filter((u) => S.level !== "town" || u.total);
        const ranked = [...units].filter((u) => val(u) != null).sort((a, b) => val(b) - val(a));
        const vals = ranked.map(val).reverse();
        const rankOf = (v) => (vals.length > 1 ? vals.indexOf(v) / (vals.length - 1) : 1);
        const byKey = new Map(units.map((u) => [u.key, u]));
        const yours = units.filter(isMine);
        if (!S.aidKey || !byKey.has(S.aidKey)) S.aidKey = (yours[0] || ranked[0] || {}).key || "";
        const cover = r.stateTotal ? (100 * r.zipTotal) / r.stateTotal : null;
        const lname = LNAME[S.level];

        body.innerHTML = `${head}
          ${C.metrics([
            { k: `Placed in a ${lname}, ${fyl(r.year)}`, v: kmoney(r.placed), s: cover != null ? `${Math.round(cover)}% of the ${kmoney(r.stateTotal)} USAspending puts in Massachusetts` : "", tip: "Only awards with a Massachusetts ZIP code can be placed. See How this is worked out below" },
            ranked[0] && { k: per ? "Most per resident" : `Largest ${lname}`, v: esc(ranked[0].name), s: esc(fmt(val(ranked[0]))) },
            ranked.length && { k: `Median ${lname}`, v: esc(fmt(val(ranked[Math.floor(ranked.length / 2)]))), s: per ? "per resident" : "" },
            ...yours.slice(0, 2).map((u) => ({ k: `Yours: ${u.name}`, v: esc(fmt(val(u))), s: `${ranked.indexOf(u) + 1} of ${ranked.length}${per ? " per resident" : ""}` })),
          ])}
          ${!yours.length && S.level !== "town" ? `<p class="lede">Set your rep and senator in My reps to have your districts marked here.</p>` : ""}
          <div class="grid2">
            ${geo.length ? section(per ? `Per resident by ${lname}` : `By ${lname}`, C.choropleth(geo, {
              maxHeight: 360,
              value: (name) => byKey.get(name),
              color: (u) => (u && val(u) != null ? C.ramp(rankOf(val(u))) : null),
              tip: (name, u) => (u ? `${u.name}. ${fmt(val(u))}${per ? " per resident" : ""}` : (geo.find((g) => g.name === name)?.label || name)),
              onClick: (name) => { if (byKey.has(name)) { S.aidKey = name; save(); drawAidUnit(r); } },
              legend: `<span class="hint">Darker means more. Click for agencies and programs</span>`,
            })) : ""}
            <div id="f-aidunit"></div>
          </div>
          ${section(`Every ${lname}`, `<div id="f-aidtable"></div>`, { right: "click a column to sort, a row for details" })}
          <style>#f-aidtable tr[data-mine] td { background: color-mix(in srgb, var(--accent) 12%, transparent); }</style>
          ${section("How this is worked out", method(r))}`;
        wireLevel();
        C.mountTable($("#f-aidtable", body), units, [
          { label: S.level === "town" ? "Town" : "District", html: (u) => `${esc(u.name)}${isMine(u) ? ` <span class="pill">yours</span>` : ""}${u.sub ? `<div class="sub">${esc(u.sub)}</div>` : ""}`, sort: (u) => u.name },
          S.level !== "town" && { label: "Member", html: (u) => (u.member ? `<span class="party ${u.party || "I"}"></span>${esc(u.member)}` : `<span class="sub">Vacant</span>`), sort: (u) => u.member || "" },
          { label: "Total", value: (u) => kmoney(u.total), sort: (u) => u.total, right: true },
          { label: "Per resident", value: (u) => (u.perResident == null ? "" : money(u.perResident)), sort: (u) => u.perResident, right: true },
          { label: "Residents", value: (u) => num(u.pop), sort: (u) => u.pop, right: true },
          { label: "Top agency", html: (u) => (u.agencies[0] ? `${esc(u.agencies[0].name)}<div class="sub">${esc(kmoney(u.agencies[0].amount))}</div>` : ""), sort: (u) => u.agencies[0]?.name || "" },
          { label: "Top program", html: (u) => (u.programs[0] ? `${esc(u.programs[0].name)}<div class="sub">${esc(kmoney(u.programs[0].amount))}</div>` : ""), sort: (u) => u.programs[0]?.name || "" },
        ].filter(Boolean), {
          sort: [S.level === "town" ? 1 : 2, -1], limit: S.level === "town" ? 60 : 200,
          rowAttr: (u) => (isMine(u) ? "data-mine" : ""), onRow: (u) => { S.aidKey = u.key; save(); drawAidUnit(r, true); },
        });
        drawAidUnit(r);
      } catch (err) { body.innerHTML = error(err); }
    }

    function drawAidUnit(r, scroll) {
      const box = $("#f-aidunit", el);
      const u = r.units.find((x) => x.key === S.aidKey);
      if (!box || !u) return;
      const towns = (u.towns || []).slice(0, 14);
      box.innerHTML = section(`${u.name}, ${fyl(r.year)}`, `
          <div class="chart" style="padding:12px 14px">
            <div class="d-sub">${u.member ? `${esc(u.member)}. ` : ""}${esc(kmoney(u.total))} in all${u.perResident != null ? `, ${esc(money(u.perResident))} per resident` : ""}${u.pop ? ` (${num(u.pop)} residents)` : ""}</div>
            <h3 ${H3}>Top agencies</h3>
            ${C.barList(u.agencies.map((a) => ({ label: a.name, value: a.amount })), { fmt: kmoney })}
            <h3 ${H3}>Top programs<span class="hint">grants, loans and direct payments only</span></h3>
            ${u.programs.length ? C.barList(u.programs.map((p) => ({ label: p.name, value: p.amount })), { fmt: kmoney }) : `<div class="d-sub">No assistance listings</div>`}
            ${towns.length ? `<h3 ${H3}>Towns counted here</h3>
              <div class="chips">${towns.map((t) => `<span class="chip">${esc(t.town)}<span class="sub">${t.share >= 0.995 ? "all" : `${Math.max(1, Math.round(100 * t.share))}%`}</span></span>`).join("")}${u.towns.length > towns.length ? `<span class="chip clear">${u.towns.length - towns.length} more</span>` : ""}</div>
              <p class="lede" style="margin-top:6px">The share is how much of each town's population lives in this district, and so how much of the town's money is counted here.</p>` : ""}
          </div>`);
      if (scroll) box.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }

    function method(r) {
      const cover = r.stateTotal ? Math.round((100 * r.zipTotal) / r.stateTotal) : null;
      const items = [
        `USAspending records where each award is carried out (its place of performance), down to the ZIP code. Each Massachusetts ZIP code is split among the towns it covers by population (2010 census, the last ZIP to town file with population; land area for ZIP codes created since). ${num(r.splitZips)} ZIP codes cross a town line.`,
        r.level === "town" ? "" : `Each town is then split among the districts its precincts are in, by the 2020 census population of those precincts (precinct lines from the ${esc(r.electionYear || "latest")} general election). Towns like Boston span many districts, so district figures are estimates, not records.`,
        "Place of performance is usually the recipient's address for grants. Money to a city hall, a state agency or a university counts where that office sits, not where it's spent: a grant to the Commonwealth for statewide programs lands in the districts around its Boston offices.",
        `Only awards with a Massachusetts ZIP code are here: ${kmoney(r.zipTotal)}${cover != null ? ` of ${kmoney(r.stateTotal)} (${cover}%)` : ""}. Social Security, Medicare and other benefits that USAspending records only by county or state are left out, so places with many retirees look lower than they are.`,
        "Programs are assistance listings (grants, loans and direct payments). Contracts have no listing, so the top programs don't add up to the total.",
        "Fiscal years run October to September. Amounts are obligations, the money committed that year, not what was spent; cancelled awards can make a figure negative.",
        r.unplaced > 0.5 ? `${kmoney(r.unplaced)} couldn't be placed in a ${LNAME[r.level]}${r.orphanTowns?.length ? ` (${r.orphanTowns.slice(0, 6).map((t) => esc(t.town)).join(", ")}: no matching precincts)` : ""}.` : "",
        r.zipsFailed ? `USAspending didn't answer for ${num(r.zipsFailed)} ZIP codes on the last load; their earlier figures are kept.` : "",
      ].filter(Boolean);
      return `<div class="chart" style="padding:12px 16px"><ul class="lede" style="margin:0;padding-left:18px">${items.map((t) => `<li style="margin:4px 0">${t}</li>`).join("")}</ul>
        <p class="d-sub" style="margin-top:8px">Loaded ${esc(fdate(String(r.fetchedAt || "").slice(0, 10)))} from USAspending.gov and the Census Bureau's ZIP code relationship files.</p></div>`;
    }

    draw();
  }

  window.Atlas.register({ id: "fedspend", label: "Federal spending", icon: "currency-circle-dollar", order: 80, needs: ["congress"], render });
})();
