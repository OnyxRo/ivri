// Town finance tab: the DLS Municipal Databank (ma_local_finance.db), one row
// per town per year in each table, keyed by dor_code.
const { townKey, median, townShapes } = require("../lib");
const { featureSpace, peersOf, describe, describeAll } = require("../context");

const F = "ma_local_finance";

// Latest value of col per town, as a Map(dor_code -> { year, value }). Only
// years that cover nearly every town count, so a few early FY filings don't
// get compared with everyone else's older numbers.
function latestBy(d, table, col, yearCol = "fiscal_year") {
  const full = d.get(`select max(y) y from (select ${yearCol} y, count(*) n from ${F}.${table} where ${col} is not null group by ${yearCol}) where n >= 300`);
  const out = new Map();
  for (const r of d.all(`select dor_code, ${yearCol} y, ${col} v from ${F}.${table} where ${col} is not null and ${yearCol} <= ? order by ${yearCol}`, full?.y ?? 9999)) out.set(r.dor_code, { year: r.y, value: r.v });
  return out;
}

// labor_force has no dor_code, so match it by town name
function laborByCode(d) {
  return d.memo("laborByCode", () => {
    const code = new Map(d.all(`select dor_code, name from ${F}.municipalities`).map((m) => [townKey(m.name), m.dor_code]));
    const out = new Map();
    for (const r of d.all(`select municipality, year, unemployment_rate rate, labor_force from ${F}.labor_force order by year`)) {
      const c = code.get(townKey(r.municipality));
      if (!c) continue;
      if (!out.has(c)) out.set(c, []);
      out.get(c).push({ year: r.year, rate: r.rate, labor_force: r.labor_force });
    }
    return out;
  });
}

