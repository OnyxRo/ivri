// State budget tab: budget.digital.mass.gov line items (ma_budget.db).
// appropriations has one amount per account, fiscal year and stage (governor,
// house, senate, conference, gaa, projected, expended, and the ways and means
// drafts). The GAA and spending stages also carry federal grant and trust
// accounts that the Governor, House and Senate stages never include, so
// totals that compare stages count on-budget accounts only.
const { townKey } = require("../lib");
const { percentile } = require("../context");

const B = "ma_budget";

// Stages in the order a budget moves, with display names
const STAGES = [
  ["governor", "Governor"], ["house_ways_and_means", "House Ways and Means"], ["house", "House"],
  ["senate_ways_and_means", "Senate Ways and Means"], ["senate", "Senate"], ["conference", "Conference"],
  ["gaa", "Final budget (GAA)"], ["projected", "Projected spending"], ["expended", "Actual spending"],
];
const STAGE_KEYS = STAGES.map((s) => s[0]);
// The last word on a year's budget, best first
const FINAL = ["gaa", "conference", "senate", "house", "governor"];

// Not part of the appropriated budget the stages vote on
const OFF_BUDGET = ["Federal Grant Spending", "Trust and Other Spending"];
const ON = `(c.account_type is null or c.account_type not in (${OFF_BUDGET.map((t) => `'${t}'`).join(",")}))`;

// One spelling per secretariat across line_items.gov_level_one and accounts.gov_area_name
const SEC_ALIAS = {
  "independent agencies and constitutional officers": "Independents",
  "public safety and security": "Public Safety",
  "massachusetts department of transportation": "Transportation",
  "veterans' services": "Veterans Services",
  "department of veterans' services": "Veterans Services",
};
function secretariat(name) {
  if (!name) return "Other";
  let s = String(name).replace(/^Executive Office (of|for) /i, "").replace(/\s*&\s*/g, " and ").trim();
  s = SEC_ALIAS[s.toLowerCase()] || s;
  return s;
}

// Local aid program names come with stray line breaks and account numbers
function program(p) {
  const s = String(p || "").replace(/\s+/g, " ").replace(/^\d{4}-\d{4}\s*/, "").trim();
  if (/^chapter 70/i.test(s)) return "Chapter 70 school aid";
  if (/^unrestricted general government/i.test(s)) return "Unrestricted general government aid";
  return s || "Other";
}

function stageTotals(d) {
  return d.memo("stageTotals", () => {
    const out = new Map();
    for (const r of d.all(`select a.fiscal_year fy, a.stage, sum(a.amount) total, count(*) n
        from ${B}.appropriations a left join ${B}.accounts c on c.account = a.account
        where ${ON} group by 1, 2`)) {
      if (!out.has(r.fy)) out.set(r.fy, { fy: r.fy });
      out.get(r.fy)[r.stage] = r.total;
    }
    return [...out.values()].sort((a, b) => a.fy - b.fy);
  });
}

// The stage that best describes a year's enacted budget
function finalStage(d, fy) {
  const row = stageTotals(d).find((r) => r.fy === fy) || {};
  return FINAL.find((s) => row[s] > 0) || (row.expended > 0 ? "expended" : null);
}

// Amount per on-budget account for one year and stage, with names
function amounts(d, fy, stage) {
  return d.all(`select a.account, a.amount, coalesce(li.name, c.description) name, c.department_name dept,
      coalesce(li.gov_level_one, c.gov_area_name) sec
      from ${B}.appropriations a left join ${B}.accounts c on c.account = a.account
      left join ${B}.line_items li on li.account = a.account and li.fiscal_year = a.fiscal_year
      where a.fiscal_year = ? and a.stage = ? and ${ON}`, fy, stage)
    .map((r) => ({ ...r, sec: secretariat(r.sec) }));
}

