// Federal spending tab: USAspending.gov totals for Massachusetts in
// congress.db. Obligations by fiscal year (October to September), by
// congressional district, county, agency, program and recipient, plus the
// largest awards of each kind.
const C = "congress";

const GROUPS = ["contracts", "grants", "loans", "direct_payments"];
// USAspending counts awards with no district on file in the county totals
// but not the district ones, so the two add up to different amounts.
const fy = (y) => Number(y) || null;

const { spread, weightTable, compose, townDistricts, precinctKey } = require("../apportion");
const { townKey, partyCode, townShapes } = require("../lib");

const LEVELS = ["congress", "house", "senate", "town"];
const DTABLE = { congress: "congressional_districts", house: "house_districts", senate: "senate_districts" };
const hasTable = (d, t) => !!d.get(`select 1 x from ${C}.sqlite_master where type = 'table' and name = ?`, t);

// District rows (member, population) from the District map's own query, so
// the two tabs agree; straight from ma_districts if that isn't available
function districtList(d, level) {
  try {
    const m = require("./districts.queries").queries.map(d, { chamber: level });
    return m.districts.map((r) => ({ key: r.key, name: r.name, member: r.rep, party: r.party, pop: r.pop, vacant: !!r.vacant }));
  } catch {
    const rep = level === "senate" ? "senator_name" : "rep_name", party = level === "senate" ? "senator_party" : "rep_party";
    return d.all(`select district_key key, name, ${rep} member, ${party} party from ma_districts.${DTABLE[level]} order by 1`)
      .map((r) => ({ ...r, party: partyCode(r.party), pop: null }));
  }
}

// Town -> district weights from the latest general with most seats on the
// ballot, through census precinct populations
function townWeights(d, level) {
  return d.memo(`fedspend:townWeights:${level}`, () => {
    const n = d.get(`select count(*) n from ma_districts.${DTABLE[level]}`).n;
    const yrs = d.all(`select year, count(distinct district_key) n from ma_elections.elections
      where stage = 'General' and special = 0 and district_key like ? group by year order by year desc`, level + ":%");
    const year = (yrs.find((r) => r.n >= n * 0.8) || yrs[0] || {}).year;
    if (!year) return { weights: new Map(), year: null };
    const census = new Map(d.all("select town, ward, precinct, pop_2020 from ma_districts.wards_precincts").map((p) => [precinctKey(p.town, p.ward, p.precinct), p.pop_2020 || 0]));
    const precincts = d.all(`select e.district_key district, pr.city_town town, pr.ward, pr.precinct
      from ma_elections.elections e join ma_elections.precinct_results pr on pr.election_id = e.id
      where e.year = ? and e.stage = 'General' and e.special = 0 and e.district_key like ?
      group by 1, 2, 3, 4`, year, level + ":%");
    return { weights: townDistricts(precincts, census), year };
  });
}