module.exports = {
  id: "town-finance",
  label: "Town finance",
  order: 20,
  needs: [F],
  queries: {
    // Every municipality with its county and latest population
    towns(d) {
      return d.memo("towns", () => {
        const pop = latestBy(d, "population", "value", "year");
        return d.all(`select dor_code, name, county from ${F}.municipalities order by name`)
          .filter((m) => pop.has(m.dor_code))
          .map((m) => ({ code: m.dor_code, name: m.name, county: m.county, key: townKey(m.name), population: pop.get(m.dor_code)?.value ?? null }));
      });
    },

    // Statewide median single-family tax bill and residential tax rate by year
    medians(d) {
      return d.memo("medians", () => {
        const bills = new Map(), rates = new Map();
        for (const r of d.all(`select fiscal_year y, single_family_tax_bill v from ${F}.avg_single_family_tax_bill where single_family_tax_bill > 0`)) {
          if (!bills.has(r.y)) bills.set(r.y, []); bills.get(r.y).push(r.v);
        }
        for (const r of d.all(`select fiscal_year y, residential v from ${F}.tax_rates_by_class where residential > 0`)) {
          if (!rates.has(r.y)) rates.set(r.y, []); rates.get(r.y).push(r.v);
        }
        // Skip years most towns haven't reported yet
        const series = (m) => [...m].filter(([, v]) => v.length >= 300).map(([y, v]) => [y, median(v)]).sort((a, b) => a[0] - b[0]);
        return { bill: series(bills), rate: series(rates) };
      });
    },

    // Everything about one town, as yearly series
    town(d, { code }) {
      const m = d.get(`select dor_code, name, county from ${F}.municipalities where dor_code = ?`, String(code));
      if (!m) throw new Error("Town not found");
      const q = (sql) => d.all(sql, m.dor_code);
      return {
        town: { code: m.dor_code, name: m.name, county: m.county },
        bills: q(`select fiscal_year fy, single_family_tax_bill bill, average_single_family_value value, single_family_parcels parcels,
                  average_tax_bill_as_a_pct_of_income pct_income, rank from ${F}.avg_single_family_tax_bill where dor_code = ? and single_family_tax_bill > 0 order by fy`),
        rates: q(`select fiscal_year fy, residential, commercial, industrial, personal_property, open_space from ${F}.tax_rates_by_class where dor_code = ? order by fy`),
        levy: q(`select fiscal_year fy, residential_levy res, open_space_levy open, commercial_levy com, industrial_levy ind, personal_property_levy pp, total_levy total
                 from ${F}.tax_levies_by_class where dor_code = ? order by fy`),
        aid: q(`select fiscal_year fy, receipts, charges_assessments charges, net_state_aid net from ${F}.state_aid where dor_code = ? order by fy`),
        revenue: q(`select fiscal_year fy, tax_levy levy, state_aid aid, local_receipts local, all_other other, totals_without_enterprise_and_cpa_funds_total_receipts total
                    from ${F}.revenue_by_source where dor_code = ? order by fy`),
        debt: q(`select fiscal_year fy, total_outstanding_debt_schedule_a_part_10 debt, outstanding_debt_per_capita per_capita,
                 debt_service_as_a_pct_of_budget service_pct, total_budget budget from ${F}.long_term_debt where dor_code = ? order by fy`),
        ratings: q(`select year, rating_agency agency, value from ${F}.bond_ratings where dor_code = ? order by year desc`),
        population: q(`select year, value from ${F}.population where dor_code = ? order by year`),
        income: q(`select year, value from ${F}.income_per_capita where dor_code = ? order by year`),
        labor: laborByCode(d).get(m.dor_code) || [],
        perCapita: q(`select fiscal_year fy, revenues_per_capita rev, expenditures_per_capita exp from ${F}.revenue_vs_expenditure_per_capita where dor_code = ? order by fy`),
      };
    },

    // One row per town with the latest of each headline number, for rankings and the map
    rankings(d) {
      return d.memo("rankings", () => {
        const bill = latestBy(d, "avg_single_family_tax_bill", "single_family_tax_bill");
        const pctInc = latestBy(d, "avg_single_family_tax_bill", "average_tax_bill_as_a_pct_of_income");
        const value = latestBy(d, "avg_single_family_tax_bill", "average_single_family_value");
        const rate = latestBy(d, "tax_rates_by_class", "residential");
        const aid = latestBy(d, "state_aid", "net_state_aid");
        const debt = latestBy(d, "long_term_debt", "outstanding_debt_per_capita");
        const pop = latestBy(d, "population", "value", "year");
        const income = latestBy(d, "income_per_capita", "value", "year");
        // Context and peer inputs. A database from an older loader may lack
        // one of these; the town pages work without them.
        const opt = (fn) => { try { return fn(); } catch { return new Map(); } };
        const levy = opt(() => latestBy(d, "tax_levies_by_class", "total_levy"));
        const spend = opt(() => latestBy(d, "revenue_vs_expenditure_per_capita", "expenditures_per_capita"));
        const eqv = opt(() => latestBy(d, "eqv_per_capita", "value", "year"));
        const labor = laborByCode(d);
        // Land area for density, from the MassGIS town outlines
        const area = opt(() => new Map(d.has("ma_districts") ? d.all("select name, sq_miles from ma_districts.towns where sq_miles > 0").map((t) => [townKey(t.name), t.sq_miles]) : []));
        const moodys = new Map();
        for (const r of d.all(`select dor_code, value from ${F}.bond_ratings where rating_agency = 'Moodys' order by year`)) moodys.set(r.dor_code, r.value);
        const towns = d.all(`select dor_code, name, county from ${F}.municipalities order by name`).filter((m) => pop.has(m.dor_code)).map((m) => {
          const p = pop.get(m.dor_code)?.value;
          const a = aid.get(m.dor_code), lv = levy.get(m.dor_code), sq = area.get(townKey(m.name));
          return {
            code: m.dor_code, name: m.name, county: m.county, key: townKey(m.name), population: p ?? null,
            bill: bill.get(m.dor_code)?.value ?? null, billYear: bill.get(m.dor_code)?.year ?? null,
            pctIncome: pctInc.get(m.dor_code)?.value ?? null, homeValue: value.get(m.dor_code)?.value ?? null,
            rate: rate.get(m.dor_code)?.value ?? null,
            aidPerCapita: a && p ? a.value / p : null, aidYear: a?.year ?? null,
            debtPerCapita: debt.get(m.dor_code)?.value ?? null,
            income: income.get(m.dor_code)?.value ?? null,
            aid: a?.value ?? null,
            levy: lv?.value ?? null, levyYear: lv?.year ?? null,
            levyPerCapita: lv && p ? lv.value / p : null,
            spendPerCapita: spend.get(m.dor_code)?.value ?? null, spendYear: spend.get(m.dor_code)?.year ?? null,
            eqvPerCapita: eqv.get(m.dor_code)?.value ?? null,
            density: p && sq ? p / sq : null,
            unemployment: (labor.get(m.dor_code) || []).filter((x) => x.rate != null).pop()?.rate ?? null,
            moodys: moodys.get(m.dor_code) || null,
          };
        });
        // The year most towns' numbers come from
        const years = (k) => { const c = {}; for (const t of towns) if (t[k]) c[t[k]] = (c[t[k]] || 0) + 1; return +Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || null; };
        return { towns, billYear: years("billYear"), aidYear: years("aidYear"), levyYear: years("levyYear"), spendYear: years("spendYear") };
      });
    },

    // One town's headline numbers in context: the state median, its
    // percentile among every town, and the median of its 10 peer towns (see
    // ../context.js for how peers are picked). Each number is compared in the
    // town's own latest year, against the towns that reported that year, so
    // the context always matches the figure shown. Also the peers' median tax
    // bill by year, for the tax bill chart.
    context(d, { code }) {
      const rk = module.exports.queries.rankings(d);
      const space = d.memo("peerSpace", () => featureSpace(rk.towns));
      const me = rk.towns.find((t) => t.code === String(code));
      if (!me) return null;
      const peers = peersOf(rk.towns, me.code, { space });
      const peerSet = new Set(peers.map((p) => p.code));
      const pop = new Map(rk.towns.map((t) => [t.code, t.population]));
      const measures = {};
      // The town's latest year with a value, falling back a year when fewer
      // than 100 towns have reported it yet
      const yearly = (key, table, col, { year = "fiscal_year", cond = "is not null", perCapita } = {}) => {
        let mine;
        try { mine = d.all(`select ${year} y from ${F}.${table} where dor_code = ? and ${col} ${cond} order by ${year} desc limit 3`, me.code); }
        catch { return; } // table not in this copy of the database
        for (const { y } of mine) {
          let rows = d.all(`select dor_code code, ${col} v from ${F}.${table} where ${year} = ? and ${col} ${cond}`, y);
          if (rows.length < 100) continue;
          if (perCapita) rows = rows.map((r) => ({ code: r.code, v: pop.get(r.code) ? r.v / pop.get(r.code) : null }));
          const c = describe(rows, rows.find((r) => r.code === me.code), "v", rows.filter((r) => peerSet.has(r.code)));
          if (c) measures[perCapita || key] = { ...c, year: y };
          return;
        }
      };
      yearly("population", "population", "value", { year: "year" });
      yearly("bill", "avg_single_family_tax_bill", "single_family_tax_bill", { cond: "> 0" });
      yearly("pctIncome", "avg_single_family_tax_bill", "average_tax_bill_as_a_pct_of_income", { cond: "> 0" });
      yearly("homeValue", "avg_single_family_tax_bill", "average_single_family_value", { cond: "> 0" });
      yearly("rate", "tax_rates_by_class", "residential", { cond: "> 0" });
      yearly("aid", "state_aid", "net_state_aid");
      yearly("aid", "state_aid", "net_state_aid", { perCapita: "aidPerCapita" });
      yearly("levy", "tax_levies_by_class", "total_levy", { cond: "> 0" });
      yearly("levy", "tax_levies_by_class", "total_levy", { cond: "> 0", perCapita: "levyPerCapita" });
      yearly("spendPerCapita", "revenue_vs_expenditure_per_capita", "expenditures_per_capita", { cond: "> 0" });
      yearly("debtPerCapita", "long_term_debt", "outstanding_debt_per_capita");
      yearly("income", "income_per_capita", "value", { year: "year", cond: "> 0" });
      yearly("eqvPerCapita", "eqv_per_capita", "value", { year: "year", cond: "> 0" });
      // Unemployment comes from the labor force table, which has no dor_code
      Object.assign(measures, describeAll(rk.towns, me, ["unemployment", "density"], peers));
      let peerBills = [];
      if (peers.length) {
        const by = new Map();
        for (const r of d.all(`select fiscal_year y, single_family_tax_bill v from ${F}.avg_single_family_tax_bill
            where single_family_tax_bill > 0 and dor_code in (${peers.map(() => "?").join(",")})`, ...peers.map((p) => p.code))) {
          if (!by.has(r.y)) by.set(r.y, []); by.get(r.y).push(r.v);
        }
        // Only years most peers have, so one early filer isn't "the peer median"
        peerBills = [...by].filter(([, v]) => v.length >= Math.ceil(peers.length * 0.7)).map(([y, v]) => [y, median(v)]).sort((a, b) => a[0] - b[0]);
      }
      return {
        code: me.code, name: me.name,
        peers: peers.map((p) => ({ code: p.code, name: p.name, population: p.population })),
        peerBasis: "the 10 towns closest in population, people per square mile, property value per resident and income per resident",
        measures,
        peerBills,
      };
    },

    shapes(d) { return townShapes(d); },
  },
};
