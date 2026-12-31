// State contracts tab: COMMBUYS statewide contracts (who gets the money, what
// for, what ends soon) and the bids open right now.
"use strict";

(() => {
  const { $, esc, num, money, kmoney, fdate, loading, error, section, seg, wireSeg, link, debounce } = window.UI;
  const C = window.Charts;

  async function render(el, api) {
    const S = Object.assign({ view: "contracts" }, api.load("state", {}));
    const save = () => api.save("state", S);
    el.innerHTML = `
      <div class="controls">
        ${seg("k-view", [["contracts", "Statewide contracts"], ["bids", "Open bids"], ["search", "Search"]], S.view === "contract" ? "contracts" : S.view)}
        <span class="spacer"></span><span class="label">Source: COMMBUYS</span>
      </div>
      <div id="k-body">${loading()}</div>`;
    wireSeg(el, "k-view", (v) => { S.view = v; save(); draw(); });
    const body = () => $("#k-body", el);
    let ov = null;
    let back = "contracts";

    const openContract = (id) => { back = S.view === "contract" ? back : S.view; S.view = "contract"; S.id = id; save(); draw(); };
    const contractCols = [
      { label: "Contract", value: (c) => c.description || "" },
      { label: "Vendor", value: (c) => c.vendor },
      { label: "Kind", value: (c) => c.category },
      { label: "Ends", value: (c) => fdate(c.ends), sort: (c) => c.ends },
      { label: "Spent", value: (c) => kmoney(c.spent), sort: (c) => c.spent, right: true },
    ];
    const bidCols = [
      { label: "Bids due", value: (b) => (b.opens ? `${fdate(b.opens)} ${b.opens.slice(11, 16)}` : "No date"), sort: (b) => b.opens || "9999" },
      { label: "Buyer", value: (b) => b.org || "" },
      { label: "What", html: (b) => link(b.url, b.description || b.id) },
      { label: "Status", value: (b) => b.status || "" },
    ];

    async function draw() {
      body().innerHTML = loading();
      try {
        if (S.view === "search") return drawSearch();
        if (S.view === "contract" && S.id) return await drawContract();
        ov = ov || await api.q("overview");
        if (S.view === "bids") return drawBids();
        return drawContracts();
      } catch (err) { body().innerHTML = error(err); }
    }

    function drawContracts() {
      body().innerHTML = `
        ${C.metrics([
          { k: "Statewide contracts", v: num(ov.contracts), s: `${num(ov.vendors)} vendors` },
          { k: "Spent to date", v: kmoney(ov.spent), s: "across their whole terms" },
          { k: "Shared contracts", v: num(ov.multi), s: "open to many vendors, listed as Multiple vendors", tip: "COMMBUYS lists these under the vendor name Solicitation Enabled" },
          { k: "Ending in 12 months", v: num(ov.endingCount), s: "up for rebid soon" },
        ])}
        <div class="grid2">
          ${section("Vendors paid the most", C.barList(ov.topVendors.slice(0, 15).map((v) => ({ label: v.name, sub: `${num(v.n)} contract${v.n === 1 ? "" : "s"}`, value: v.spent })), { fmt: kmoney }))}
          ${section("By kind of contract", C.barList(ov.categories.slice(0, 15).map((c) => ({ label: c.name, sub: `${num(c.n)} contracts`, value: c.spent })), { fmt: kmoney }), { right: "from the contract code, like ITS or FAC" })}
        </div>
        ${section("Largest contracts", `<div id="k-top"></div>`, { right: "Click a contract for details" })}
        ${section("Ending in the next 12 months", `<div id="k-end"></div>`)}`;
      C.mountTable($("#k-top", body()), ov.topContracts, contractCols, { sort: [4, -1], limit: 20, onRow: (c) => openContract(c.id) });
      C.mountTable($("#k-end", body()), ov.ending, contractCols, { sort: [3, 1], limit: 20, onRow: (c) => openContract(c.id), empty: "Nothing ends in the next year" });
    }

    function drawBids() {
      body().innerHTML = `
        ${C.metrics([
          { k: "Bids listed", v: num(ov.bids) },
          { k: "Due from today on", v: num(ov.upcomingCount), s: "the date bids are opened" },
          { k: "Most active buyer", v: esc(ov.bidOrgs[0]?.name || ""), s: `${num(ov.bidOrgs[0]?.n)} bids` },
        ])}
        <div class="grid2">
          ${section("Bids due by week", C.stackedBars(ov.weeks.map((w) => ({ x: w.week, parts: [w.n] })), [{ label: "Bids due", color: "var(--accent)" }],
            { fmtX: (w) => fdate(w).replace(/, \d{4}$/, ""), height: 180 }), { right: "week starting" })}
          ${section("Who is buying", C.barList(ov.bidOrgs.slice(0, 12).map((o) => ({ label: o.name, value: o.n })), { fmt: num }))}
        </div>
        ${section("Due soonest", `<div id="k-bids"></div>`, { right: "Click a title to open it on COMMBUYS" })}`;
      C.mountTable($("#k-bids", body()), ov.upcoming, bidCols, { sort: [0, 1], limit: 30 });
    }

    function drawSearch() {
      body().innerHTML = `
        <div class="controls" style="position:static;padding:0 0 10px">
          <label class="field" style="flex:1;max-width:520px"><i class="ph-light ph-magnifying-glass"></i><input id="k-q" placeholder="Search contracts and bids by vendor, agency, words or id" spellcheck="false" autocomplete="off" value="${esc(S.q || "")}"></label>
        </div>
        <div id="k-results"></div>`;
      const run = debounce(async () => {
        const box = $("#k-results", body());
        const q = $("#k-q", body()).value.trim();
        S.q = q; save();
        if (q.length < 2) { box.innerHTML = `<div class="lede">Try "snow", "Oracle", "MassDOT" or a contract code like ITS75.</div>`; return; }
        box.innerHTML = loading();
        try {
          const r = await api.q("search", { text: q });
          box.innerHTML = `${section(`${num(r.contracts.length)} contracts`, `<div id="k-rc"></div>`)}${section(`${num(r.bids.length)} bids`, `<div id="k-rb"></div>`)}`;
          C.mountTable($("#k-rc", box), r.contracts, contractCols, { sort: [4, -1], limit: 25, onRow: (c) => openContract(c.id), empty: "No contracts match" });
          C.mountTable($("#k-rb", box), r.bids, bidCols, { sort: [0, -1], limit: 25, empty: "No bids match" });
        } catch (err) { box.innerHTML = error(err); }
      });
      $("#k-q", body()).addEventListener("input", run);
      run();
      setTimeout(() => $("#k-q", body())?.focus(), 0);
    }

    async function drawContract() {
      const r = await api.q("contract", { id: S.id });
      const c = r.contract;
      body().innerHTML = `
        <div class="race-head" style="margin:4px 0 10px">
          <button class="btn" type="button" id="k-back"><i class="ph-light ph-arrow-left"></i>Back</button>
          <div class="d-title">${esc(c.description || c.id)}</div>
        </div>
        ${C.metrics([
          { k: "Vendor", v: esc(c.vendor) },
          { k: "Spent to date", v: kmoney(c.spent), s: money(c.spent) },
          { k: "Term", v: `${esc(String(c.begins || "").slice(0, 4))} to ${esc(String(c.ends || "").slice(0, 4))}`, s: `${fdate(c.begins)} to ${fdate(c.ends)}` },
          { k: "Managed by", v: esc(c.org || ""), s: esc(c.category) },
        ])}
        ${section("Details", C.table([
          ["Contract id", link(c.url, c.id)], ["Solicitation", esc(c.bid_id || "")], ["Status", esc(c.status || "")],
        ], [{ label: "", value: (x) => x[0] }, { label: "", html: (x) => x[1] }]), { right: c.url ? link(c.url, "Open on COMMBUYS") : "" })}
        ${r.sameBid.length ? section(`Other vendors on the same solicitation (${num(r.sameBid.length)})`, `<div id="k-sib"></div>`) : ""}
        ${r.sameVendor.length ? section(`Other contracts with ${c.vendor}`, `<div id="k-ven"></div>`) : ""}`;
      $("#k-back", body()).addEventListener("click", () => { S.view = back || "contracts"; save(); el.querySelectorAll("#k-view button").forEach((b) => b.classList.toggle("on", b.dataset.v === S.view)); draw(); });
      C.mountTable($("#k-sib", body()), r.sameBid, contractCols, { sort: [4, -1], limit: 15, onRow: (x) => openContract(x.id) });
      C.mountTable($("#k-ven", body()), r.sameVendor, contractCols, { sort: [4, -1], limit: 15, onRow: (x) => openContract(x.id) });
    }

    draw();
  }

  window.Atlas.register({ id: "contracts", label: "State contracts", icon: "handshake", order: 40, needs: ["ma_contracts"], render });
})();
