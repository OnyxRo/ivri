// Public data tabs in Beacon Hill Data (apps/beacon/public): the database opener, the tab query loader, and the
// Elections and Town finance queries, over tiny fixture databases.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const os = require("os");
const { openAll, loadTabs, makeRunner } = require("../apps/beacon/public/db");
const { townKey } = require("../apps/beacon/public/lib");

const ATLAS = path.join(__dirname, "..", "apps", "beacon", "public");
const ATLAS_WINDOW = path.join(__dirname, "..", "apps", "beacon", "window", "public");

function makeDb(dir, name, sql, rows = {}) {
  const db = new DatabaseSync(path.join(dir, `${name}.db`));
  db.exec(sql);
  db.exec("begin");
  for (const [table, list] of Object.entries(rows)) {
    for (const r of list) {
      const keys = Object.keys(r);
      db.prepare(`insert into ${table} (${keys.join(",")}) values (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => r[k]));
    }
  }
  db.exec("commit");
  db.close();
}

function electionsFixture(dir) {
  const elections = [], candidates = [], precincts = [];
  let id = 1;
  // Two State Rep generals in 2024: one close, one unopposed. One Governor general.
  const race = (o) => { const e = { id: id++, year: 2024, stage: "General", special: 0, district_key: null, ...o }; elections.push(e); return e.id; };
  const a = race({ office: "State Representative", district: "1st Bristol", total_votes: 1000, winner: "Ann Able" });
  candidates.push({ election_id: a, name: "Ann Able", party: "Republican", votes: 505, pct: 50.5, is_winner: 1 }, { election_id: a, name: "Bo Baker", party: "Democratic", votes: 495, pct: 49.5, is_winner: 0 });
  const b = race({ office: "State Representative", district: "2nd Bristol", total_votes: 800, winner: "Cy Cole" });
  candidates.push({ election_id: b, name: "Cy Cole", party: "Democratic", votes: 800, pct: 100, is_winner: 1 }, { election_id: b, name: "All Others", party: null, votes: 3, pct: 0.4, is_winner: 0 });
  const g = race({ office: "Governor", district: "Statewide", total_votes: 300, winner: "Healey and Driscoll" });
  candidates.push({ election_id: g, name: "Healey and Driscoll", party: "Democratic", votes: 200, pct: 66.7, is_winner: 1 }, { election_id: g, name: "Diehl and Allen", party: "Republican", votes: 100, pct: 33.3, is_winner: 0 });
  // Town rows use ElectionStats' own spellings and pseudo-candidates
  for (const [town, h, d] of [["N. Andover", 120, 30], ["Boston", 80, 70]]) {
    precincts.push({ election_id: g, city_town: town, ward: "-", precinct: "1", candidate: "Healey/ Driscoll", votes: h });
    precincts.push({ election_id: g, city_town: town, ward: "-", precinct: "1", candidate: "Diehl/ Allen", votes: d });
    precincts.push({ election_id: g, city_town: town, ward: "-", precinct: "1", candidate: "Total Votes Cast", votes: h + d });
    precincts.push({ election_id: g, city_town: town, ward: "-", precinct: "1", candidate: "Blanks", votes: 5 });
  }
  makeDb(dir, "ma_elections", `
    create table elections (id integer primary key, year int, office_id int, office text, district text, stage text, party text, stage_label text,
      special int, chamber text, district_key text, url text, all_others int, blanks int, total_votes int, n_candidates int, winner text, precincts_fetched_at text);
    create table candidates (election_id int, name text, slug text, party text, votes int, pct real, is_winner int);
    create table precinct_results (election_id int, city_town text, ward text, precinct text, candidate text, votes int, primary key (election_id, city_town, ward, precinct, candidate));`,
  { elections, candidates, precinct_results: precincts });
  makeDb(dir, "ma_districts", `create table towns (town_id int, name text, county text, geometry text);`, {
    towns: [{ town_id: 1, name: "North Andover", county: "Essex", geometry: '{"type":"Polygon","coordinates":[[[-71,42.7],[-71.1,42.7],[-71.1,42.6],[-71,42.7]]]}' },
      { town_id: 2, name: "Boston", county: "Suffolk", geometry: null }],
  });
  return { a, b, g };
}

// 310 towns so "years most towns reported" has something to count
function financeFixture(dir) {
  const n = 310, rows = { municipalities: [], avg_single_family_tax_bill: [], tax_rates_by_class: [], tax_levies_by_class: [], state_aid: [], revenue_by_source: [],
    long_term_debt: [], bond_ratings: [], population: [], income_per_capita: [], labor_force: [], revenue_vs_expenditure_per_capita: [] };
  for (let i = 0; i < n; i++) {
    const code = String(i + 1).padStart(3, "0"), name = i === 0 ? "Manchester By The Sea" : `Town ${i}`;
    rows.municipalities.push({ dor_code: code, name, county: "Essex" });
    rows.population.push({ dor_code: code, municipality: name, year: 2024, value: 1000 + i });
    for (const fy of [2025, 2026]) {
      rows.avg_single_family_tax_bill.push({ dor_code: code, municipality: name, fiscal_year: fy, single_family_tax_bill: 1000 * (i + 1) + (fy - 2025), average_single_family_value: 500000, average_tax_bill_as_a_pct_of_income: 5 });
      rows.tax_rates_by_class.push({ dor_code: code, municipality: name, fiscal_year: fy, residential: 10 + (i % 5), commercial: 20 });
      rows.state_aid.push({ dor_code: code, municipality: name, fiscal_year: fy, receipts: 300, charges_assessments: 100, net_state_aid: 200 });
    }
    // An early FY2027 filing from just one town must not become "the latest year"
    if (i === 0) rows.avg_single_family_tax_bill.push({ dor_code: code, municipality: name, fiscal_year: 2027, single_family_tax_bill: 999999 });
    rows.bond_ratings.push({ dor_code: code, name, rating_agency: "Moodys", year: 2020, value: "Aa2" }, { dor_code: code, name, rating_agency: "Moodys", year: 2024, value: "Aa1" });
    // labor_force has no dor_code in the real data either
    rows.labor_force.push({ dor_code: "", municipality: name, year: 2022, unemployment_rate: 3.5, labor_force: 500 });
  }
  makeDb(dir, "ma_local_finance", `
    create table municipalities (dor_code text, name text, county text);
    create table avg_single_family_tax_bill (dor_code text, municipality text, fiscal_year int, single_family_values int, single_family_parcels int, average_single_family_value int,
      single_family_tax_bill int, single_family_tax_bill_as_pct_of_value real, dor_income_per_capita int, average_tax_bill_as_a_pct_of_income real, rank int);
    create table tax_rates_by_class (dor_code text, municipality text, fiscal_year int, residential real, open_space real, commercial real, industrial real, personal_property real);
    create table tax_levies_by_class (dor_code text, municipality text, fiscal_year int, residential_levy real, open_space_levy real, commercial_levy real, industrial_levy real, personal_property_levy real, total_levy real);
    create table state_aid (dor_code text, municipality text, fiscal_year int, receipts int, charges_assessments int, net_state_aid int);
    create table revenue_by_source (dor_code text, municipality text, fiscal_year int, tax_levy real, state_aid real, local_receipts real, all_other real, totals_without_enterprise_and_cpa_funds_total_receipts real);
    create table long_term_debt (dor_code text, municipality text, fiscal_year int, total_outstanding_debt_schedule_a_part_10 real, outstanding_debt_per_capita real, debt_service_as_a_pct_of_budget real, total_budget real);
    create table bond_ratings (dor_code text, name text, rating_agency text, year int, value text);
    create table population (dor_code text, municipality text, county text, year int, value int);
    create table income_per_capita (dor_code text, municipality text, year int, value int);
    create table labor_force (dor_code text, municipality text, year int, labor_force int, employed int, unemployed int, unemployment_rate real);
    create table revenue_vs_expenditure_per_capita (dor_code text, municipality text, fiscal_year int, revenues_per_capita real, expenditures_per_capita real);`, rows);
}

// Windows can't delete an open database, so close it before removing the folder
function tmpdir(t, onBeforeRemove) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-atlas-"));
  t.after(() => { if (onBeforeRemove) onBeforeRemove(); fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

function boot(t) {
  let d = null;
  const dir = tmpdir(t, () => d && d.db.close());
  const ids = electionsFixture(dir);
  financeFixture(dir);
  d = openAll(dir);
  return { dir, d, ids, run: makeRunner(d, loadTabs(path.join(ATLAS, "tabs"))) };
}

test("atlas opens every present database read-only and names the missing ones", (t) => {
  const { d } = boot(t);
  assert.deepEqual(d.present, ["ma_elections", "ma_districts", "ma_local_finance"]);
  assert.ok(d.missing.includes("congress") && d.missing.includes("boston"));
  assert.equal(d.get("select count(*) n from ma_districts.towns").n, 2);
  assert.throws(() => d.db.exec("create table ma_districts.x (a)"), /readonly/);
  assert.throws(() => d.need("congress"), /Not loaded yet: congress/);
  assert.throws(() => openAll(tmpdir(t)), /No databases found/);
});

test("atlas runs only real tab queries and checks the tab's databases", (t) => {
  const { d, run } = boot(t);
  assert.throws(() => run("elections.nope"), /Unknown query/);
  assert.throws(() => run("nope.options"), /Unknown query/);
  assert.throws(() => run("elections._x"), /Unknown query/);
  const fake = makeRunner(d, [{ id: "fed", needs: ["congress"], queries: { x: () => 1 } }]);
  assert.throws(() => fake("fed.x"), /Not loaded yet: congress/);
});

test("every query module has a window script and the reverse", () => {
  const q = fs.readdirSync(path.join(ATLAS, "tabs")).filter((f) => f.endsWith(".queries.js")).map((f) => f.replace(".queries.js", ""));
  const w = fs.readdirSync(path.join(ATLAS_WINDOW, "tabs")).filter((f) => f.endsWith(".js")).map((f) => f.replace(".js", ""));
  assert.deepEqual(q.sort(), w.sort());
  for (const id of q) assert.equal(require(path.join(ATLAS, "tabs", `${id}.queries.js`)).id, id);
});

test("town names match across ElectionStats, MassGIS and DLS spellings", () => {
  assert.equal(townKey("N. Andover"), townKey("North Andover"));
  assert.equal(townKey("Manchester-by-the-Sea"), townKey("Manchester By The Sea"));
  assert.equal(townKey("W. Tisbury"), "west tisbury");
});

test("elections overview counts contested, unopposed and seats by party", (t) => {
  const { run } = boot(t);
  const ov = run("elections.overview", { office: "State Representative", stage: "General" });
  const y = ov.years.find((x) => x.year === 2024);
  assert.equal(y.races, 2);
  assert.equal(y.contested, 1, "All Others doesn't make a race contested");
  assert.equal(y.uncontested, 1);
  assert.deepEqual(y.seats, { D: 1, R: 1, I: 0 });
  assert.equal(y.under5, 1);
  assert.equal(ov.statewide, false);
  assert.equal(run("elections.overview", { office: "Governor", stage: "General" }).statewide, true);
});

test("elections races carry the top two and the margin", (t) => {
  const { run, ids } = boot(t);
  const races = run("elections.races", { office: "State Representative", stage: "General", year: 2024 });
  const close = races.find((r) => r.id === ids.a);
  assert.equal(close.first.name, "Ann Able");
  assert.equal(close.second.name, "Bo Baker");
  assert.ok(Math.abs(close.margin - 1) < 1e-9);
  const solo = races.find((r) => r.id === ids.b);
  assert.equal(solo.second, null);
  assert.equal(solo.contested, false);
});

test("a race's town results skip Total Votes Cast and Blanks and match ticket names to parties", (t) => {
  const { run, ids } = boot(t);
  const r = run("elections.race", { id: ids.g });
  assert.deepEqual(r.townTop, ["Healey/ Driscoll", "Diehl/ Allen"]);
  assert.equal(r.parties["Healey/ Driscoll"], "Democratic");
  assert.equal(r.parties["Diehl/ Allen"], "Republican");
  const na = r.towns.find((x) => x.town === "N. Andover");
  assert.equal(na.key, "north andover");
  assert.equal(na.total, 150);
  assert.equal(na.winner, "Healey/ Driscoll");
  assert.equal(na.winnerShare, 80);
  assert.equal(run("elections.shapes").find((s) => s.key === na.key).name, "North Andover");
});

test("town finance medians and rankings ignore a year few towns have reported", (t) => {
  const { run } = boot(t);
  const med = run("town-finance.medians");
  assert.deepEqual(med.bill.map((m) => m[0]), [2025, 2026]);
  const rk = run("town-finance.rankings");
  assert.equal(rk.billYear, 2026);
  const first = rk.towns.find((x) => x.name === "Manchester By The Sea");
  assert.equal(first.bill, 1001, "FY2026 bill, not the lone FY2027 filing");
  assert.equal(first.aidPerCapita, 200 / 1000);
  assert.equal(first.unemployment, 3.5, "labor force joined by town name");
  assert.equal(first.moodys, "Aa1");
});

test("town finance returns one town's yearly series", (t) => {
  const { run } = boot(t);
  const towns = run("town-finance.towns");
  assert.equal(towns.length, 310);
  const tw = run("town-finance.town", { code: "002" });
  assert.equal(tw.town.name, "Town 1");
  assert.deepEqual(tw.bills.map((b) => b.fy), [2025, 2026]);
  assert.equal(tw.labor[0].rate, 3.5);
  assert.equal(tw.ratings[0].value, "Aa1");
  assert.throws(() => run("town-finance.town", { code: "999" }), /Town not found/);
});

test("town finance context: median and percentile in the town's own year", (t) => {
  const { run } = boot(t);
  const c = run("town-finance.context", { code: "002" });
  assert.equal(c.name, "Town 1");
  const bill = c.measures.bill;
  assert.equal(bill.year, 2026);
  assert.equal(bill.value, 2001);
  assert.equal(bill.n, 310);
  assert.equal(bill.median, 155501, "middle of 1,001 to 310,001 in steps of 1,000");
  assert.equal(bill.pct, 0, "second lowest of 310 rounds to 0");
  assert.equal(c.measures.aidPerCapita.value, 200 / 1001);
  // The fixture has no EQV or land area, so no town has peers; the rest still works
  assert.deepEqual(c.peers, []);
  assert.equal(bill.peerMedian, null);
  // A lone early FY2027 filing isn't compared with one town: its FY2026 is used
  assert.equal(run("town-finance.context", { code: "001" }).measures.bill.year, 2026);
  assert.equal(run("town-finance.context", { code: "999" }), null);
});

// ---------- State budget, Boston and State contracts ----------

function moneyFixture(dir) {
  const acct = (account, name, type, sec) => ({ account, description: name, account_type: type, gov_area_name: sec, department_name: `${name} dept` });
  makeDb(dir, "ma_budget", `
    create table accounts (account text, dept text, description text, type_code text, account_type text, gov_area text, gov_area_name text, department_name text, secretariat text, secretariat_name text);
    create table appropriations (account text, fiscal_year int, stage text, amount real, source_file text);
    create table line_items (account text, fiscal_year int, name text, language text, gov_level_one text, gov_level_two text, gov_level_three text, status text, veto text, url text);
    create table earmarks (account text, fiscal_year int, seq int, amount real, qualifier text, text text);
    create table local_aid (fiscal_year int, municipality text, program text, amount real);
    create table outside_sections (fiscal_year int, section text, budget_section text, title text, text text, url text);
    create table spending_categories (account text, fiscal_year int, stage text, category text, amount real, page_year int);`, {
    accounts: [acct("70610008", "Chapter 70", "Budgetary Direct Appropriations", "Executive Office of Education"),
      acct("40000500", "MassHealth", "Budgetary Direct Appropriations", "Executive Office of Health and Human Services"),
      acct("99990001", "Federal grant", "Federal Grant Spending", "Executive Office of Education")],
    appropriations: [
      { account: "70610008", fiscal_year: 2026, stage: "gaa", amount: 100 }, { account: "70610008", fiscal_year: 2027, stage: "governor", amount: 110 },
      { account: "70610008", fiscal_year: 2027, stage: "gaa", amount: 120 }, { account: "40000500", fiscal_year: 2026, stage: "gaa", amount: 50 },
      { account: "40000500", fiscal_year: 2027, stage: "governor", amount: 45 }, { account: "40000500", fiscal_year: 2027, stage: "gaa", amount: 40 },
      // Off-budget: in the GAA but never in the Governor's numbers
      { account: "99990001", fiscal_year: 2027, stage: "gaa", amount: 1000 },
    ],
    line_items: [{ account: "70610008", fiscal_year: 2027, name: "Chapter 70 Aid", language: "For school aid to cities and towns", gov_level_one: "Education" }],
    earmarks: [{ account: "70610008", fiscal_year: 2027, seq: 1, amount: 5, qualifier: "not less than", text: "for a school" }],
    local_aid: [
      { fiscal_year: 2026, municipality: "Boston", program: "7061-0008\nChapter 70", amount: 10 },
      { fiscal_year: 2027, municipality: "Boston", program: "Chapter 70", amount: 12 },
      { fiscal_year: 2027, municipality: "Boston", program: "Unrestricted\nGeneral\nGovernment Aid", amount: 3 },
      { fiscal_year: 2027, municipality: "Total Municipal Aid", program: "Chapter 70", amount: 999 },
      { fiscal_year: 2025, municipality: "Boston", program: "Chapter 70", amount: 0 },
    ],
    spending_categories: [
      { account: "70610008", fiscal_year: 2026, stage: "c_27_gaa", category: "Grants", amount: 1, page_year: 2026 },
      { account: "70610008", fiscal_year: 2027, stage: "c_27_gaa", category: "Grants", amount: 120, page_year: 2027 },
    ],
  });

  const earn = [];
  for (const year of [2021, 2024, 2025]) for (let i = 0; i < 10; i++) earn.push({ year, name: `Person ${i}`, department: i < 6 ? "Police" : "Library", title: "Officer", regular: 100, overtime: i < 6 ? 50 : 0, detail: 0, total_gross: i < 6 ? 150 : 100 });
  // A year whose file holds two years of rows
  for (let i = 0; i < 25; i++) earn.push({ year: 2023, name: `Person ${i}`, department: "Police", title: "Officer", regular: 100, overtime: 0, detail: 0, total_gross: 100 });
  const calls = [], votes = [];
  const call = (id, date, v) => { calls.push({ roll_call_id: id, docket_number: `0${id}`, subject: `Vote ${id}`, vote_date: date }); for (const [who, x] of Object.entries(v)) votes.push({ roll_call_id: id, councillor: who, vote: x }); };
  for (let i = 1; i <= 6; i++) call(i, "2022-03-01", { Wu: "Y", Flynn: i <= 3 ? "N" : "Y", Luoijeune: "Y", Vacant: "Y", Baker: i === 1 ? "NP" : "Y" });
  call(7, "2024-02-01", { Wu: "Y", Flynn: "Y" });
  makeDb(dir, "boston", `
    create table employee_earnings (year int, name text, department text, title text, regular real, retro real, other real, overtime real, injured real, detail real, quinn_education real, total_gross real, zip text);
    create table requests_311 (case_id text, opened text, closed text, target text, status text, closure_reason text, topic text, service text, department text, team text, source text, on_time text, neighborhood text, address text, zip text, ward text, precinct text, council_district text, police_district text, latitude text, longitude text, system text);
    create table requests_311_monthly (month text, topic text, neighborhood text, department text, cases int, on_time int, system text);
    create table council_roll_calls (roll_call_id int, docket_number text, subject text, vote_date text);
    create table council_votes (roll_call_id int, councillor text, vote text);
    create table operating_budget (id int, cabinet text, dept text, program text, expense_category text, fy24_actual_expense text, fy25_actual_expense text, fy26_appropriation text, fy27_budget text);
    create table capital_plan (id int, department text, project_name text, project_status text, neighborhood text, scope_of_work text, total_project_budget int);
    create table checkbook (id int, entered text, fiscal_month int, month text, fiscal_year int, vendor_name text, account_descr text, dept_name text, monetary_amount real);`, {
    employee_earnings: earn,
    requests_311: [
      { case_id: "1", opened: "2026-01-01 00:00:00", closed: "2026-01-03 00:00:00", status: "Closed", topic: "Pothole", on_time: "ONTIME", neighborhood: "Allston / Brighton" },
      { case_id: "2", opened: "2026-01-01 00:00:00", closed: null, status: "Open", topic: "Pothole", on_time: "OVERDUE", neighborhood: "Brighton" },
      { case_id: "3", opened: "2026-01-02 00:00:00", closed: "2026-01-02 12:00:00", status: "Closed", topic: "Trash", on_time: "ONTIME", neighborhood: "Dorchester" },
    ],
    requests_311_monthly: [{ month: "2026-01", topic: "Pothole", cases: 2, on_time: 1, system: "old" }, { month: "2026-01", topic: "Trash", cases: 1, on_time: 1, system: "new" }],
    council_roll_calls: calls, council_votes: votes,
    operating_budget: [
      { id: 1, cabinet: "Education Cabinet", dept: "BPS", expense_category: "Personnel Services", fy26_appropriation: "100", fy27_budget: "110" },
      { id: 2, cabinet: null, dept: null, fy26_appropriation: "100", fy27_budget: "110" },
    ],
    capital_plan: [{ id: 1, department: "BPS", project_name: "Roof", project_status: "In Design", neighborhood: "Dorchester", total_project_budget: 5 }],
    checkbook: [
      { id: 1, fiscal_year: 2025, fiscal_month: 1, month: "July", vendor_name: "Acme", account_descr: "Supplies", dept_name: "BPS", monetary_amount: 10 },
      { id: 2, fiscal_year: 2025, fiscal_month: 1, month: "July", vendor_name: "Acme", account_descr: "Supplies", dept_name: "BPS", monetary_amount: 5 },
      { id: 3, fiscal_year: 2026, fiscal_month: 1, month: "July", vendor_name: "Beta", account_descr: "Supplies", dept_name: "BPS", monetary_amount: 1 },
    ],
  });

  makeDb(dir, "ma_contracts", `
    create table contracts (blanket_id text, bid_id text, description text, vendor text, type_code text, dollars_spent real, organization text, status text, begin_date text, end_date text, url text, fetched_at text);
    create table open_bids (bid_id text, organization text, blanket text, buyer text, description text, opening_date text, awarded_vendors text, status text, alternate_id text, url text, fetched_at text);`, {
    contracts: [
      { blanket_id: "PO-1", bid_id: "BD-1", description: "MED56 - Pharmaceutical Prime Vendor", vendor: "Cardinal Health", dollars_spent: 170, organization: "OSD", begin_date: "2023-07-01", end_date: "2027-06-30" },
      { blanket_id: "PO-2", bid_id: "BD-1", description: "MED56 - Pharmaceutical Prime Vendor", vendor: "Solicitation Enabled", dollars_spent: 30, organization: "OSD", begin_date: "2023-07-01", end_date: "2029-06-30" },
      { blanket_id: "PO-3", bid_id: "BD-3", description: "ITS75 - Software", vendor: "Cardinal Health", dollars_spent: 5, organization: "OSD", begin_date: "2023-07-01", end_date: "2030-06-30" },
    ],
    open_bids: [
      { bid_id: "B1", organization: "DPH", description: "Snow removal", opening_date: "2026-11-10 10:00", status: "Sent" },
      { bid_id: "B2", organization: "DPH", description: "Placeholder date", opening_date: "2229-12-31 17:00", status: "Sent" },
      { bid_id: "B3", organization: "City of Boston", description: "Past", opening_date: "2021-03-19 17:00", status: "Opened" },
    ],
  });
}

function bootMoney(t) {
  let d = null;
  const dir = tmpdir(t, () => d && d.db.close());
  moneyFixture(dir);
  d = openAll(dir);
  return { d, run: makeRunner(d, loadTabs(path.join(ATLAS, "tabs"))) };
}

test("budget compares stages on-budget only and finds the year's changes", (t) => {
  const { run } = bootMoney(t);
  const ov = run("budget.overview");
  const fy27 = ov.years.find((y) => y.fy === 2027);
  assert.equal(fy27.gaa, 160, "the federal grant account stays out of the GAA total");
  assert.equal(fy27.governor, 155);
  assert.equal(ov.final[2027], "gaa");
  const y = run("budget.year", { fy: 2027 });
  assert.equal(y.total, 160);
  assert.equal(y.prevTotal, 150);
  assert.equal(y.secretariats[0].name, "Education", "line item and account spellings merge");
  assert.equal(y.increases[0].account, "70610008");
  assert.equal(y.decreases[0].change, -10);
  assert.deepEqual(y.categories.map((c) => [c.name, c.amount]), [["Grants", 120]], "only the newest page's copy of a category row");
  assert.equal(y.earmarks.n, 1);
  assert.throws(() => run("budget.year", { fy: 1999 }), /No budget/);
});

test("budget local aid cleans program names and skips totals and empty years", (t) => {
  const { run } = bootMoney(t);
  const a = run("budget.localAid", {});
  assert.equal(a.fy, 2027);
  assert.deepEqual(a.gaps, [2025]);
  assert.deepEqual(a.programs.sort(), ["Chapter 70 school aid", "Unrestricted general government aid"]);
  assert.deepEqual(a.towns.map((x) => [x.town, x.amount, x.prev]), [["Boston", 15, 10]], "Total Municipal Aid is not a town");
  assert.equal(a.perCapita, null, "no population without the Municipal Databank");
});

test("budget line item search and history", (t) => {
  const { run } = bootMoney(t);
  assert.equal(run("budget.search", { text: "7061-0008" })[0].account, "70610008");
  assert.equal(run("budget.search", { text: "school aid" })[0].account, "70610008", "matches the language");
  assert.deepEqual(run("budget.search", { text: "x" }), []);
  const it = run("budget.item", { account: "70610008" });
  assert.equal(it.name, "Chapter 70 Aid");
  assert.equal(it.sec, "Education");
  assert.deepEqual(it.years.map((y) => [y.fy, y.gaa]), [[2026, 100], [2027, 120]]);
  assert.equal(it.earmarks[0].qualifier, "not less than");
  assert.throws(() => run("budget.item", { account: "00000000" }), /not found/);
});

test("boston payroll flags a doubled year and filters earners", (t) => {
  const { run } = bootMoney(t);
  const p = run("boston.payroll", {});
  assert.equal(p.year, 2025, "defaults to the latest normal year");
  assert.equal(p.years.find((y) => y.year === 2023).doubtful, true);
  assert.equal(p.departments[0].name, "Police");
  assert.equal(p.departments[0].overtime, 300);
  assert.equal(run("boston.earners", { year: 2025, text: "" }).length, 10);
  assert.equal(run("boston.earners", { year: 2025, text: "", dept: "Library" }).length, 4);
  assert.equal(run("boston.earners", { year: 2025, text: "Person 3" })[0].name, "Person 3");
});

test("boston 311 merges neighborhood spellings and finds time to close", (t) => {
  const { run } = bootMoney(t);
  const r = run("boston.requests");
  assert.equal(r.range.n, 3);
  assert.equal(r.neighborhoods.find((h) => h.name === "Allston and Brighton").n, 2);
  const pot = r.topics.find((x) => x.name === "Pothole");
  assert.equal(pot.open, 1);
  assert.equal(pot.medianDays, 2);
  assert.deepEqual(r.monthly.map((m) => [m.month, m.cases]), [["2026-01", 3]]);
});

test("boston council fixes names, counts the losing side and pairs", (t) => {
  const { run } = bootMoney(t);
  const c = run("boston.council", {});
  assert.equal(c.term, 2022, "the short latest term isn't the default");
  assert.deepEqual(c.terms.map((x) => x.term), [2024, 2022]);
  assert.equal(c.calls, 6);
  assert.equal(c.contested, 3);
  const flynn = c.people.find((p) => p.name === "Flynn");
  assert.equal(flynn.losing, 3);
  assert.ok(c.people.some((p) => p.name === "Louijeune"), "typo fixed");
  assert.ok(!c.people.some((p) => /vacant/i.test(p.name)), "vacant seats dropped");
  assert.equal(c.people.find((p) => p.name === "Baker").absent, 1);
  const pair = c.pairs.find((x) => x.a === "Flynn" && x.b === "Wu");
  assert.equal(pair.rate, 0);
  assert.deepEqual(c.recent[0].no, ["Flynn"]);
});

test("boston city budget skips the grand total row and checkbook defaults to the fullest year", (t) => {
  const { run } = bootMoney(t);
  const b = run("boston.cityBudget");
  assert.deepEqual(b.cabinets.map((x) => [x.name, x.fy27]), [["Education Cabinet", 110]]);
  assert.equal(b.capital[0].total, 5);
  const k = run("boston.checkbook", {});
  assert.equal(k.fy, 2025);
  assert.deepEqual(k.vendors.map((v) => [v.name, v.total, v.payments]), [["Acme", 15, 2]]);
  assert.equal(run("boston.vendor", { name: "Acme", fy: 2025 }).length, 2);
});

test("contracts relabel shared contracts, skip placeholder bid dates and link siblings", (t) => {
  const { run } = bootMoney(t);
  const o = run("contracts.overview", { today: "2026-11-06" });
  assert.equal(o.contracts, 3);
  assert.equal(o.spent, 205);
  assert.equal(o.multi, 1);
  assert.equal(o.topVendors[0].name, "Cardinal Health");
  assert.ok(o.topVendors.some((v) => v.name === "Multiple vendors"));
  assert.equal(o.categories[0].name, "Medical");
  assert.equal(o.endingCount, 1, "only the contract ending within 12 months");
  assert.equal(o.upcomingCount, 1, "a 2229 placeholder date is not upcoming");
  assert.equal(o.bids, 3);
  const s = run("contracts.search", { text: "pharm" });
  assert.equal(s.contracts.length, 2);
  const c = run("contracts.contract", { id: "PO-1" });
  assert.equal(c.sameBid[0].vendor, "Multiple vendors");
  assert.equal(c.sameVendor[0].id, "PO-3");
  assert.throws(() => run("contracts.contract", { id: "nope" }), /not found/);
});