module.exports = {
  id: "budget",
  label: "State budget",
  order: 30,
  needs: [B],
  STAGES,
  secretariat,
  program,
  queries: {
    // Every year with its total at each stage, on-budget accounts only
    overview(d) {
      return { stages: STAGES, years: stageTotals(d), final: Object.fromEntries(stageTotals(d).map((r) => [r.fy, finalStage(d, r.fy)])) };
    },

    // One fiscal year: where the money goes, the biggest items, and what changed
    year(d, { fy }) {
      fy = Number(fy);
      const stage = finalStage(d, fy);
      if (!stage) throw new Error(`No budget for FY${fy}`);
      const now = amounts(d, fy, stage);
      // Compare with the same stage a year earlier, or that year's final budget
      const prevStage = stageTotals(d).find((r) => r.fy === fy - 1)?.[stage] ? stage : finalStage(d, fy - 1);
      const prev = prevStage ? new Map(amounts(d, fy - 1, prevStage).map((r) => [r.account, r.amount])) : new Map();
      const total = now.reduce((a, r) => a + (r.amount || 0), 0);
      const prevTotal = [...prev.values()].reduce((a, v) => a + (v || 0), 0);

      const bySec = new Map();
      for (const r of now) {
        const s = bySec.get(r.sec) || { name: r.sec, amount: 0, prev: 0, items: 0 };
        s.amount += r.amount || 0; s.prev += prev.get(r.account) || 0; s.items += 1;
        bySec.set(r.sec, s);
      }
      const byDept = new Map();
      for (const r of now) {
        const k = r.dept || r.sec;
        const s = byDept.get(k) || { name: k, sec: r.sec, amount: 0 };
        s.amount += r.amount || 0;
        byDept.set(k, s);
      }
      const withPrev = now.map((r) => ({ ...r, prev: prev.has(r.account) ? prev.get(r.account) : null }));
      const moved = withPrev.filter((r) => r.prev != null && r.amount != null).map((r) => ({ ...r, change: r.amount - r.prev }));

      // Spending by category from the spending pages: actual spending for the
      // year if it has happened, else the final budget. Each page repeats past
      // years, so keep the newest page's copy of each row.
      const yy = String(fy).slice(2);
      const catStage = [`c_${yy}_expended`, `c_${yy}_projected`, `c_${yy}_gaa`]
        .find((s) => d.get(`select 1 from ${B}.spending_categories where stage = ? limit 1`, s));
      const categories = catStage ? d.all(`select s.category name, sum(s.amount) amount from ${B}.spending_categories s
          where s.stage = ? and s.page_year = (select max(page_year) from ${B}.spending_categories x where x.stage = s.stage and x.account = s.account)
          group by 1 order by 2 desc`, catStage) : [];

      const ear = d.get(`select count(*) n, sum(amount) total, count(distinct account) items from ${B}.earmarks where fiscal_year = ?`, fy);
      const outside = d.get(`select count(*) n from ${B}.outside_sections where fiscal_year = ?`, fy);
      const row = stageTotals(d).find((r) => r.fy === fy) || {};
      return {
        fy, stage, stageLabel: (STAGES.find((s) => s[0] === stage) || [])[1], prevStage, total, prevTotal: prev.size ? prevTotal : null,
        stages: STAGES.filter(([k]) => row[k] > 0).map(([k, label]) => ({ key: k, label, total: row[k] })),
        vetoes: row.vetoes ?? null, overrides: row.overrides ?? null,
        secretariats: [...bySec.values()].sort((a, b) => b.amount - a.amount),
        departments: [...byDept.values()].sort((a, b) => b.amount - a.amount).slice(0, 25),
        top: [...withPrev].sort((a, b) => (b.amount || 0) - (a.amount || 0)).slice(0, 25),
        increases: [...moved].sort((a, b) => b.change - a.change).filter((r) => r.change > 0).slice(0, 12),
        decreases: [...moved].sort((a, b) => a.change - b.change).filter((r) => r.change < 0).slice(0, 12),
        newItems: withPrev.filter((r) => r.prev == null && r.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, 10),
        categories, categoryStage: catStage ? catStage.split("_")[2] : null,
        earmarks: ear, outsideSections: outside?.n || 0,
      };
    },

    // Chapter 70 and unrestricted aid to cities and towns, by year and by town.
    // Years where every amount is zero are a gap in the source, not real.
    // towns (town keys, see lib.townKey) keeps only those recipients, for a
    // member's district.
    localAid(d, { fy, towns: only } = {}) {
      const keep = Array.isArray(only) && only.length ? new Set(only.map(String)) : null;
      // The source repeats statewide totals as if they were towns; skip them
      const rows = d.all(`select fiscal_year fy, municipality town, program, amount from ${B}.local_aid where municipality not like 'Total %'`)
        .map((r) => ({ ...r, key: townKey(r.town), program: program(r.program) }))
        .filter((r) => !keep || keep.has(r.key));
      const byYear = new Map();
      for (const r of rows) {
        const y = byYear.get(r.fy) || { fy: r.fy, total: 0, programs: {} };
        y.total += r.amount || 0;
        y.programs[r.program] = (y.programs[r.program] || 0) + (r.amount || 0);
        byYear.set(r.fy, y);
      }
      const years = [...byYear.values()].filter((y) => y.total > 0).sort((a, b) => a.fy - b.fy);
      const programs = [...new Set(years.flatMap((y) => Object.keys(y.programs)))];
      const pick = Number(fy) && years.some((y) => y.fy === Number(fy)) ? Number(fy) : years[years.length - 1]?.fy;
      const towns = new Map();
      for (const r of rows.filter((x) => x.fy === pick || x.fy === pick - 1)) {
        const t = towns.get(r.town) || { town: r.town, key: r.key, amount: 0, prev: 0, programs: {} };
        if (r.fy === pick) { t.amount += r.amount || 0; t.programs[r.program] = (t.programs[r.program] || 0) + (r.amount || 0); }
        else t.prev += r.amount || 0;
        towns.set(r.town, t);
      }
      const gaps = [...byYear.values()].filter((y) => !(y.total > 0)).map((y) => y.fy);
      const list = [...towns.values()].filter((t) => t.amount > 0).sort((a, b) => b.amount - a.amount);
      // Per resident, from the Municipal Databank's population. Regional
      // school districts have no population, so they get none. The
      // percentile is among every city and town, even when the list is narrowed
      // to a district's towns.
      let perCapita = null;
      if (d.has("ma_local_finance")) {
        const pop = new Map(require("./town-finance.queries").queries.towns(d).map((t) => [t.key, t.population]));
        const all = new Map();
        for (const r of d.all(`select municipality town, sum(amount) amount from ${B}.local_aid where fiscal_year = ? and municipality not like 'Total %' group by municipality`, pick)) {
          const p = pop.get(townKey(r.town));
          if (p && r.amount > 0) all.set(townKey(r.town), r.amount / p);
        }
        const vals = [...all.values()].sort((a, b) => a - b);
        for (const t of list) {
          t.perCapita = all.get(t.key) ?? null;
          t.perCapitaPct = t.perCapita != null ? percentile(vals, t.perCapita) : null;
        }
        const m = vals.length >> 1;
        perCapita = vals.length ? { median: vals.length % 2 ? vals[m] : (vals[m - 1] + vals[m]) / 2, n: vals.length } : null;
      }
      return { years, programs, fy: pick, gaps, towns: list, perCapita };
    },

    // Line items whose number, name or language matches
    search(d, { text } = {}) {
      const t = String(text || "").trim();
      if (t.length < 2) return [];
      const like = `%${t.replace(/[%_]/g, "")}%`;
      const acct = t.replace(/[^0-9]/g, "");
      return d.all(`select li.account, li.name, max(li.fiscal_year) fy, c.department_name dept, c.account_type type
          from ${B}.line_items li left join ${B}.accounts c on c.account = li.account
          where li.name like ? or li.language like ? ${acct.length >= 4 ? "or li.account like ?" : ""}
          group by li.account order by ${acct.length >= 4 ? "(li.account like ?) desc," : ""} (li.name like ?) desc, fy desc, li.account limit 60`,
      ...[like, like, ...(acct.length >= 4 ? [`${acct}%`, `${acct}%`] : []), like])
        .map((r) => ({ ...r, latest: d.get(`select amount, stage, fiscal_year fy from ${B}.appropriations where account = ? and stage in ('gaa','conference','governor')
            order by fiscal_year desc, case stage when 'gaa' then 0 when 'conference' then 1 else 2 end limit 1`, r.account) || null }));
    },

    // Everything about one line item across years
    item(d, { account }) {
      const a = d.get(`select * from ${B}.accounts where account = ?`, String(account));
      const amounts = d.all(`select fiscal_year fy, stage, amount from ${B}.appropriations where account = ? order by fy`, String(account));
      if (!a && !amounts.length) throw new Error("Line item not found");
      const years = new Map();
      for (const r of amounts) {
        if (!STAGE_KEYS.includes(r.stage)) continue;
        if (!years.has(r.fy)) years.set(r.fy, { fy: r.fy });
        years.get(r.fy)[r.stage] = r.amount;
      }
      const text = d.all(`select fiscal_year fy, name, language, gov_level_one sec, gov_level_two dept, url from ${B}.line_items where account = ? order by fy desc`, String(account));
      const earmarks = d.all(`select fiscal_year fy, seq, amount, qualifier, text from ${B}.earmarks where account = ? order by fy desc, seq`, String(account));
      const categories = d.all(`select cast('20' || substr(s.stage, 3, 2) as int) fy, substr(s.stage, 6) kind, s.category, s.amount
          from ${B}.spending_categories s where s.account = ? and s.stage like '%_expended'
          and s.page_year = (select max(page_year) from ${B}.spending_categories x where x.account = s.account and x.stage = s.stage)
          order by fy`, String(account));
      return {
        account: String(account),
        name: text[0]?.name || a?.description || String(account),
        dept: a?.department_name || text[0]?.dept || null,
        sec: secretariat(text[0]?.sec || a?.gov_area_name),
        type: a?.account_type || null,
        years: [...years.values()].sort((x, y) => x.fy - y.fy),
        text, earmarks, categories,
        stages: STAGES,
      };
    },
  },
};