function districtAid(d, year, level) {
  return d.memo(`fedspend:aid:${year}:${level}`, () => {
    if (!hasTable(d, "fed_zip_spending") || !hasTable(d, "fed_zip_towns")) return { missing: "Spending by ZIP isn't loaded yet. Run the Congress loader's spending step (python load.py --only zips)." };
    if (!d.has("ma_districts")) return { missing: "The district maps (ma_districts) aren't loaded." };
    if (level !== "town" && !d.has("ma_elections")) return { missing: "Election precincts (ma_elections) are needed to place towns in districts." };
    const meta = d.get(`select * from ${C}.fed_zip_years where fiscal_year = ?`, year);
    if (!meta) return { missing: `No spending by ZIP for fiscal year ${year}.` };

    const towns = d.all("select geoid, name, county, pop_2020 from ma_districts.towns");
    const byGeoid = new Map(towns.map((t) => [t.geoid, t]));
    const townInfo = new Map(towns.map((t) => [townKey(t.name), t]));
    const zipW = weightTable(d.all(`select zip, town_geoid, town, share from ${C}.fed_zip_towns`)
      .map((r) => ({ from: r.zip, to: townKey(byGeoid.get(r.town_geoid)?.name || r.town), weight: r.share })));
    const tw = level === "town" ? null : townWeights(d, level);
    const weights = level === "town" ? zipW : compose(zipW, tw.weights);

    // Every row split once: totals come from the agency rows, programs only
    // cover assistance (grants, loans, direct payments), not contracts
    const rows = d.all(`select zip, kind, name, code, amount from ${C}.fed_zip_spending where fiscal_year = ?`, year);
    const units = new Map(), totalByZip = new Map();
    const unit = (k) => { if (!units.has(k)) units.set(k, { total: 0, agencies: new Map(), programs: new Map() }); return units.get(k); };
    for (const r of rows) {
      if (r.kind === "agency") totalByZip.set(r.zip, (totalByZip.get(r.zip) || 0) + r.amount);
      for (const { to, share } of weights.get(r.zip) || []) {
        const u = unit(to), m = r.kind === "agency" ? u.agencies : u.programs;
        m.set(r.name, (m.get(r.name) || 0) + r.amount * share);
        if (r.kind === "agency") u.total += r.amount * share;
      }
    }
    const placed = spread(totalByZip, weights);
    const zipTotal = [...totalByZip.values()].reduce((a, b) => a + b, 0);
    const top = (m, n = 6) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, amount]) => ({ name, amount }));

    let list;
    if (level === "town") {
      list = towns.map((t) => ({ key: townKey(t.name), name: t.name, sub: t.county, pop: t.pop_2020 }));
    } else {
      const pops = spread(new Map(towns.map((t) => [townKey(t.name), t.pop_2020 || 0])), tw.weights).out;
      // Which towns make up each district, and how much of each
      const parts = new Map();
      for (const [town, ws] of tw.weights) {
        for (const { to, share } of ws) {
          if (!parts.has(to)) parts.set(to, []);
          parts.get(to).push({ town: townInfo.get(town)?.name || town, key: town, share });
        }
      }
      list = districtList(d, level).map((r) => ({
        key: r.key, name: r.name, member: r.vacant ? null : r.member, party: r.party,
        pop: r.pop || Math.round(pops.get(r.key) || 0) || null,
        towns: (parts.get(r.key) || []).sort((a, b) => b.share - a.share),
      }));
    }
    const out = list.map((r) => {
      const u = units.get(r.key) || { total: 0, agencies: new Map(), programs: new Map() };
      return { ...r, total: u.total, perResident: r.pop ? u.total / r.pop : null, agencies: top(u.agencies), programs: top(u.programs) };
    });
    // Towns with money that no district claims (spelling mismatches between sources)
    const orphanTowns = level === "town" ? [] : [...spread(totalByZip, zipW).out].filter(([k, v]) => !tw.weights.has(k) && Math.abs(v) > 0).map(([k, v]) => ({ town: townInfo.get(k)?.name || k, amount: v }));
    return {
      year, level, electionYear: tw ? tw.year : null,
      stateTotal: meta.state_total, zipTotal, placed: zipTotal - placed.unplaced, unplaced: placed.unplaced,
      zips: meta.zips, zipsFailed: meta.zips_failed, fetchedAt: meta.fetched_at,
      splitZips: d.get(`select count(*) n from (select zip from ${C}.fed_zip_towns group by zip having count(*) > 1)`).n,
      orphanTowns, units: out,
    };
  });
}

