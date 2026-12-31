// Congress tab: the 118th and 119th Congresses with Massachusetts' delegation
// up front. Three views: the delegation, roll call votes, and bills.
"use strict";

(() => {
  const { $, esc, num, pct, fdate, partyDot, loading, error, section, seg, wireSeg, debounce, link } = window.UI;
  const C = window.Charts;
  const PC = C.PARTY;
  const STATUS = [["introduced", "Introduced"], ["reported", "Reported by committee"], ["passed", "Passed a chamber"], ["president", "Sent to the President"], ["law", "Became law"]];
  const SLABEL = Object.fromEntries(STATUS);
  const SPILL = { introduced: "s-filed", reported: "s-reported", passed: "s-first", president: "s-enacted", law: "s-law" };
  const TYPE = { hr: "H.R.", s: "S.", hres: "H.Res.", sres: "S.Res.", hjres: "H.J.Res.", sjres: "S.J.Res.", hconres: "H.Con.Res.", sconres: "S.Con.Res." };
  const billNo = (b) => `${TYPE[String(b.type).toLowerCase()] || b.type} ${b.number}`;
  const ord = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
  const pdot = (c) => `<span class="party ${c || "I"}"></span>`;
  const pill = (s) => `<span class="pill ${SPILL[s] || ""}">${esc(SLABEL[s] || s)}</span>`;
  const seat = (m) => (m.chamber === "senate" ? "Senator" : `MA-${String(m.district).padStart(2, "0")}`);
  const short = (s, n = 120) => (s && s.length > n ? `${s.slice(0, n - 1).trim()}...` : s || "");
  const stripHtml = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

  async function render(el, api) {
    const S = Object.assign({ congress: 119, chamber: "house", view: "delegation", q: "", status: "", area: "", ma: false }, api.load("state", {}));
    const save = () => api.save("state", { congress: S.congress, chamber: S.chamber, view: S.view, q: S.q, status: S.status, area: S.area, ma: S.ma });

    el.innerHTML = `
      <div class="controls">
        ${seg("c-congress", [[119, "119th, 2025 to 2026"], [118, "118th, 2023 to 2024"]], S.congress)}
        ${seg("c-view", [["delegation", "Massachusetts"], ["votes", "Roll calls"], ["bills", "Bills"]], S.view)}
        <span id="c-chbox">${seg("c-chamber", [["house", "House"], ["senate", "Senate"]], S.chamber)}</span>
        <span class="spacer"></span><span class="label">Source: Congress.gov, House Clerk, Voteview</span>
      </div>
      <div id="c-body">${loading()}</div>`;
    wireSeg(el, "c-congress", (v) => { S.congress = +v; S.voteId = null; S.billId = null; save(); draw(); });
    wireSeg(el, "c-view", (v) => { S.view = v; save(); draw(); });
    wireSeg(el, "c-chamber", (v) => { S.chamber = v; S.voteId = null; save(); draw(); });

    const body = () => $("#c-body", el);

    async function draw() {
      $("#c-chbox", el).style.display = S.view === "bills" ? "none" : "";
      body().innerHTML = loading(S.view === "delegation" ? "Working out party unity" : "Loading");
      try {
        if (S.view === "delegation") await drawDelegation();
        else if (S.view === "votes") await drawVotes();
        else await drawBills();
      } catch (err) { body().innerHTML = error(err); }
    }

    // ---------------------------------------------------------- delegation
    async function drawDelegation() {
      const [ov, del, un, sp] = await Promise.all([
        api.q("overview", { congress: S.congress }), api.q("delegation", { congress: S.congress }),
        api.q("unity", { congress: S.congress, chamber: S.chamber }), api.q("maSplits", { congress: S.congress, chamber: S.chamber }),
      ]);
      const members = del.filter((m) => m.chamber === S.chamber);
      const chamberName = S.chamber === "senate" ? "Senate" : "House";

      // Unity distribution: members per 2-point bucket from 80 to 100, by party
      const lo = 80, step = 2;
      const bins = [];
      for (let x = lo; x < 100; x += step) bins.push({ x, parts: [0, 0] });
      for (const m of un.members) {
        const i = Math.max(0, Math.min(bins.length - 1, Math.floor((Math.max(m.pct, lo) - lo) / step)));
        bins[i].parts[m.party === "R" ? 1 : 0]++;
      }
      const meds = ["D", "R"].map((p) => {
        const v = un.members.filter((m) => (p === "D" ? m.party !== "R" : m.party === "R")).map((m) => m.pct).sort((a, b) => a - b);
        return v.length ? v[Math.floor(v.length / 2)] : null;
      });
      const ranked = [...un.members].sort((a, b) => a.pct - b.pct);
      const rankOf = (b) => ranked.findIndex((m) => m.bioguide === b) + 1;

      body().innerHTML = `
        ${C.metrics([
          { k: `Bills and resolutions, ${ord(S.congress)}`, v: num(ov.bills), s: `${num(ov.laws)} became law` },
          { k: "House roll calls", v: num(ov.houseVotes) },
          { k: "Senate roll calls", v: num(ov.senateVotes) },
          { k: `Party-line ${chamberName} votes`, v: num(un.partyLine), s: `${pct((100 * un.partyLine) / Math.max(1, un.total), 0)} of roll calls` },
          { k: "Massachusetts splits", v: num(sp.votes.length), s: `${chamberName} votes where the delegation divided` },
        ])}
        ${section(`Massachusetts in the ${chamberName}`, `<div class="cards" style="grid-template-columns:repeat(auto-fill,minmax(250px,1fr))">${members.map((m) => memberCard(m, rankOf(m.bioguide), ranked.length)).join("")}</div>`,
          { right: countNote(members) })}
        <div class="grid2">
          ${section("Party unity across the chamber", C.stackedBars(bins.map((b) => ({ x: b.x, parts: b.parts })),
            [{ label: "Democrats and independents", color: PC.D }, { label: "Republicans", color: PC.R }],
            { fmtX: (x) => `${x}%`, fmtY: num, height: 190 })
            + `<p class="lede" style="margin-top:8px">How often each member voted with their party on the ${num(un.partyLine)} party-line roll calls. Median Democrat ${pct(meds[0])}, median Republican ${pct(meds[1])}. Members below 80% are counted in the first bar.</p>`)}
        </div>
        ${section("Most recent votes where the delegation split", `<div id="c-splits"></div>`, { right: "click a vote for the full tally" })}
        <div id="c-vote"></div>`;
      C.mountTable($("#c-splits", body()), sp.votes, [
        { label: "Date", value: (v) => fdate(v.date), sort: (v) => v.date },
        { label: "Vote", html: (v) => `${esc(short(v.bill_title || v.description || v.question, 90))}<div class="sub">${esc(v.question || "")}. ${esc(v.result || "")}</div>` },
        { label: "Yes", html: (v) => `<span class="sub">${esc(v.yeas || "")}</span>` },
        { label: "No", html: (v) => `<span class="sub">${esc(v.nays || "")}</span>` },
      ], { sort: [0, -1], limit: 12, onRow: (v) => openVote(v.id) });
      if (S.voteId) openVote(S.voteId, true);
    }

    // Where the bill counts on the cards come from, said plainly when they're partial
    function countNote(members) {
      if (!members.length) return "";
      if (members.every((m) => m.countSource === "member")) {
        const asOf = members.map((m) => m.countsAsOf).filter(Boolean).sort()[0];
        const gaps = members.filter((m) => !m.countsComplete).length;
        return `Bill counts from each member's Congress.gov record${asOf ? `, ${fdate(asOf.slice(0, 10))}` : ""}${gaps ? `. ${gaps} record${gaps > 1 ? "s" : ""} didn't list in full` : ""}`;
      }
      return "Bill counts here cover only bills with full details loaded, so they run low. Run the Congress loader to fill them in";
    }

    function memberCard(m, rank, of) {
      const comm = m.committees.slice(0, 4).map((c) => `<span class="chip">${esc(c.name.replace(/^(House|Senate) Committee on /, ""))}${c.title ? `<span class="sub">${esc(c.title)}</span>` : ""}</span>`).join("");
      return `<div class="card" style="padding:12px 14px">
        <div style="display:flex;gap:10px;align-items:center">
          <div style="min-width:0"><div style="font-weight:600">${partyDot(m.partyName)}${link(m.website, m.name)}</div>
          <div class="d-sub" style="font-size:12px">${esc(seat(m))}. ${esc(m.partyName || "")}${m.current ? "" : ". Not serving now"}</div></div>
        </div>
        <dl class="kv" style="grid-template-columns:1fr auto;margin:10px 0 8px;font-size:12px">
          <dt>Votes with party</dt><dd>${m.unity == null ? "" : `${pct(m.unity)}`}</dd>
          <dt>Bills sponsored</dt><dd>${m.countSource === "member" ? "" : "at least "}${num(m.sponsored)}${m.laws ? `, ${num(m.laws)} became law` : ""}</dd>
          <dt>Cosponsored</dt><dd>${m.countSource === "member" ? "" : "at least "}${num(m.cosponsored)}</dd>
        </dl>
        <div class="chips">${comm}${m.committees.length > 4 ? `<span class="chip clear">${m.committees.length - 4} more</span>` : ""}</div>
      </div>`;
    }

    // ---------------------------------------------------------- votes
    async function drawVotes() {
      const [months, closest] = await Promise.all([
        api.q("byMonth", { congress: S.congress, chamber: S.chamber }), api.q("closest", { congress: S.congress, chamber: S.chamber, limit: 120 }),
      ]);
      const total = months.reduce((a, m) => a + m.n, 0), close = months.reduce((a, m) => a + m.close, 0);
      const busiest = [...months].sort((a, b) => b.n - a.n)[0];
      const ties = closest.filter((v) => v.yea === v.nay).length;
      const MON = window.UI.MON;
      const fm = (m) => { const [y, mo] = String(m).split("-"); return `${MON[+mo - 1]} ${y.slice(2)}`; };
      body().innerHTML = `
        ${C.metrics([
          { k: "Roll calls", v: num(total) },
          { k: "Decided by 10 votes or fewer", v: num(close), s: `${pct((100 * close) / Math.max(1, total), 0)} of them` },
          { k: "Exact ties", v: num(ties) },
          busiest && { k: "Busiest month", v: fm(busiest.month), s: `${num(busiest.n)} roll calls` },
        ])}
        ${section("Roll calls by month", C.stackedBars(months.map((m) => ({ x: m.month, parts: [m.close, m.n - m.close] })),
          [{ label: "Within 10 votes", color: "var(--now)" }, { label: "Wider margin", color: "var(--bar)" }], { fmtX: fm, fmtY: num, height: 180 }))}
        <div class="grid2">
          ${section("Closest votes", `<div id="c-closest"></div>`, { right: "click a vote for the full tally" })}
          <div id="c-vote"><section class="sec"><h3>Vote detail</h3><div class="chart"><div class="d-sub" style="padding:8px">Pick a vote to see how each party and Massachusetts voted</div></div></section></div>
        </div>`;
      C.mountTable($("#c-closest", body()), closest, [
        { label: "Date", value: (v) => fdate(v.date), sort: (v) => v.date },
        { label: "Vote", html: (v) => `${esc(short(v.bill_title || v.description || v.question, 90))}<div class="sub">${esc(v.question || "")}</div>` },
        { label: "Result", value: (v) => v.result || "" },
        { label: "Yea", value: (v) => num(v.yea), sort: (v) => v.yea, right: true },
        { label: "Nay", value: (v) => num(v.nay), sort: (v) => v.nay, right: true },
      ], { limit: 25, onRow: (v) => openVote(v.id) });
      if (S.voteId) openVote(S.voteId, true);
    }

    async function openVote(id, quiet) {
      const box = $("#c-vote", body());
      if (!box) return;
      S.voteId = id;
      box.innerHTML = section("Vote detail", loading());
      try {
        const r = await api.q("vote", { id, chamber: S.chamber });
        const v = r.vote;
        const by = (p, vote) => (r.parties.find((x) => x.party === p && x.vote === vote) || {}).n || 0;
        const parties = ["D", "R", "I"].filter((p) => r.parties.some((x) => x.party === p));
        box.innerHTML = section("Vote detail", `
          <div class="chart" style="padding:12px 14px">
            <div class="eyebrow">${esc(fdate(v.date))}. Roll call ${esc(v.roll)}${v.bill_id ? `. ${link(v.bill_url, v.legislation || v.bill_number || v.bill_id)}` : ""}</div>
            <div class="d-title">${esc(v.bill_title || v.description || v.question)}</div>
            <div class="d-sub">${esc(v.question || "")}. ${esc(v.result || "")}. ${num(v.yea)} to ${num(v.nay)}</div>
            ${C.table(parties.map((p) => ({ p, yea: by(p, "Yea"), nay: by(p, "Nay"), nv: by(p, "Not Voting") + by(p, "Present") })), [
              { label: "Party", html: (x) => `<span class="party ${x.p}"></span>${{ D: "Democrats", R: "Republicans", I: "Independents" }[x.p]}` },
              { label: "Yea", value: (x) => num(x.yea), right: true }, { label: "Nay", value: (x) => num(x.nay), right: true }, { label: "Didn't vote", value: (x) => num(x.nv), right: true },
            ])}
            <h3 style="font-size:11px;font-weight:500;text-transform:uppercase;letter-spacing:0.07em;color:var(--faint);margin:14px 0 6px">Massachusetts</h3>
            <div class="chips">${r.ma.map((m) => `<span class="chip">${pdot(m.party)}${esc(m.name)}<span class="sub">${esc(m.vote)}</span></span>`).join("") || `<span class="d-sub">No Massachusetts members recorded</span>`}</div>
            ${v.source ? `<p class="lede" style="margin-top:10px">${link(v.source, "Official record")}</p>` : ""}
          </div>`);
        if (!quiet) box.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } catch (err) { box.innerHTML = section("Vote detail", error(err)); }
    }

    // ---------------------------------------------------------- bills
    async function drawBills() {
      const st = await api.q("billStats", { congress: S.congress });
      const by = Object.fromEntries(st.byStatus.map((s) => [s.status, s.n]));
      const total = st.byStatus.reduce((a, s) => a + s.n, 0);
      // Each stage counts bills that got at least that far
      const reached = STATUS.map(([k], i) => STATUS.slice(i).reduce((a, [kk]) => a + (by[kk] || 0), 0));
      // Introduction dates arrive with bill details; until nearly every bill has
      // one, chart the latest action date, which every bill has
      const introduced = st.total && st.withIntroduced >= 0.95 * st.total;
      const monthBars = (rows) => C.stackedBars(rows.map((m) => ({ x: m.month, parts: [m.n] })), [{ label: "Bills and resolutions", color: "var(--bar)" }],
        { fmtX: (m) => { const [y, mo] = String(m).split("-"); return `${window.UI.MON[+mo - 1]} ${y.slice(2)}`; }, fmtY: num, height: 170 });
      body().innerHTML = `
        <div class="stages" id="c-stages">${STATUS.map(([k, l], i) => `<button type="button" data-s="${k}" class="${S.status === k ? "on" : ""}"><span class="n">${num(reached[i])}</span><span class="l">${esc(i ? `${l} or further` : "All bills and resolutions")}</span></button>`).join("")}</div>
        <p class="lede">Where each bill got to, from its latest action on Congress.gov. Click a stage to list bills that stopped there.</p>
        <div class="grid2">
          ${introduced
            ? section("Bills introduced by month", monthBars(st.byMonth), { right: st.withIntroduced < st.total ? `${num(st.withIntroduced)} of ${num(st.total)} bills have an introduction date loaded` : "" })
            : section("Bills by month of their latest action", monthBars(st.byActionMonth), { right: `introduction dates are loaded for only ${num(st.withIntroduced)} of ${num(st.total)} bills` })}
          ${section("Policy areas", C.barList(st.areas.slice(0, 12).map((a) => ({ label: a.area, value: a.n, key: a.area, sub: a.laws ? `${a.laws} law${a.laws > 1 ? "s" : ""}` : "" })), { sel: S.area }),
            { id: "c-areas", right: st.withArea >= st.total ? "" : `covers the ${num(st.withArea)} of ${num(st.total)} bills with a policy area loaded` })}
        </div>
        <div class="controls" style="position:static;margin-top:16px">
          <label class="field grow"><i class="ph-light ph-magnifying-glass"></i><input id="c-q" placeholder="Search titles and summaries, or a number like H.R. 1" value="${esc(S.q)}" spellcheck="false"></label>
          <button type="button" class="btn${S.ma ? " on" : ""}" id="c-ma">Massachusetts sponsors</button>
          <span id="c-chips"></span>
        </div>
        <div class="grid2" style="align-items:start">
          <div><div class="count" id="c-count"></div><div id="c-list">${loading()}</div></div>
          <div id="c-bill"><section class="sec" style="margin-top:0"><h3>Bill</h3><div class="chart"><div class="d-sub" style="padding:8px">Pick a bill to see its sponsor, cosponsors, actions and votes</div></div></section></div>
        </div>`;
      const b = body();
      $("#c-stages", b).addEventListener("click", (e) => { const x = e.target.closest("button[data-s]"); if (!x) return; S.status = S.status === x.dataset.s ? "" : x.dataset.s; save(); drawBills(); });
      $("#c-areas", b).addEventListener("click", (e) => { const x = e.target.closest("[data-key]"); if (!x) return; S.area = S.area === x.dataset.key ? "" : x.dataset.key; save(); drawBills(); });
      $("#c-ma", b).addEventListener("click", () => { S.ma = !S.ma; save(); drawBills(); });
      $("#c-q", b).addEventListener("input", debounce((e) => { S.q = e.target.value; save(); list(); }, 250));
      const chips = [S.status && `<span class="chip on">${esc(SLABEL[S.status])}<button type="button" data-clear="status"><i class="ph-light ph-x"></i></button></span>`,
        S.area && `<span class="chip on">${esc(S.area)}<button type="button" data-clear="area"><i class="ph-light ph-x"></i></button></span>`].filter(Boolean).join("");
      $("#c-chips", b).innerHTML = `<span class="chips">${chips}</span>`;
      $("#c-chips", b).addEventListener("click", (e) => { const x = e.target.closest("[data-clear]"); if (!x) return; S[x.dataset.clear] = ""; save(); drawBills(); });
      await list();
      if (S.billId) openBill(S.billId, true);
    }

    let listSeq = 0;
    async function list() {
      const b = body(), seq = ++listSeq;
      const box = $("#c-list", b);
      if (!box) return;
      try {
        const r = await api.q("bills", { congress: S.congress, q: S.q, status: S.status, area: S.area, ma: S.ma, kinds: S.q ? "all" : "laws", limit: 300 });
        if (seq !== listSeq) return;
        $("#c-count", b).innerHTML = `<span>${num(r.total)} ${r.total === 1 ? "bill" : "bills"}${S.q ? "" : ", bills and joint resolutions only"}</span><span>newest action first${r.total > r.rows.length ? `, first ${num(r.rows.length)}` : ""}</span>`;
        C.mountTable(box, r.rows, [
          { label: "Bill", html: (x) => `<b style="white-space:nowrap">${esc(billNo(x))}</b><div class="sub">${esc(fdate(x.latest_action_date))}</div>`, sort: (x) => x.number },
          { label: "Title", html: (x) => `${esc(short(x.title, 110))}<div class="sub">${x.sponsor ? `${pdot(x.sponsor_party)}${esc(x.sponsor)}, ${esc(x.sponsor_state || "")}` : esc(short(x.latest_action, 90))}</div>` },
          { label: "Status", html: (x) => pill(x.status), sort: (x) => STATUS.findIndex(([k]) => k === x.status) },
        ], { limit: 40, onRow: (x) => openBill(x.id), empty: "No bills match" });
      } catch (err) { box.innerHTML = error(err); }
    }

    async function openBill(id, quiet) {
      const box = $("#c-bill", body());
      if (!box) return;
      S.billId = id;
      box.innerHTML = section("Bill", loading());
      try {
        const r = await api.q("bill", { id });
        const b = r.bill;
        const cos = r.cosponsors.filter((c) => !c.withdrawn);
        const cosParty = ["D", "R", "I"].map((p) => [p, cos.filter((c) => c.party === p).length]).filter(([, n]) => n);
        const summary = r.summary ? stripHtml(r.summary.text) : stripHtml(b.latest_summary);
        box.innerHTML = `<section class="sec" style="margin-top:0"><h3>Bill<span class="hint">${link(b.url, "Congress.gov")}</span></h3><div class="chart" style="padding:14px 16px">
          <div class="eyebrow">${esc(billNo(b))}. ${esc(ord(b.congress))} Congress ${pill(b.status)}</div>
          <div class="d-title">${esc(b.title)}</div>
          ${r.sponsor ? `<div class="d-sub">${pdot(r.sponsor.party)}Sponsored by ${esc(r.sponsor.name)}, ${esc(r.sponsor.state || "")}${b.introduced_date ? `. Introduced ${esc(fdate(b.introduced_date))}` : ""}</div>` : ""}
          <dl class="kv" style="margin-top:10px">
            <dt>Latest action</dt><dd>${esc(b.latest_action || "")}<span class="sub" style="color:var(--faint)"> ${esc(fdate(b.latest_action_date))}</span></dd>
            ${b.policy_area ? `<dt>Policy area</dt><dd>${esc(b.policy_area)}</dd>` : ""}
            ${b.law_number ? `<dt>Law</dt><dd>${esc(b.law_number)}</dd>` : ""}
            ${cos.length && !r.cosponsorsPartial ? `<dt>Cosponsors</dt><dd>${num(cos.length)}: ${cosParty.map(([p, n]) => `${pdot(p)}${num(n)}`).join(" ")}</dd>` : b.cosponsor_count != null ? `<dt>Cosponsors</dt><dd>${num(b.cosponsor_count)}</dd>` : cos.length ? `<dt>Massachusetts cosponsors</dt><dd>${num(cos.length)}</dd>` : ""}
          </dl>
          ${!r.detailed ? `<div class="note" style="margin-top:10px"><i class="ph-light ph-info"></i><span>Actions, summary and the full cosponsor list for this bill aren't loaded yet${cos.length ? `. The cosponsors shown are only the Massachusetts members who signed on` : ""}. The loader adds details in batches.</span></div>` : ""}
          ${summary ? `<h3 style="font-size:11px;font-weight:500;text-transform:uppercase;letter-spacing:0.07em;color:var(--faint);margin:14px 0 6px">Summary${r.summary ? `<span class="hint">${esc(r.summary.action_desc || "")}</span>` : ""}</h3><div class="billtext" style="max-height:220px;font-size:12px">${esc(summary)}</div>` : ""}
          ${r.subjects.length ? `<h3 style="font-size:11px;font-weight:500;text-transform:uppercase;letter-spacing:0.07em;color:var(--faint);margin:14px 0 6px">Subjects</h3><div class="chips">${r.subjects.slice(0, 24).map((s) => `<span class="chip">${esc(s)}</span>`).join("")}</div>` : ""}
          ${r.votes.length ? `<h3 style="font-size:11px;font-weight:500;text-transform:uppercase;letter-spacing:0.07em;color:var(--faint);margin:14px 0 6px">Roll calls</h3>${C.table(r.votes, [
            { label: "Date", value: (v) => fdate(v.date) }, { label: "Chamber", value: (v) => (v.chamber === "senate" ? "Senate" : "House") },
            { label: "Question", value: (v) => `${v.question || ""}. ${v.result || ""}` }, { label: "Tally", value: (v) => `${num(v.yea)} to ${num(v.nay)}`, right: true },
          ])}` : ""}
          ${r.actions.length ? `<h3 style="font-size:11px;font-weight:500;text-transform:uppercase;letter-spacing:0.07em;color:var(--faint);margin:14px 0 6px">Actions</h3>${C.table(r.actions.slice(0, 30), [
            { label: "Date", value: (a) => fdate(a.date) }, { label: "Action", value: (a) => a.text },
          ])}` : ""}
          ${cos.length ? `<h3 style="font-size:11px;font-weight:500;text-transform:uppercase;letter-spacing:0.07em;color:var(--faint);margin:14px 0 6px">${r.cosponsorsPartial ? "Massachusetts cosponsors" : "Cosponsors"}</h3><div class="chips">${cos.slice(0, 60).map((c) => `<span class="chip">${pdot(c.party)}${esc(c.name || c.bioguide)}<span class="sub">${esc(c.state || "")}</span></span>`).join("")}${cos.length > 60 ? `<span class="chip clear">${cos.length - 60} more</span>` : ""}</div>` : ""}
        </div></section>`;
        if (!quiet) box.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } catch (err) { box.innerHTML = section("Bill", error(err)); }
    }

    draw();
  }

  window.Atlas.register({ id: "congress", label: "Congress", icon: "flag", order: 70, needs: ["congress"], render });
})();
