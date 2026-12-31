// Boston tab: Analyze Boston data (boston.db). Payroll, 311, City Council
// roll calls, the operating and capital budgets, and the checkbook.
const X = "boston";

// The old and new 311 systems name neighborhoods differently
const HOOD = {
  "south boston / south boston waterfront": "South Boston",
  "south boston waterfront": "South Boston",
  "allston / brighton": "Allston and Brighton",
  allston: "Allston and Brighton",
  brighton: "Allston and Brighton",
  "fenway / kenmore / audubon circle / longwood": "Fenway and Longwood",
  fenway: "Fenway and Longwood",
  longwood: "Fenway and Longwood",
  "greater mattapan": "Mattapan",
  "downtown / financial district": "Downtown",
  "leather district": "Downtown",
  chinatown: "Downtown",
  "bay village": "South End",
  "west end": "Beacon Hill",
};
function hood(n) {
  const s = String(n || "").trim();
  if (!s || /^boston$/i.test(s)) return "Citywide or unknown";
  return HOOD[s.toLowerCase()] || s;
}

// Councillor names in the roll call files have typos and broken accents
const COUNCILLOR = {
  luoijeune: "Louijeune", colletta: "Coletta", pepen: "Pepén", "pep�n": "Pepén", "frnandes anderson": "Fernandes Anderson",
  webber: "Weber", worreell: "Worrell", wu: "Wu", omalley: "O'Malley",
};
function councillor(n) {
  const s = String(n || "").trim();
  if (!s || /^(vacant|vancant|w|b|wt6)$/i.test(s)) return null;
  return COUNCILLOR[s.toLowerCase()] || s;
}

// Council terms start in January of even years
const termOf = (date) => { const y = +String(date).slice(0, 4); return y - (y % 2); };

// Payroll years whose file looks like more than one year (2023 has twice the
// usual rows and no 2022 file exists), so trend lines skip them.
function payrollYears(d) {
  return d.memo("payrollYears", () => {
    const rows = d.all(`select year, count(*) n, sum(total_gross) total, sum(overtime) overtime, sum(detail) detail, sum(regular) regular
      from ${X}.employee_earnings group by year order by year`);
    const sorted = rows.map((r) => r.n).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)] || 0;
    return rows.map((r) => ({ ...r, doubtful: r.n > med * 1.6 }));
  });
}

const median = (arr) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