module.exports = {
  id: "fedspend",
  label: "Federal spending",
  order: 80,
  needs: [C],
  queries: {
    // Fiscal years on file, with totals and which award lists were loaded
    years(d) {
      return d.memo("years", () => {
        const totals = d.all(`select fiscal_year fy,
            sum(case when layer = 'county' then amount end) county_total,
            sum(case when layer = 'district' then amount end) district_total
          from ${C}.spending_by_geography group by 1 order by 1`);
        const cover = d.all(`select fiscal_year fy, "group" grp, count(*) n from ${C}.award_years group by 1, 2`);
        return totals.map((t) => ({ ...t, awards: Object.fromEntries(cover.filter((c) => c.fy === t.fy).map((c) => [c.grp, c.n])) }));
      });
    },

    // Every year by district and by county, for trend lines
    trend(d) {
      return d.memo("trend", () => d.all(`select fiscal_year fy, layer, code, name, amount, population, per_capita
        from ${C}.spending_by_geography order by fiscal_year, layer, name`));
    },

    // One fiscal year in full
    year(d, { year }) {
      const y = fy(year);
      const geo = d.all(`select layer, code, name, amount, population, per_capita from ${C}.spending_by_geography where fiscal_year = ? order by amount desc`, y);
      const cat = (category, limit = 25) => d.all(`select rank, name, code, amount from ${C}.spending_by_category
        where fiscal_year = ? and category = ? order by rank limit ?`, y, category, limit);
      const byGroup = d.all(`select a."group" grp, count(*) n, sum(a.amount) amount
        from ${C}.award_years y join ${C}.awards a on a.id = y.award where y.fiscal_year = ? group by 1`, y);
      return {
        year: y,
        districts: geo.filter((g) => g.layer === "district"),
        counties: geo.filter((g) => g.layer === "county"),
        agencies: cat("awarding_agency"),
        programs: cat("cfda"),
        recipients: cat("recipient", 40),
        byGroup,
      };
    },

    // One district: its agencies for the year and its total over time
    district(d, { year, district }) {
      const y = fy(year);
      const name = String(district || "").toUpperCase();
      return {
        district: name,
        agencies: d.all(`select agency, agency_code, amount from ${C}.spending_by_district_agency
          where fiscal_year = ? and district = ? order by amount desc`, y, name),
        trend: d.all(`select fiscal_year fy, amount, per_capita from ${C}.spending_by_geography
          where layer = 'district' and name = ? order by 1`, name),
        rep: d.has("ma_districts") ? d.get(`select rep_name, rep_party, url from ma_districts.congressional_districts where number = ?`, +name.replace(/\D/g, "")) : null,
      };
    },

    // Agency by district for the year, as a matrix
    agencyMatrix(d, { year }) {
      return d.all(`select district, agency, amount from ${C}.spending_by_district_agency where fiscal_year = ? and amount > 0`, fy(year));
    },

    // The largest awards in a year, optionally one kind and a search
    awards(d, { year, group = "", q = "", limit = 200 }) {
      const where = ["y.fiscal_year = ?"], params = [fy(year)];
      if (GROUPS.includes(group)) { where.push(`y."group" = ?`); params.push(group); }
      for (const w of String(q).trim().split(/\s+/).filter(Boolean).slice(0, 5)) {
        where.push("(a.recipient like ? or a.description like ? or a.agency like ? or a.sub_agency like ?)");
        params.push(`%${w}%`, `%${w}%`, `%${w}%`, `%${w}%`);
      }
      const from = `from ${C}.award_years y join ${C}.awards a on a.id = y.award where ${where.join(" and ")}`;
      const total = d.get(`select count(*) n, sum(a.amount) amount ${from}`, ...params);
      const rows = d.all(`select a.id, a.award_id, y."group" grp, a.type, a.recipient, a.amount, a.agency, a.sub_agency,
          a.description, a.start_date, a.end_date, a.zip5, a.url ${from} order by a.amount desc limit ?`, ...params, Math.min(1000, +limit || 200));
      return { total: total.n, amount: total.amount, rows: rows.map((r) => ({ ...r, description: tidy(r.description) })) };
    },

    // Fiscal years with spending by ZIP loaded (for the by-district view)
    aidYears(d) {
      if (!hasTable(d, "fed_zip_years")) return [];
      return d.all(`select fiscal_year fy, state_total, zips, zips_failed, fetched_at from ${C}.fed_zip_years order by 1`);
    },

    // Federal money by congressional, House or Senate district (or by town):
    // place-of-performance ZIPs split into towns by population, towns split
    // into districts by the population of their precincts in each.
    districtAid(d, { year, level = "house" } = {}) { return districtAid(d, fy(year), LEVELS.includes(level) ? level : "house"); },

    // Town outlines for the by-town map
    townOutlines(d) { return d.has("ma_districts") ? townShapes(d) : []; },

    // Congressional district outlines, keyed MA-01 to MA-09
    shapes(d) {
      return d.memo("districtShapes", () => (d.has("ma_districts")
        ? d.all(`select number, rep_name, rep_party, geometry from ma_districts.congressional_districts order by number`)
          .map((r) => ({ name: `MA-${String(r.number).padStart(2, "0")}`, rep: r.rep_name, party: r.rep_party, geometry: r.geometry }))
        : []));
    },
  },
};

// Some contract descriptions are raw FPDS records: long runs of fields split
// by "!". Keep the readable part.
function tidy(s) {
  if (!s) return "";
  if ((s.match(/!/g) || []).length > 8) {
    const parts = s.split("!").map((p) => p.trim()).filter((p) => /[a-z]{3,}/i.test(p) && !/^\d+$/.test(p));
    const best = parts.filter((p) => /\s/.test(p)).sort((a, b) => b.length - a.length)[0];
    return best || "";
  }
  return s.trim();
}

module.exports.tidy = tidy;
