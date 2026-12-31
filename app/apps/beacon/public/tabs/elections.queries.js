// Elections tab: ElectionStats results 2000 onward (ma_elections.db), with
// town outlines from ma_districts.db for the maps.
const { townKey, partyCode, townShapes } = require("../lib");

const STATEWIDE = ["President", "U.S. Senate", "Governor", "Lieutenant Governor", "Attorney General", "Secretary of the Commonwealth", "Treasurer", "Auditor"];
const ORDER = [...STATEWIDE, "U.S. House", "Governor's Council", "State Senate", "State Representative"];

// Candidates that count for "contested": real names with votes, not write-ins
const REAL = `c.name not like 'All Others%' and c.name not like 'Blanks%' and coalesce(c.party,'') <> '(Write-In)' and coalesce(c.votes,0) > 0`;

function stageWhere(stage) {
  return stage === "Primary" ? "e.stage = 'Primary'" : "e.stage = 'General'";
}

// Each race with its top two candidates and margin, in one pass
function raceRows(d, where, params) {
  const rows = d.all(`
    select e.id, e.year, e.office, e.district, e.stage, e.stage_label, e.party as primary_party, e.special,
           e.total_votes, e.winner, e.url, e.district_key,
           (select count(*) from ma_elections.candidates c where c.election_id = e.id and ${REAL}) as real_n
    from ma_elections.elections e where ${where}`, ...params);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const cands = new Map();
  for (let i = 0; i < ids.length; i += 900) {
    const chunk = ids.slice(i, i + 900);
    for (const c of d.all(`select election_id, name, party, votes, pct, is_winner from ma_elections.candidates c
        where election_id in (${chunk.map(() => "?").join(",")}) and ${REAL} order by election_id, votes desc`, ...chunk)) {
      if (!cands.has(c.election_id)) cands.set(c.election_id, []);
      cands.get(c.election_id).push(c);
    }
  }
  return rows.map((r) => {
    const cs = cands.get(r.id) || [];
    const [a, b] = cs;
    const share = (c) => (c ? (c.pct != null ? c.pct : r.total_votes ? (100 * c.votes) / r.total_votes : null) : null);
    return {
      id: r.id, year: r.year, office: r.office, district: r.district, stage: r.stage, stageLabel: r.stage_label,
      special: !!r.special, totalVotes: r.total_votes, url: r.url, districtKey: r.district_key,
      contested: r.real_n >= 2, noCandidate: r.real_n === 0,
      first: a ? { name: a.name, party: a.party || r.primary_party, votes: a.votes, pct: share(a) } : null,
      second: b ? { name: b.name, party: b.party || r.primary_party, votes: b.votes, pct: share(b) } : null,
      margin: a && b && share(a) != null && share(b) != null ? share(a) - share(b) : null,
    };
  });
}

