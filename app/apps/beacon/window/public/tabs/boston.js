// Boston tab: Analyze Boston data. Payroll, 311 requests, City Council roll
// calls, the operating and capital budgets, and the city checkbook.
"use strict";

(() => {
  const { $, esc, num, money, kmoney, pct, fdate, loading, error, section, select, seg, wireSeg, debounce } = window.UI;
  const C = window.Charts;
  const VIEWS = [["payroll", "Payroll"], ["311", "311 requests"], ["council", "City Council"], ["budget", "City budget"], ["checkbook", "Checkbook"]];
  const share = (a, b) => (b ? pct((a / b) * 100) : "");
  const days = (v) => (v == null ? "" : v < 1 ? `${Math.round(v * 24)} hours` : `${v.toFixed(v < 10 ? 1 : 0)} days`);
  const monthLabel = (m) => { const [y, mo] = String(m).split("-"); return `${window.UI.MON[+mo - 1]} ${y}`; };

  async function render(el, api) {
    const S = Object.assign({ view: "payroll" }, api.load("state", {}));
    const save = () => api.save("state", S);
    el.innerHTML = `
      <div class="controls">
        ${seg("x-view", VIEWS, S.view)}
        <span id="x-pick"></span>
        <span class="spacer"></span><span class="label">Source: Analyze Boston</span>
      </div>
      <div id="x-body">${loading()}</div>`;
    wireSeg(el, "x-view", (v) => { S.view = v; save(); draw(); });
    const body = () => $("#x-body", el);
    const pick = () => $("#x-pick", el);

    function draw() {
      pick().innerHTML = "";
      body().innerHTML = loading();
      const fn = { payroll: drawPayroll, 311: draw311, council: drawCouncil, budget: drawBudget, checkbook: drawCheckbook }[S.view] || drawPayroll;
      fn().catch((err) => { body().innerHTML = error(err); });
    }

    // ---------- Payroll ----------
    async function drawPayroll() {
      const p = await api.q("payroll", { year: S.payYear });
      S.payYear = p.year; save();
      pick().innerHTML = select("x-year", p.years.map((y) => [y.year, `${y.year}${y.doubtful ? " (doubtful)" : ""}`]), p.year);
      $("#x-year", el).addEventListener("change", (e) => { S.payYear = +e.target.value; save(); draw(); });
      const y = p.years.find((r) => r.year === p.year);
      const good = p.years.filter((r) => !r.doubtful);
      const doubtful = p.years.filter((r) => r.doubtful).map((r) => r.year);
      const gaps = []; for (let k = p.years[0].year; k <= p.years[p.years.length - 1].year; k++) if (!p.years.some((r) => r.year === k)) gaps.push(k);
      const note = [doubtful.length ? `${doubtful.join(", ")} looks like more than one year in one file and is left out` : "", gaps.length ? `No file for ${gaps.join(", ")}` : ""].filter(Boolean).join(". ");
      body().innerHTML = `
        ${y.doubtful ? `<div class="note">The ${y.year} file has ${num(y.n)} rows, about twice a normal year, so it probably holds two years of pay. Treat its totals with care.</div>` : ""}
        ${C.metrics([
          { k: `Total pay ${y.year}`, v: kmoney(y.total), s: `${num(y.n)} people paid` },
          { k: "Overtime", v: kmoney(y.overtime), s: `${share(y.overtime, y.total)} of pay` },
          { k: "Police details", v: kmoney(y.detail), s: `${share(y.detail, y.total)} of pay` },
          { k: "Paid $200k or more", v: num(p.bands.filter((b) => /200k to|300k/.test(b.band)).reduce((a, b) => a + b.n, 0)) },
        ])}
        <div class="grid2">
          ${section("Pay by year", C.stackedBars(good.map((r) => ({ x: r.year, parts: [r.regular, r.overtime, r.detail, Math.max(0, r.total - r.regular - r.overtime - r.detail)] })),
            [{ label: "Regular", color: "var(--bar)" }, { label: "Overtime", color: "var(--now)" }, { label: "Details", color: "var(--warn)" }, { label: "Other", color: "var(--bar-2)" }],
            { fmtY: kmoney, height: 190 }), { right: esc(note) })}
          ${section("How many people earn what", C.barList(p.bands.map((b) => ({ label: b.band, value: b.n })), { fmt: num }))}
        </div>
        <div class="grid2">
          ${section("Biggest departments", C.barList(p.departments.slice(0, 15).map((d) => ({ label: d.name, sub: `${num(d.people)} people`, value: d.total, key: d.name })), { fmt: kmoney }), { id: "x-depts", right: "Click to filter the list below" })}
          ${section("Most overtime", C.barList([...p.departments].sort((a, b) => b.overtime - a.overtime).slice(0, 15)
            .map((d) => ({ label: d.name, sub: `${share(d.overtime, d.total)} of the department's pay`, value: d.overtime, key: d.name, color: "var(--now)" })), { fmt: kmoney }), { id: "x-ot" })}
        </div>
        ${section("Highest paid", `
          <div class="controls" style="position:static;padding:0 0 8px">
            <label class="field" style="flex:1;max-width:420px"><i class="ph-light ph-magnifying-glass"></i><input id="x-who" placeholder="Name, title or department" spellcheck="false" autocomplete="off" value="${esc(S.who || "")}"></label>
            <span id="x-deptchip"></span>
          </div><div id="x-earn"></div>`, { right: "Top 300 for the filter" })}`;
      const drawEarners = async () => {
        const box = $("#x-earn", body());
        $("#x-deptchip", body()).innerHTML = S.dept ? `<button class="chip on" type="button" id="x-clear">${esc(S.dept)} <i class="ph-light ph-x"></i></button>` : "";
        $("#x-clear", body())?.addEventListener("click", () => { S.dept = null; save(); drawEarners(); });
        box.innerHTML = loading();
        const rows = await api.q("earners", { year: p.year, text: S.who || "", dept: S.dept || null });
        C.mountTable(box, rows, [
          { label: "Name", value: (r) => r.name },
          { label: "Title", value: (r) => r.title || "" },
          { label: "Department", value: (r) => r.department || "" },
          { label: "Regular", value: (r) => money(r.regular), sort: (r) => r.regular, right: true },
          { label: "Overtime", value: (r) => money(r.overtime), sort: (r) => r.overtime, right: true },
          { label: "Details", value: (r) => money(r.detail), sort: (r) => r.detail, right: true },
          { label: "Total", value: (r) => money(r.total), sort: (r) => r.total, right: true },
        ], { sort: [6, -1], limit: 25, empty: "No one matches" });
      };
      const setDept = (name) => { S.dept = name; save(); drawEarners(); $("#x-earn", body()).scrollIntoView({ block: "nearest" }); };
      body().querySelectorAll("#x-depts [data-key], #x-ot [data-key]").forEach((b) => b.addEventListener("click", () => setDept(b.dataset.key)));
      $("#x-who", body()).addEventListener("input", debounce((e) => { S.who = e.target.value; save(); drawEarners(); }));
      drawEarners();
    }

    // ---------- 311 ----------
    async function draw311() {
      body().innerHTML = loading("Counting a year of 311 requests");
      const r = await api.q("requests");
      const months = r.monthly.slice(0, -1); // the current month is partial
      const last12 = months.slice(-12).reduce((a, m) => a + m.cases, 0);
      const closed = r.topics.filter((t) => t.closedN >= 50);
      body().innerHTML = `
        ${C.metrics([
          { k: "Requests in the last year", v: num(r.range.n), s: `${fdate(r.range.first)} to ${fdate(r.range.last)}` },
          { k: "Still open", v: num(r.range.open), s: `${share(r.range.open, r.range.n)} of them` },
          { k: "Handled on time", v: share(r.range.on_time, r.range.n), s: "by the city's own target" },
          { k: "Busiest neighborhood", v: esc(r.neighborhoods[0]?.name || ""), s: `${num(r.neighborhoods[0]?.n)} requests` },
        ])}
        ${section("Requests by month", C.lineChart([{ name: "Requests", color: "var(--accent)", points: months.map((m, i) => [i, m.cases]) }],
          { fmtY: num, unit: "", yLabel: "requests", fmtX: (i) => (months[i] ? monthLabel(months[i].month) : ""), height: 180, area: true }),
          { right: `${num(last12)} in the last 12 full months. The old and new 311 systems are added together` })}
        <div class="grid2">
          ${section("Most common requests", C.barList(r.topics.slice(0, 15).map((t) => ({ label: t.name, value: t.n, sub: t.open ? `${num(t.open)} open` : "" })), { fmt: num }))}
          ${section("By neighborhood", C.barList(r.neighborhoods.slice(0, 20).map((h) => ({ label: h.name, value: h.n, sub: `${share(h.late, h.n)} late` })), { fmt: num }))}
        </div>
        ${section("How long requests take to close", `<div id="x-close"></div>`, { right: "Median time from opened to closed, request types with 50 or more closed cases" })}`;
      C.mountTable($("#x-close", body()), closed, [
        { label: "Request", value: (t) => t.name },
        { label: "Requests", value: (t) => num(t.n), sort: (t) => t.n, right: true },
        { label: "Closed", value: (t) => num(t.closedN), sort: (t) => t.closedN, right: true },
        { label: "Still open", value: (t) => num(t.open), sort: (t) => t.open, right: true },
        { label: "Late", value: (t) => share(t.late, t.n), sort: (t) => t.late / t.n, right: true },
        { label: "Median to close", value: (t) => days(t.medianDays), sort: (t) => t.medianDays, right: true },
      ], { sort: [5, -1], limit: 20 });
    }

    // ---------- City Council ----------
    async function drawCouncil() {
      const c = await api.q("council", { term: S.term });
      S.term = c.term; save();
      pick().innerHTML = select("x-term", c.terms.map((t) => [t.term, `${t.term} to ${t.term + 1} council`]), c.term);
      $("#x-term", el).addEventListener("change", (e) => { S.term = +e.target.value; save(); draw(); });
      // Hide members who only show up for a few roll calls at the edge of a term
      const people = c.people.filter((p) => p.votes + p.absent >= Math.max(5, c.calls * 0.2));
      const pairRate = (a, b) => { if (a === b) return 1; const p = c.pairs.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a)); return p ? p.rate : null; };
      const order = [...c.members].sort((a, b) => (people.find((p) => p.name === a)?.losing || 0) - (people.find((p) => p.name === b)?.losing || 0));
      const grid = c.members.length >= 2 ? `<div style="overflow-x:auto"><table class="t" style="font-size:11px"><thead><tr><th></th>${order.map((m) => `<th class="r" style="writing-mode:vertical-rl;transform:rotate(180deg);height:90px">${esc(m)}</th>`).join("")}</tr></thead><tbody>
        ${order.map((a) => `<tr><td>${esc(a)}</td>${order.map((b) => { const r = pairRate(a, b); return `<td class="r" data-tip="${esc(`${a} and ${b}`)}${r == null ? "" : `. Same vote ${Math.round(r * 100)}% of the time`}" style="background:${r == null ? "transparent" : C.ramp(Math.max(0, (r - 0.4) / 0.6))};color:${r != null && r > 0.8 ? "var(--card, #fff)" : "inherit"}">${r == null ? "" : Math.round(r * 100)}</td>`; }).join("")}</tr>`).join("")}
        </tbody></table></div>` : `<div class="d-sub" style="padding:8px">Not enough split votes this term</div>`;
      body().innerHTML = `
        ${c.term >= 2024 ? `<div class="note">The council's roll call file stops in March 2024, so this term is short.</div>` : ""}
        ${C.metrics([
          { k: "Roll calls", v: num(c.calls), s: `${c.term} to ${c.term + 1}` },
          { k: "Split votes", v: num(c.contested), s: `${share(c.contested, c.calls)} had at least one no` },
        ])}
        ${section("How often each pair votes together", grid, { right: "split votes only. Darker means more alike" })}
        ${section("Split votes", `<div id="x-split"></div>`)}`;
      C.mountTable($("#x-split", body()), c.recent, [
        { label: "Date", value: (r) => fdate(r.date), sort: (r) => r.date },
        { label: "Docket", value: (r) => r.docket || "" },
        { label: "What", html: (r) => `<span title="${esc(r.subject)}">${esc(r.subject.length > 180 ? `${r.subject.slice(0, 180)}…` : r.subject)}</span>` },
        { label: "Yes", value: (r) => r.yeas, sort: (r) => r.yeas, right: true },
        { label: "No", value: (r) => r.nays, sort: (r) => r.nays, right: true },
        { label: "Voted no", value: (r) => r.no.join(", ") },
      ], { sort: [0, -1], limit: 15 });
    }

    // ---------- City budget ----------
    async function drawBudget() {
      const b = await api.q("cityBudget");
      const total = (k) => b.cabinets.reduce((a, c) => a + (c[k] || 0), 0);
      const cap = b.capital.reduce((a, p) => a + (p.total || 0), 0);
      const byHood = new Map(); for (const p of b.capital) byHood.set(p.neighborhood || "Unknown", (byHood.get(p.neighborhood || "Unknown") || 0) + (p.total || 0));
      const byStatus = new Map(); for (const p of b.capital) byStatus.set(p.status || "Unknown", (byStatus.get(p.status || "Unknown") || 0) + (p.total || 0));
      body().innerHTML = `
        ${C.metrics([
          { k: "Operating budget FY27", v: kmoney(total("fy27")), s: `${total("fy26") ? `${total("fy27") >= total("fy26") ? "+" : ""}${pct(((total("fy27") - total("fy26")) / total("fy26")) * 100)}` : ""} from FY26` },
          { k: "Spent FY25", v: kmoney(total("fy25")) },
          { k: "Capital projects", v: num(b.capital.length), s: `${kmoney(cap)} in total project budgets` },
        ])}
        ${section("Operating budget by cabinet", C.stackedBars(["fy24", "fy25", "fy26", "fy27"].map((k) => ({ x: k, parts: b.cabinets.slice(0, 7).map((c) => c[k] || 0).concat([b.cabinets.slice(7).reduce((a, c) => a + (c[k] || 0), 0)]) })),
          b.cabinets.slice(0, 7).map((c, i) => ({ label: c.name, color: ["var(--bar)", "var(--now)", "var(--good)", "var(--warn)", "var(--bar-2)", "var(--ind)", "var(--accent)"][i] })).concat([{ label: "Everything else", color: "var(--faint)" }]),
          { fmtY: kmoney, fmtX: (k) => ({ fy24: "FY24 spent", fy25: "FY25 spent", fy26: "FY26 budget", fy27: "FY27 budget" }[k]), height: 200 }))}
        <div class="grid2">
          ${section("Biggest departments FY27", C.barList(b.departments.slice(0, 15).map((d) => ({ label: d.name, sub: d.cabinet, value: d.fy27 })), { fmt: kmoney }))}
          ${section("By kind of expense FY27", C.barList(b.kinds.map((k) => ({ label: k.name, value: k.fy27, sub: k.fy26 ? `${k.fy27 >= k.fy26 ? "+" : ""}${pct(((k.fy27 - k.fy26) / k.fy26) * 100)}` : "" })), { fmt: kmoney }))}
        </div>
        <div class="grid2">
          ${section("Capital projects by neighborhood", C.barList([...byHood].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([n, v]) => ({ label: n, value: v })), { fmt: kmoney }))}
          ${section("Capital projects by status", C.barList([...byStatus].sort((a, b) => b[1] - a[1]).map(([n, v]) => ({ label: n, value: v })), { fmt: kmoney }))}
        </div>
        ${section("Capital projects", `<div id="x-cap"></div>`)}`;
      C.mountTable($("#x-cap", body()), b.capital, [
        { label: "Project", html: (p) => `<span title="${esc(p.scope || "")}">${esc(p.name)}</span>` },
        { label: "Department", value: (p) => p.department || "" },
        { label: "Neighborhood", value: (p) => p.neighborhood || "" },
        { label: "Status", value: (p) => p.status || "" },
        { label: "Budget", value: (p) => kmoney(p.total), sort: (p) => p.total, right: true },
      ], { sort: [4, -1], limit: 20 });
    }

    // ---------- Checkbook ----------
    async function drawCheckbook() {
      const k = await api.q("checkbook", { fy: S.checkFy });
      S.checkFy = k.fy; save();
      pick().innerHTML = select("x-fy", k.years.map((y) => [y.fy, `Fiscal year ${y.fy}`]), k.fy);
      $("#x-fy", el).addEventListener("change", (e) => { S.checkFy = +e.target.value; save(); draw(); });
      const y = k.years.find((r) => r.fy === k.fy);
      const latest = k.years[k.years.length - 1];
      body().innerHTML = `
        ${C.metrics([
          { k: `Paid out FY${String(k.fy).slice(2)}`, v: kmoney(y.total), s: `${num(y.n)} payments` },
          { k: "Biggest vendor", v: esc(k.vendors[0]?.name || ""), s: kmoney(k.vendors[0]?.total) },
          { k: "Biggest department", v: esc(k.departments[0]?.name || ""), s: kmoney(k.departments[0]?.total) },
        ])}
        ${k.fy === latest.fy ? `<div class="note">FY${String(k.fy).slice(2)} is still in progress, so its totals are partial.</div>` : ""}
        <div class="grid2">
          ${section("Paid by month", C.stackedBars(k.months.map((m) => ({ x: m.month, parts: [m.total] })), [{ label: "Paid", color: "var(--bar)" }], { fmtY: kmoney, height: 180 }), { right: "fiscal year starts in July" })}
          ${section("What it pays for", C.barList(k.accounts.map((a) => ({ label: a.name, value: a.total })), { fmt: kmoney }))}
        </div>
        <div class="grid2">
          ${section("Top vendors", C.barList(k.vendors.slice(0, 20).map((v) => ({ label: v.name, sub: `${num(v.payments)} payments`, value: v.total, key: v.name })), { fmt: kmoney }), { id: "x-vend", right: "Click a vendor for its payments" })}
          ${section("By department", C.barList(k.departments.slice(0, 20).map((v) => ({ label: v.name, sub: `${num(v.payments)} payments`, value: v.total })), { fmt: kmoney }))}
        </div>
        <div id="x-vendor"></div>`;
      body().querySelectorAll("#x-vend [data-key]").forEach((b) => b.addEventListener("click", async () => {
        const box = $("#x-vendor", body());
        box.innerHTML = section(b.dataset.key, `<div id="x-pay">${loading()}</div>`, { right: `FY${String(k.fy).slice(2)}, largest 200 payments` });
        box.scrollIntoView({ block: "nearest" });
        const rows = await api.q("vendor", { name: b.dataset.key, fy: k.fy });
        C.mountTable($("#x-pay", box), rows, [
          { label: "Entered", value: (r) => r.entered },
          { label: "Department", value: (r) => r.dept || "" },
          { label: "For", value: (r) => r.account || "" },
          { label: "Amount", value: (r) => money(r.amount), sort: (r) => r.amount, right: true },
        ], { sort: [3, -1], limit: 25 });
      }));
    }

    draw();
  }

  window.Atlas.register({ id: "boston", label: "Boston", icon: "city", order: 50, needs: ["boston"], render });
})();
