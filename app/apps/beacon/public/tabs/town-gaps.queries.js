// Expected vs actual: what the town model (servers/datasette/ma-money/town_model.py)
// expects each town's finance numbers to be from its structural drivers, and
// the towns furthest from that. Two tables in ma_local_finance:
// town_model_outcomes (one row per outcome, with cross-validated fit) and
// town_model (one row per town per outcome). See docs/town-model.md.
const F = "ma_local_finance";

// Not memoized: a run by hand can add the tables while Beacon is open
const has = (d) => d.all(`select name from ${F}.sqlite_master where type = 'table' and name in ('town_model', 'town_model_outcomes')`).length === 2;

function outcomes(d) {
  if (!has(d)) return [];
  return d.all(`select outcome, label, unit, note, fiscal_year, towns, r2, r2_log, median_abs_pct_error, mae, gbm_r2_log,
                interval_low_pct, interval_high_pct, coverage, outside, shown, features, feature_years, trained_at
                from ${F}.town_model_outcomes order by rowid`)
    .map((o) => ({ ...o, features: JSON.parse(o.features || "[]"), feature_years: JSON.parse(o.feature_years || "{}") }));
}

function row(r) {
  const drivers = JSON.parse(r.drivers || "[]");
  return { ...r, drivers };
}

module.exports = {
  id: "town-gaps",
  label: "Expected vs actual",
  order: 21,
  needs: [F],
  queries: {
    outcomes(d) { return outcomes(d); },

    // One town: every shown outcome with its expected value and top drivers
    town(d, { code }) {
      if (!has(d)) return { ready: false, outcomes: [] };
      const os = outcomes(d);
      const rows = d.all(`select * from ${F}.town_model where dor_code = ?`, String(code)).map(row);
      return {
        ready: true,
        outcomes: os.map((o) => {
          const r = rows.find((x) => x.outcome === o.outcome);
          return { ...o, town: r ? { ...r, drivers: r.drivers.slice(0, 3) } : null };
        }),
      };
    },

    // The biggest gaps for one outcome: furthest above and below expected,
    // measured against the interval (gap_score past 1 or -1 is outside it)
    gaps(d, { outcome, limit = 25 }) {
      if (!has(d)) return { ready: false };
      const os = outcomes(d);
      const o = os.find((x) => x.outcome === outcome && x.shown) || os.find((x) => x.shown);
      if (!o) return { ready: true, outcomes: os, outcome: null };
      const n = Math.max(1, Math.min(351, Number(limit) || 25));
      const cols = `t.dor_code, t.municipality, m.county, t.actual, t.expected, t.low, t.high, t.gap_pct, t.gap_score, t.outside, t.drivers`;
      const q = (dir) => d.all(`select ${cols} from ${F}.town_model t left join ${F}.municipalities m using (dor_code)
                                where t.outcome = ? and t.gap_score ${dir === "desc" ? ">" : "<"} 0
                                order by t.gap_score ${dir} limit ?`, o.outcome, n).map(row)
        .map((r) => ({ ...r, drivers: r.drivers.slice(0, 3) }));
      const all = d.all(`select t.dor_code, t.municipality, m.county, t.actual, t.expected, t.low, t.high, t.gap_pct, t.gap_score, t.outside
                         from ${F}.town_model t left join ${F}.municipalities m using (dor_code) where t.outcome = ? order by t.municipality`, o.outcome);
      return { ready: true, outcomes: os, outcome: o, above: q("desc"), below: q("asc"), all };
    },
  },
};