module.exports = {
  id: "elections",
  label: "Elections",
  order: 10,
  needs: ["ma_elections"],
  queries: {
    // Offices, years and stages to pick from
    options(d) {
      const offices = d.all(`select office, count(*) n, min(year) y0, max(year) y1 from ma_elections.elections group by office`)
        .sort((a, b) => ORDER.indexOf(a.office) - ORDER.indexOf(b.office));
      const years = d.all(`select distinct year from ma_elections.elections order by year desc`).map((r) => r.year);
      return { offices, years, statewide: STATEWIDE };
    },

    // Year by year for one office and stage: races, contested share, seats and
    // votes by party (general only), and total votes cast
    overview(d, { office = "State Representative", stage = "General" }) {
      return d.memo(`overview:${office}:${stage}`, () => {
        const races = raceRows(d, `e.office = ? and ${stageWhere(stage)}`, [office]);
        const byYear = new Map();
        for (const r of races) {
          if (!byYear.has(r.year)) byYear.set(r.year, { year: r.year, races: 0, contested: 0, uncontested: 0, noCandidate: 0, totalVotes: 0, margins: [], seats: { D: 0, R: 0, I: 0 } });
          const y = byYear.get(r.year);
          y.races++;
          if (r.noCandidate) y.noCandidate++; else if (r.contested) y.contested++; else y.uncontested++;
          y.totalVotes += r.totalVotes || 0;
          if (r.margin != null) y.margins.push(r.margin);
          if (stage === "General" && r.first) y.seats[partyCode(r.first.party)]++;
        }
        // Votes by party across every race of this office in a general year
        const votes = new Map();
        if (stage === "General") {
          for (const v of d.all(`select e.year, c.party, sum(c.votes) v from ma_elections.elections e join ma_elections.candidates c on c.election_id = e.id
              where e.office = ? and e.stage = 'General' and c.votes > 0 group by e.year, c.party`, office)) {
            if (!votes.has(v.year)) votes.set(v.year, { D: 0, R: 0, I: 0 });
            if (v.party === "(Write-In)" || v.party == null) votes.get(v.year).I += v.v || 0;
            else votes.get(v.year)[partyCode(v.party)] += v.v || 0;
          }
        }
        const years = [...byYear.values()].sort((a, b) => a.year - b.year).map((y) => {
          const m = y.margins.sort((a, b) => a - b);
          return { ...y, margins: undefined, medianMargin: m.length ? m[Math.floor(m.length / 2)] : null, under5: m.filter((x) => x < 5).length, votes: votes.get(y.year) || null };
        });
        return { office, stage, statewide: STATEWIDE.includes(office), years };
      });
    },

    // Votes cast in the top race on each general ballot (President, else Governor, else U.S. Senate)
    turnout(d) {
      return d.memo("turnout", () => d.all(`
        select year, max(total_votes) votes,
               (select office from ma_elections.elections x where x.year = e.year and x.stage = 'General' and x.office in ('President','Governor','U.S. Senate') and x.special = 0 order by total_votes desc limit 1) as office
        from ma_elections.elections e
        where stage = 'General' and special = 0 and office in ('President','Governor','U.S. Senate')
        group by year order by year`));
    },

    // Races for one office, stage and year (or all years), with top two and margin
    races(d, { office = "State Representative", stage = "General", year = null }) {
      const where = [`e.office = ?`, stageWhere(stage)];
      const params = [office];
      if (year) { where.push("e.year = ?"); params.push(+year); }
      return raceRows(d, where.join(" and "), params);
    },

    // One race: every candidate and the result in each town
    race(d, { id }) {
      const e = d.get(`select * from ma_elections.elections where id = ?`, +id);
      if (!e) throw new Error("Race not found");
      const cands = d.all(`select name, party, votes, pct, is_winner from ma_elections.candidates c where election_id = ? order by votes desc`, +id)
        .map((c) => ({ ...c, party: c.party || e.party }));
      const real = cands.filter((c) => !/^(All Others|Blanks)/i.test(c.name) && c.votes > 0);
      const top = real.slice(0, 4).map((c) => c.name);
      const towns = new Map();
      for (const t of d.all(`select city_town, candidate, sum(votes) v from ma_elections.precinct_results where election_id = ? group by city_town, candidate`, +id)) {
        if (!towns.has(t.city_town)) towns.set(t.city_town, { town: t.city_town, key: townKey(t.city_town), total: 0, by: {} });
        const row = towns.get(t.city_town);
        // ElectionStats adds Blanks and Total Votes Cast rows; All Others is write-ins
        if (/^(Blanks|Total Votes Cast)$/i.test(t.candidate)) continue;
        row.by[t.candidate] = (row.by[t.candidate] || 0) + (t.v || 0);
        row.total += t.v || 0;
      }
      const townRows = [...towns.values()].map((t) => {
        const ranked = Object.entries(t.by).filter(([n]) => n !== "All Others").sort((a, b) => b[1] - a[1]);
        const [w, wv] = ranked[0] || [null, 0];
        const second = ranked[1] ? ranked[1][1] : 0;
        return { ...t, winner: w, winnerShare: t.total ? (100 * wv) / t.total : null, margin: t.total ? (100 * (wv - second)) / t.total : null };
      });
      // Town rows spell tickets their own way ("Harris/ Walz"), so rank those names
      const sums = {};
      for (const t of townRows) for (const [n, v] of Object.entries(t.by)) if (n !== "All Others") sums[n] = (sums[n] || 0) + v;
      const townTop = Object.entries(sums).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n]) => n);
      // Party of each town-row name, matched to the candidate list
      const norm = (s) => String(s).toLowerCase().replace(/\s*\/\s*/g, " and ").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
      const byNorm = new Map(cands.map((c) => [norm(c.name), c.party]));
      const parties = Object.fromEntries(Object.keys(sums).map((n) => [n, byNorm.get(norm(n)) || null]));
      return {
        townTop, parties,
        race: { id: e.id, year: e.year, office: e.office, district: e.district, stage: e.stage, stageLabel: e.stage_label, special: !!e.special,
          totalVotes: e.total_votes, blanks: e.blanks, winner: e.winner, url: e.url },
        candidates: cands, top, towns: townRows,
      };
    },

    // Town outlines for the maps (about 0.8 MB, the window caches it)
    shapes(d) { return townShapes(d); },
  },
};
