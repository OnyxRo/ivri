// Elections tab: results 2000 onward for every state and federal office on the
// Massachusetts ballot. Pick an office, general or primary, and a year.
"use strict";

(() => {
  const { $, esc, num, knum, pct, partyCode, partyDot, loading, error, section, select, seg, wireSeg, link } = window.UI;
  const C = window.Charts;
  const PC = { D: "var(--dem)", R: "var(--rep)", I: "var(--ind)" };
  const PNAME = { D: "Democrats", R: "Republicans", I: "Other and write-in" };
  let shapes = null;

  async function render(el, api) {
    const [opts, mine] = await Promise.all([api.q("options"), api.myDistricts()]);
    const S = Object.assign({ office: "State Representative", stage: "General", year: "" }, api.load("state", {}));
    const save = () => api.save("state", { office: S.office, stage: S.stage, year: S.year });
    // Your member's seat for an office: State Representative is the rep's
    // district, State Senate the senator's
    const mineFor = (office) => (office === "State Representative" ? mine.house : office === "State Senate" ? mine.senate : null);
    // Opens on your district's races: the rep's seat (or the senator's), every year
    S.scope = "all";
    if (mine.house || mine.senate) {
      if (!mineFor(S.office)) S.office = mine.house ? "State Representative" : "State Senate";
      S.scope = "mine"; S.year = "";
    }

    el.innerHTML = `
      <div class="controls">
        ${select("e-office", opts.offices.map((o) => [o.office, o.office]), S.office)}
        ${seg("e-stage", [["General", "General"], ["Primary", "Primaries"]], S.stage)}
        <span id="e-yearbox"></span>
        <span id="e-scopebox"></span>
        <span class="spacer"></span><span class="label" id="e-note"></span>
      </div>
      <div id="e-body">${loading()}</div>`;

    $("#e-office", el).addEventListener("change", (e) => { S.office = e.target.value; S.raceId = null; save(); draw(); });
    wireSeg(el, "e-stage", (v) => { S.stage = v; S.raceId = null; save(); draw(); });

    async function draw() {
      const body = $("#e-body", el);
      body.innerHTML = loading();
      const seat = mineFor(S.office);
      $("#e-scopebox", el).innerHTML = seat ? seg("e-scope", [["mine", seat.name], ["all", "Every district"]], S.scope) : "";
      wireSeg(el, "e-scope", (v) => { S.scope = v; S.raceId = null; draw(); });
      try {
        const [ov, turnout] = await Promise.all([api.q("overview", { office: S.office, stage: S.stage }), api.q("turnout")]);
        const years = ov.years.map((y) => y.year).sort((a, b) => b - a);
        if (S.year && !years.includes(+S.year)) S.year = "";
        $("#e-yearbox", el).innerHTML = select("e-year", [["", "All years"], ...years.map((y) => [y, String(y)])], S.year);
        $("#e-year", el).addEventListener("change", (e) => { S.year = e.target.value; S.raceId = null; save(); draw(); });
        const races = await api.q("races", { office: S.office, stage: S.stage, year: S.year || null });
        drawBody(body, ov, turnout, races);
      } catch (err) { body.innerHTML = error(err); }
    }

    function drawBody(body, ov, turnout, races) {
      const general = S.stage === "General";
      // Even years only for trend charts; specials happen in odd years too
      // and leave out years with only a handful of races so far (a special, or
      // results not posted yet)
      const most = Math.max(0, ...ov.years.map((y) => y.races));
      const trend = ov.years.filter((y) => y.year % 2 === 0 && y.races >= most * 0.5);
      const focus = S.year ? ov.years.find((y) => y.year === +S.year) : trend[trend.length - 1];
      const contested = races.filter((r) => r.contested);
      const closest = contested.filter((r) => r.margin != null).sort((a, b) => a.margin - b.margin);
      // Your district: every race for the seat, newest first
      const seat = S.scope === "mine" ? mineFor(S.office) : null;
      const seatRaces = seat ? races.filter((r) => r.districtKey === seat.key).sort((a, b) => b.year - a.year || Number(a.special) - Number(b.special)) : null;
      $("#e-note", el).textContent = `${num(races.length)} ${races.length === 1 ? "race" : "races"}${S.year ? ` in ${S.year}` : " since 2000"}`;

      // One race a year (statewide offices): show who won, not race counts
      const single = ov.statewide;
      const focusRace = single && focus ? races.find((r) => r.year === focus.year && !r.special) || races.find((r) => r.year === focus.year) : null;
      const tiles = !focus ? "" : single && focusRace ? C.metrics([
        { k: `Winner ${focus.year}`, v: focusRace.first ? `${partyDot(focusRace.first.party)}${esc(focusRace.first.name)}` : "", s: focusRace.first ? esc(focusRace.first.party || "") : "" },
        { k: "Share", v: focusRace.first ? pct(focusRace.first.pct) : "" },
        { k: "Runner-up", v: focusRace.second ? `${partyDot(focusRace.second.party)}${esc(focusRace.second.name)}` : "Unopposed", s: focusRace.second ? pct(focusRace.second.pct) : "" },
        { k: "Margin", v: focusRace.margin != null ? `${focusRace.margin.toFixed(1)} pts` : "" },
        { k: "Votes cast", v: knum(focusRace.totalVotes) },
      ]) : C.metrics([
        { k: `Races in ${focus.year}`, v: num(focus.races), s: focus.noCandidate ? `${num(focus.noCandidate)} with no candidate` : "" },
        { k: "Contested", v: pct(focus.races - focus.noCandidate ? (100 * focus.contested) / (focus.races - focus.noCandidate) : 0, 0), s: `${num(focus.contested)} of ${num(focus.races - focus.noCandidate)}` },
        { k: "Unopposed", v: num(focus.uncontested), s: "one candidate on the ballot" },
        { k: "Median margin", v: focus.medianMargin != null ? `${focus.medianMargin.toFixed(1)} pts` : "", s: `${num(focus.under5)} decided by under 5 pts` },
        general ? { k: "Seats won", v: `<span style="color:var(--dem)">${focus.seats.D}</span> <span class="d-sub">D</span> <span style="color:var(--rep)">${focus.seats.R}</span> <span class="d-sub">R</span>${focus.seats.I ? ` <span style="color:var(--ind)">${focus.seats.I}</span> <span class="d-sub">other</span>` : ""}` } : null,
        { k: "Votes cast", v: knum(focus.totalVotes), s: "all districts added up" },
      ]);

      const contestChart = single
        ? C.lineChart([{ name: "Winning margin", color: "var(--bar)", points: trend.map((y) => [y.year, y.medianMargin]) }], { fmtY: (v) => `${Math.round(v)} pts`, height: 170, area: true })
        : C.stackedBars(trend.map((y) => ({ x: y.year, parts: [y.contested, y.uncontested, y.noCandidate] })),
        [{ label: "Contested", color: "var(--bar)" }, { label: "Unopposed", color: "var(--bar-2)" }, { label: "No candidate", color: "var(--hairline)" }], { height: 170 });

      let partyChart = "";
      if (general && ov.statewide) {
        const share = (y, k) => { const v = y.votes; const t = v ? v.D + v.R + v.I : 0; return t ? (100 * v[k]) / t : null; };
        partyChart = section("Vote share by party", C.lineChart(["D", "R", "I"].map((k) => ({ name: PNAME[k], color: PC[k], points: trend.map((y) => [y.year, share(y, k)]) })), { fmtY: (v) => `${Math.round(v)}%`, unit: "%", yLabel: "share of the vote", height: 170 }));
      } else if (general) {
        partyChart = section("Seats won by party", C.stackedBars(trend.map((y) => ({ x: y.year, parts: [y.seats.D, y.seats.R, y.seats.I] })),
          ["D", "R", "I"].map((k) => ({ label: PNAME[k], color: PC[k] })), { height: 170 }));
      } else {
        partyChart = section("Median winning margin", C.lineChart([{ name: "Median margin", color: "var(--bar)", points: trend.map((y) => [y.year, y.medianMargin]) }], { fmtY: (v) => `${Math.round(v)} pts`, height: 170, area: true }));
      }

      body.innerHTML = `
        ${tiles}
        <div class="grid2">
          ${section(single ? "Winning margin" : general ? "Contested and unopposed races" : "Contested primaries", contestChart, { right: single ? "" : "even years" })}
          ${partyChart}
        </div>
        ${general ? `<div class="grid2">
          ${section("Votes cast at the top of the ticket", C.lineChart([{ name: "Votes", color: "var(--accent)", points: turnout.map((t) => [t.year, t.votes]) }], { fmtY: knum, height: 150, area: true }), { right: "President in presidential years, Governor in midterms" })}
          ${single
            ? section(`Votes cast for ${S.office}`, C.lineChart([{ name: "Votes", color: "var(--now)", points: trend.map((y) => [y.year, y.totalVotes]) }], { fmtY: knum, height: 150, area: true }))
            : section("Races decided by under 5 points", C.lineChart([{ name: "Close races", color: "var(--now)", points: trend.map((y) => [y.year, y.under5]) }], { height: 150, area: true }))}
        </div>` : ""}
        <div class="grid2">
          ${seatRaces ? section(`${seat.name}, every race`, `<div id="e-races"></div>`, { right: `${num(seatRaces.length)} ${seatRaces.length === 1 ? "race" : "races"}. Click one` })
            : section(S.year ? "Closest races" : "Closest races since 2000", `<div id="e-races"></div>`, { right: `${num(contested.length)} contested. Click a race` })}
          <div id="e-race"></div>
        </div>`;

      C.mountTable($("#e-races", body), seatRaces || (closest.length ? closest : races), [
        { label: "Year", value: (r) => r.year, right: true },
        { label: S.office === "President" || ov.statewide ? "Race" : "District", html: (r) => `${esc(r.district === "Statewide" ? r.office : r.district)}${r.special ? ` <span class="pill plain">Special</span>` : ""}${!general ? `<div class="sub">${esc(r.stageLabel)}</div>` : ""}`, sort: (r) => r.district },
        { label: "Winner", html: (r) => r.first ? `${partyDot(r.first.party)}${esc(r.first.name)}` : `<span class="d-sub">No candidate</span>`, sort: (r) => r.first?.name },
        { label: "Runner-up", html: (r) => r.second ? `${partyDot(r.second.party)}${esc(r.second.name)}` : `<span class="d-sub">Unopposed</span>`, sort: (r) => r.second?.name },
        { label: "Margin", value: (r) => (r.margin != null ? `${r.margin.toFixed(1)} pts` : ""), sort: (r) => r.margin, right: true },
        { label: "Votes", value: (r) => num(r.totalVotes), sort: (r) => r.totalVotes, right: true },
      ], { sort: seatRaces ? [0, -1] : [4, 1], limit: 40, onRow: (r) => { S.raceId = r.id; drawRace(); } });

      if (!S.raceId || !races.some((r) => r.id === S.raceId)) S.raceId = (seatRaces ? seatRaces[0] : closest[0] || races[0])?.id;
      drawRace();
    }

    async function drawRace() {
      const box = $("#e-race", el);
      if (!box) return;
      if (!S.raceId) { box.innerHTML = ""; return; }
      box.innerHTML = section("Race", loading());
      try {
        const [r, geo] = await Promise.all([api.q("race", { id: S.raceId }), shapes || api.q("shapes")]);
        shapes = geo;
        const rc = r.race;
        const real = r.candidates.filter((c) => c.votes > 0 && !/^(All Others|Blanks)/i.test(c.name));
        const total = real.reduce((a, c) => a + c.votes, 0) || 1;
        const towns = new Map(r.towns.map((t) => [t.key, t]));
        // Party colors when the top two are from different parties (general
        // elections); otherwise one color per candidate (primaries)
        const tp = r.townTop.slice(0, 2).map((n) => partyCode(r.parties[n]));
        const byParty = tp.length > 1 && tp[0] !== tp[1];
        const CAND = ["var(--accent)", "var(--now)", "var(--good)", "var(--warn)"];
        const colorOf = (n) => (byParty ? PC[partyCode(r.parties[n])] : CAND[r.townTop.indexOf(n)] || "var(--ind)");
        const winnerColor = (t) => {
          if (!t || !t.winner) return null;
          const strength = Math.max(0, Math.min(1, ((t.winnerShare || 50) - 35) / 45));
          return C.ramp(strength, colorOf(t.winner));
        };
        // Only towns in this race when it's a district race; keep the rest faint
        const inRace = shapes.filter((s) => towns.has(s.key));
        const mapShapes = rc.district === "Statewide" ? shapes : inRace;
        box.innerHTML = `<section class="sec">
          <h3>${esc(rc.year)} ${esc(rc.stageLabel)}<span class="hint">${link(rc.url, "ElectionStats")}</span></h3>
          <div class="race-head"><div class="d-title">${esc(rc.district === "Statewide" ? rc.office : `${rc.office}, ${rc.district}`)}</div><span class="d-sub">${num(rc.totalVotes)} votes${rc.blanks ? `, ${num(rc.blanks)} blank` : ""}</span></div>
          ${C.barList(real.map((c) => ({ label: c.name, labelHtml: `${partyDot(c.party)}${esc(c.name)}${c.is_winner ? ` <span class="win">Won</span>` : ""}`, sub: c.party || "", value: c.votes, color: PC[partyCode(c.party)], tip: `${c.name}: ${num(c.votes)} votes, ${pct((100 * c.votes) / total)}` })), { fmt: (v) => `${pct((100 * v) / total)}` })}
          ${mapShapes.length ? `<div style="margin-top:10px">${C.choropleth(mapShapes, {
            maxHeight: rc.district === "Statewide" ? 360 : 300,
            value: (name) => towns.get(mapShapes.find((s) => s.name === name)?.key),
            color: (t) => winnerColor(t),
            tip: (name, t) => (t ? `${t.town}. ${t.winner} ${pct(t.winnerShare)}, margin ${pct(t.margin)}` : `${name}. Not in this race`),
            legend: r.townTop.slice(0, 3).map((n) => `<span style="--c:${colorOf(n)}">${esc(n.replace(/\s*\/\s*/g, " and "))}</span>`).join("") + `<span class="hint">Darker means a bigger win</span>`,
          })}</div>` : ""}
          <div id="e-towns" style="margin-top:10px"></div></section>`;
        const top = r.townTop.slice(0, 3);
        C.mountTable($("#e-towns", box), r.towns, [
          { label: "Town", value: (t) => t.town },
          ...top.map((n) => ({ label: n.replace(/\s*\/\s*/g, " and "), value: (t) => num(t.by[n] || 0), sort: (t) => t.by[n] || 0, right: true })),
          { label: "Winner", html: (t) => (t.winner ? `${partyDot(r.parties[t.winner])}${esc(t.winner.split(/\s*\/\s*/)[0])}` : ""), sort: (t) => t.winner },
          { label: "Margin", value: (t) => pct(t.margin), sort: (t) => t.margin, right: true },
        ], { sort: [top.length + 1 + 1, -1], limit: 25 });
      } catch (err) { box.innerHTML = section("Race", error(err)); }
    }

    draw();
  }

  window.Atlas.register({ id: "elections", label: "Elections", icon: "check-square-offset", order: 10, needs: ["ma_elections"], render });
})();