module.exports = {
  id: "boston",
  label: "Boston",
  order: 50,
  needs: [X],
  hood,
  councillor,
  queries: {
    // ---------- Payroll ----------
    payroll(d, { year } = {}) {
      const years = payrollYears(d);
      const good = years.filter((y) => !y.doubtful);
      const pick = Number(year) && years.some((y) => y.year === Number(year)) ? Number(year) : good[good.length - 1]?.year;
      const depts = d.all(`select department name, count(*) people, sum(total_gross) total, sum(overtime) overtime, sum(detail) detail, max(total_gross) top
        from ${X}.employee_earnings where year = ? group by department order by total desc`, pick);
      const bands = d.all(`select case when total_gross >= 300000 then '$300k and up' when total_gross >= 200000 then '$200k to $300k'
          when total_gross >= 150000 then '$150k to $200k' when total_gross >= 100000 then '$100k to $150k' when total_gross >= 50000 then '$50k to $100k'
          else 'Under $50k' end band, count(*) n from ${X}.employee_earnings where year = ? group by 1`, pick);
      const order = ["Under $50k", "$50k to $100k", "$100k to $150k", "$150k to $200k", "$200k to $300k", "$300k and up"];
      return { years, year: pick, departments: depts, bands: order.map((b) => ({ band: b, n: bands.find((x) => x.band === b)?.n || 0 })) };
    },

    // Highest paid, optionally filtered by name, title or department
    earners(d, { year, text, dept } = {}) {
      const like = `%${String(text || "").trim().replace(/[%_]/g, "")}%`;
      return d.all(`select name, department, title, regular, overtime, detail, other, retro, injured, quinn_education quinn, total_gross total
          from ${X}.employee_earnings where year = ? and (? = '%%' or name like ? or title like ? or department like ?) ${dept ? "and department = ?" : ""}
          order by total_gross desc limit 300`, Number(year), like, like, like, like, ...(dept ? [dept] : []));
    },

    // ---------- 311 ----------
    requests(d) {
      return d.memo("requests", () => {
        const monthly = d.all(`select month, sum(cases) cases, sum(on_time) on_time from ${X}.requests_311_monthly group by month order by month`);
        const range = d.get(`select min(opened) first, max(opened) last, count(*) n,
          sum(status = 'Closed') closed, sum(status in ('Open', 'In progress')) open, sum(on_time = 'ONTIME') on_time from ${X}.requests_311`);
        // Counts in SQL; days to close come back only for closed cases, for the median
        const topics = new Map(d.all(`select topic name, count(*) n, sum(status <> 'Closed') open, sum(on_time = 'OVERDUE') late
          from ${X}.requests_311 group by topic`).map((t) => [t.name, { ...t, days: [] }]));
        for (const r of d.all(`select topic, julianday(closed) - julianday(opened) days from ${X}.requests_311 where closed is not null`)) {
          if (r.days != null && r.days >= 0) topics.get(r.topic)?.days.push(r.days);
        }
        const hoods = new Map();
        for (const r of d.all(`select neighborhood, count(*) n, sum(status <> 'Closed') open, sum(on_time = 'OVERDUE') late from ${X}.requests_311 group by neighborhood`)) {
          const h = hood(r.neighborhood);
          const x = hoods.get(h) || { name: h, n: 0, open: 0, late: 0 };
          x.n += r.n; x.open += r.open; x.late += r.late;
          hoods.set(h, x);
        }
        const topicList = [...topics.values()].map((t) => ({ name: t.name, n: t.n, open: t.open, late: t.late, medianDays: median(t.days), closedN: t.days.length }))
          .sort((a, b) => b.n - a.n);
        return { monthly, range, topics: topicList.slice(0, 40), neighborhoods: [...hoods.values()].sort((a, b) => b.n - a.n) };
      });
    },

    // ---------- City Council ----------
    councilTerms(d) {
      return d.memo("councilTerms", () => {
        const out = new Map();
        for (const r of d.all(`select vote_date from ${X}.council_roll_calls`)) { const t = termOf(r.vote_date); out.set(t, (out.get(t) || 0) + 1); }
        return [...out].map(([term, n]) => ({ term, n })).sort((a, b) => b.term - a.term);
      });
    },

    council(d, { term } = {}) {
      const terms = module.exports.queries.councilTerms(d);
      const t = Number(term) && terms.some((x) => x.term === Number(term)) ? Number(term) : // Default to the latest term with a real number of roll calls (the file stops partway into one)
        terms.find((x) => x.n >= 0.3 * Math.max(...terms.map((y) => y.n)))?.term ?? terms[0]?.term;
      const calls = d.all(`select roll_call_id id, docket_number docket, subject, vote_date date from ${X}.council_roll_calls
        where vote_date >= ? and vote_date < ? order by vote_date desc, roll_call_id desc`, `${t}-01-01`, `${t + 2}-01-01`);
      const ids = new Set(calls.map((c) => c.id));
      const votes = d.all(`select v.roll_call_id id, v.councillor, v.vote from ${X}.council_votes v join ${X}.council_roll_calls c on c.roll_call_id = v.roll_call_id
        where c.vote_date >= ? and c.vote_date < ?`, `${t}-01-01`, `${t + 2}-01-01`);
      const byCall = new Map();
      for (const v of votes) {
        if (!ids.has(v.id)) continue;
        const who = councillor(v.councillor);
        const vote = v.vote === "Y" ? "Y" : v.vote === "N" ? "N" : v.vote === "NP" ? "NP" : null;
        if (!who || !vote) continue;
        if (!byCall.has(v.id)) byCall.set(v.id, new Map());
        byCall.get(v.id).set(who, vote);
      }
      const people = new Map();
      const contested = [];
      for (const c of calls) {
        const m = byCall.get(c.id) || new Map();
        const y = [...m.values()].filter((v) => v === "Y").length, n = [...m.values()].filter((v) => v === "N").length;
        c.yeas = y; c.nays = n;
        const win = y >= n ? "Y" : "N";
        if (n > 0 && y > 0) contested.push(c);
        for (const [who, v] of m) {
          const p = people.get(who) || { name: who, votes: 0, absent: 0, nays: 0, losing: 0, contested: 0 };
          if (v === "NP") p.absent++;
          else {
            p.votes++; if (v === "N") p.nays++;
            if (n > 0 && y > 0) { p.contested++; if (v !== win) p.losing++; }
          }
          people.set(who, p);
        }
      }
      // How often each pair voted the same way on contested roll calls
      const members = [...people.values()].filter((p) => p.contested >= Math.min(5, contested.length)).map((p) => p.name).sort();
      const pairs = [];
      for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
        let same = 0, both = 0;
        for (const c of contested) {
          const m = byCall.get(c.id); const a = m.get(members[i]), b = m.get(members[j]);
          if ((a === "Y" || a === "N") && (b === "Y" || b === "N")) { both++; if (a === b) same++; }
        }
        if (both) pairs.push({ a: members[i], b: members[j], both, same, rate: same / both });
      }
      return {
        terms, term: t, calls: calls.length, contested: contested.length,
        people: [...people.values()].sort((a, b) => b.votes - a.votes),
        members, pairs,
        recent: contested.slice(0, 60).map((c) => ({ ...c, subject: String(c.subject || "").replace(/\s+/g, " ").trim(), no: [...(byCall.get(c.id) || new Map())].filter(([, v]) => v === "N").map(([w]) => w) })),
      };
    },

    // ---------- Operating and capital budget ----------
    cityBudget(d) {
      const n = (c) => `cast(nullif(${c}, '') as real)`;
      const cabinets = d.all(`select coalesce(cabinet, dept) name, sum(${n("fy24_actual_expense")}) fy24, sum(${n("fy25_actual_expense")}) fy25,
          sum(${n("fy26_appropriation")}) fy26, sum(${n("fy27_budget")}) fy27 from ${X}.operating_budget where dept is not null group by 1 order by fy27 desc`);
      const depts = d.all(`select dept name, coalesce(cabinet, 'Other') cabinet, sum(${n("fy26_appropriation")}) fy26, sum(${n("fy27_budget")}) fy27
          from ${X}.operating_budget where dept is not null group by dept order by fy27 desc limit 40`);
      const kinds = d.all(`select expense_category name, sum(${n("fy26_appropriation")}) fy26, sum(${n("fy27_budget")}) fy27
          from ${X}.operating_budget where dept is not null group by 1 order by fy27 desc`);
      const capital = d.all(`select department, project_name name, project_status status, neighborhood, scope_of_work scope,
          cast(total_project_budget as real) total from ${X}.capital_plan order by total desc`);
      return { cabinets, departments: depts, kinds, capital };
    },

    // ---------- Checkbook ----------
    checkbook(d, { fy } = {}) {
      const years = d.memo("checkYears", () => d.all(`select fiscal_year fy, count(*) n, sum(monetary_amount) total from ${X}.checkbook group by 1 order by 1`));
      // Default to the year with the most payments on file (the latest is usually partial)
      const pick = Number(fy) && years.some((y) => y.fy === Number(fy)) ? Number(fy) : [...years].sort((a, b) => b.n - a.n)[0]?.fy;
      return d.memo(`checkbook:${pick}`, () => ({
        years, fy: pick,
        vendors: d.all(`select vendor_name name, count(*) payments, sum(monetary_amount) total from ${X}.checkbook where fiscal_year = ? group by 1 order by total desc limit 40`, pick),
        departments: d.all(`select dept_name name, count(*) payments, sum(monetary_amount) total from ${X}.checkbook where fiscal_year = ? group by 1 order by total desc limit 25`, pick),
        months: d.all(`select fiscal_month m, month, sum(monetary_amount) total from ${X}.checkbook where fiscal_year = ? group by 1 order by 1`, pick),
        accounts: d.all(`select account_descr name, sum(monetary_amount) total from ${X}.checkbook where fiscal_year = ? group by 1 order by total desc limit 15`, pick),
      }));
    },

    // Every payment to vendors whose name matches
    vendor(d, { name, fy } = {}) {
      return d.all(`select entered, dept_name dept, account_descr account, monetary_amount amount from ${X}.checkbook
        where vendor_name = ? ${fy ? "and fiscal_year = ?" : ""} order by monetary_amount desc limit 200`, String(name), ...(fy ? [Number(fy)] : []));
    },
  },
};
