// Public Data district map: member matching, term counts, clusters and the
// district detail, over tiny fixture databases. System Node's sqlite has no
// FTS5, so term matching runs through the title search fallback here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { DatabaseSync } = require("node:sqlite");
const { openAll, loadTabs, makeRunner } = require("../apps/beacon/public/db");
const tab = require("../apps/beacon/public/tabs/districts.queries");

function makeDb(dir, name, sql, rows = {}) {
  const db = new DatabaseSync(path.join(dir, `${name}.db`));
  db.exec(sql);
  for (const [table, list] of Object.entries(rows)) for (const r of list) {
    const keys = Object.keys(r);
    db.prepare(`insert into ${table} (${keys.join(",")}) values (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => r[k]));
  }
  db.close();
}

const SQ = (x) => JSON.stringify({ type: "Polygon", coordinates: [[[x, 42], [x + 0.1, 42], [x + 0.1, 42.1], [x, 42]]] });

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-dm-"));
  makeDb(dir, "ma_districts", `
    create table house_districts (district_key text, name text, dist_code text, number int, member_code text, rep_name text, rep_party text, url text, sq_miles real, geometry text);
    create table senate_districts (district_key text, name text, number int, member_code text, senator_name text, senator_party text, url text, sq_miles real, geometry text);
    create table congressional_districts (district_key text, name text, number int, rep_name text, rep_party text, url text, map_congress int, sq_miles real, geometry text);
    create table wards_precincts (id text, town_id int, town text, ward text, precinct text, name text, pop_2020 int, sq_miles real, geometry text);`, {
    house_districts: [
      // Code with a trailing space and different case: matched by seat name
      { district_key: "house:1st essex", name: "1st Essex", member_code: "AAA1 ", rep_name: "Ann Able", rep_party: "D", sq_miles: 10, geometry: SQ(-71) },
      { district_key: "house:2nd essex", name: "2nd Essex", member_code: "BBB9", rep_name: "Bo Baker", rep_party: "R", sq_miles: 20, geometry: SQ(-71.2) },
      { district_key: "house:3rd essex", name: "3rd Essex", member_code: "CCC1", rep_name: "Cy Cole", rep_party: "D", sq_miles: 5, geometry: SQ(-71.4) },
      { district_key: "house:4th essex", name: "4th Essex", member_code: null, rep_name: "Open Open", rep_party: null, sq_miles: 5, geometry: SQ(-71.6) },
    ],
    wards_precincts: [
      { town: "Lynn", ward: "1", precinct: "1", pop_2020: 3000 },
      { town: "Lynn", ward: "1", precinct: "2", pop_2020: 2000 },
      { town: "Saugus", ward: null, precinct: "1", pop_2020: 4000 },
    ],
  });
  makeDb(dir, "ma_politics", `
    create table legislators (member_code text primary key, name text, branch text, district text, party text, leadership_position text);
    create table bills (id text primary key, bill_number text, docket_number text, title text, primary_sponsor_name text, url text);
    create table bill_sponsors (bill_id text, sponsor_id text, role text);
    create table committees (code text, full_name text, short_name text, house_chair text, senate_chair text);
    create table committee_members (committee_code text, member_code text);
    create table roll_call_votes (roll_call_id text, member_code text, vote text);
    create table legislator_ocpf (member_code text, cpf_id int);
    create table ocpf_reports (report_id int, cpf_id int, report_type_description text, amendment_to_report_id int, report_year int, receipts_total real, expenditures_total real, end_balance text, end_date text);
    create table ocpf_report_items (item_id int, report_id int, record_type_id int, amount real, name text, first_name text);`, {
    legislators: [
      { member_code: "aaa1", name: "Ann Able", branch: "House", district: "1st Essex", party: "Democrat" },
      { member_code: "BBB2", name: "Bo Baker", branch: "House", district: "Second Essex", party: "Republican" },
      { member_code: "CCC1", name: "Cy Cole", branch: "House", district: "3rd Essex", party: "Democrat", leadership_position: "Speaker" },
    ],
    bills: [
      { id: "H1", bill_number: "H1", title: "An Act relative to animal welfare" },
      { id: "H2", bill_number: "H2", title: "An Act relative to animal welfare in shelters" },
      { id: "H3", bill_number: "H3", title: "An Act on affordable housing" },
      { id: "H4", bill_number: "H4", title: "An Act on zoning" },
    ],
    bill_sponsors: [
      { bill_id: "H1", sponsor_id: "aaa1", role: "primary" }, { bill_id: "H2", sponsor_id: "aaa1", role: "primary" },
      { bill_id: "H2", sponsor_id: "BBB2", role: "cosponsor" },
      { bill_id: "H3", sponsor_id: "BBB2", role: "primary" }, { bill_id: "H4", sponsor_id: "BBB2", role: "cosponsor" },
    ],
    committees: [{ code: "J1", full_name: "Agriculture", short_name: "Agriculture", house_chair: "aaa1" }],
    committee_members: [{ committee_code: "J1", member_code: "aaa1" }],
    legislator_ocpf: [{ member_code: "aaa1", cpf_id: 7 }],
    ocpf_reports: [
      { report_id: 1, cpf_id: 7, report_type_description: "Deposit Report", receipts_total: 150 },
      { report_id: 2, cpf_id: 7, report_type_description: "Bank Report", receipts_total: 1200, expenditures_total: 300, end_balance: "900", end_date: "2025-06-30" },
      { report_id: 3, cpf_id: 7, report_type_description: "Deposit Report" },
      { report_id: 4, cpf_id: 7, report_type_description: "Deposit Report", amendment_to_report_id: 3 },
    ],
    ocpf_report_items: [
      { item_id: 1, report_id: 1, record_type_id: 201, amount: 100, name: "Doe", first_name: "Jo" },
      { item_id: 2, report_id: 1, record_type_id: 201, amount: 50, name: "Doe", first_name: "Jo" },
      { item_id: 3, report_id: 2, record_type_id: 201, amount: 999, name: "Bank", first_name: "" },
      { item_id: 4, report_id: 3, record_type_id: 201, amount: 500, name: "Old", first_name: "" },
      { item_id: 5, report_id: 4, record_type_id: 201, amount: 25, name: "New", first_name: "" },
      { item_id: 6, report_id: 1, record_type_id: 301, amount: 70, name: "Spent", first_name: "" },
    ],
  });
  makeDb(dir, "ma_elections", `
    create table elections (id integer primary key, year int, office text, district text, stage text, special int, chamber text, district_key text, total_votes int);
    create table candidates (election_id int, name text, party text, votes int, pct real, is_winner int);
    create table precinct_results (election_id int, city_town text, ward text, precinct text, candidate text, votes int);`, {
    elections: [
      { id: 1, year: 2024, stage: "General", special: 0, district_key: "house:1st essex", total_votes: 100 },
      { id: 2, year: 2024, stage: "General", special: 0, district_key: "house:2nd essex", total_votes: 100 },
      { id: 3, year: 2024, stage: "General", special: 0, district_key: "house:3rd essex", total_votes: 100 },
    ],
    candidates: [
      { election_id: 1, name: "Ann Able", party: "Democratic", votes: 55, pct: 55 }, { election_id: 1, name: "Zed", party: "Republican", votes: 45, pct: 45 },
      { election_id: 1, name: "All Others", votes: 1, pct: 1 },
      { election_id: 2, name: "Bo Baker", party: "Republican", votes: 99, pct: 99 },
      { election_id: 3, name: "Cy Cole", party: "Democratic", votes: 99, pct: 99 },
    ],
    precinct_results: [
      { election_id: 1, city_town: "Lynn", ward: "1", precinct: "1", candidate: "Ann Able", votes: 30 },
      { election_id: 1, city_town: "Lynn", ward: "1", precinct: "1", candidate: "Zed", votes: 20 },
      { election_id: 1, city_town: "Lynn", ward: "01", precinct: "9", candidate: "Ann Able", votes: 5 },
      { election_id: 2, city_town: "Saugus", ward: "", precinct: "1", candidate: "Bo Baker", votes: 99 },
    ],
  });
  const d = openAll(dir, ["ma_districts", "ma_politics", "ma_elections"]);
  return { d, run: makeRunner(d, [tab]), done: () => { d.db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("district map matches members by seat, reads margins, money and population", (t) => {
  const f = fixture(); t.after(f.done);
  const m = f.run("districts.map", { chamber: "house" });
  const by = Object.fromEntries(m.districts.map((r) => [r.key, r]));
  assert.equal(by["house:1st essex"].member, "aaa1", "trailing space and case");
  assert.equal(by["house:2nd essex"].member, "BBB2", "stale code, matched by Second = 2nd");
  assert.equal(by["house:2nd essex"].party, "R");
  assert.equal(by["house:3rd essex"].leadership, "Speaker");
  assert.equal(by["house:4th essex"].vacant, true, "Open Open is a vacant seat");
  assert.equal(by["house:1st essex"].margin, 10, "All Others never counts as runner-up");
  assert.equal(by["house:2nd essex"].unopposed, true);
  // Raised is the receipts on the committee's own reports (bank reports for a
  // depository committee), the same figure as the member page
  assert.equal(by["house:1st essex"].raised, 1200);
  assert.equal(by["house:2nd essex"].raised, null, "no linked committee");
  // One of two precincts matched the census (3000), so the other is assumed the same size
  assert.equal(by["house:1st essex"].pop, 6000);
  assert.equal(by["house:1st essex"].popEstimated, true);
  assert.equal(by["house:2nd essex"].pop, 4000, "blank ward matches a town without wards");
  assert.equal(by["house:1st essex"].filed, 2);
  assert.equal(m.features.length, 4);
});

test("explore counts term bills per member and clusters them", (t) => {
  const f = fixture(); t.after(f.done);
  const terms = [{ label: "Animals", terms: ["animal welfare"] }, { label: "Housing", terms: ["affordable housing", "zoning"] }];
  const ex = f.run("districts.explore", { chamber: "house", terms, k: 2 });
  assert.deepEqual(ex.terms.map((x) => [x.label, x.bills, x.chamberBills]), [["Animals", 2, 2], ["Housing", 2, 2]]);
  const by = Object.fromEntries(ex.members.map((x) => [x.member, x]));
  // raw: bills in any role; counts: weighted by role (filed 1, joint 0.75, cosponsored 0.2)
  assert.deepEqual(by.aaa1.raw, [2, 0]);
  assert.deepEqual(by.BBB2.raw, [1, 2]);
  assert.deepEqual(by.BBB2.counts, [0.2, 1.2]);
  assert.deepEqual(by.BBB2.filed, [0, 1]);
  assert.ok(by.aaa1.focus[0] > 1 && by.BBB2.focus[0] < by.aaa1.focus[0], "the member who filed the Animals bills leads on Focus");
  assert.equal(by.CCC1.cluster, -1, "no matched bills, no cluster");
  assert.equal(ex.clusters.length, 2);
  assert.notEqual(by.aaa1.cluster, by.BBB2.cluster);
  assert.ok(ex.clusters.every((c) => c.lift.length === 2 && c.size === 1));
  assert.equal(f.run("districts.explore", { chamber: "congress" }).members.length, 0);
});

test("one district has towns, committees, donors, history and term ranks", (t) => {
  const f = fixture(); t.after(f.done);
  const r = f.run("districts.district", { chamber: "house", key: "house:1st essex", terms: [{ label: "Animals", terms: ["animal welfare"] }] });
  assert.deepEqual(r.townList.map((x) => [x.name, x.precincts, x.whole]), [["Lynn", 2, true]]);
  assert.deepEqual(r.committees.map((c) => [c.name, c.chair]), [["Agriculture", 1]]);
  // Same rules as the money total: the amended original ("Old") is left out
  assert.deepEqual(r.donors.map((x) => [x.donor, x.amount, x.gifts]), [["Jo Doe", 150, 2], ["New", 25, 1]]);
  assert.equal(r.history[0].margin, 10);
  const { focus, ...rest } = r.terms[0];
  assert.deepEqual(rest, { label: "Animals", count: 2, filed: 2, weighted: 2, rank: 1, of: 3 });
  assert.ok(focus > 1, "above the House average");
  assert.equal(r.cluster.id, 0);
  assert.equal(f.run("districts.termBills", { terms: ["animal welfare"], member: "BBB2" }).length, 1);
});

test("term text becomes a safe FTS query and term lists are cleaned", () => {
  assert.equal(tab.ftsQuery(["animal welfare", 'pet "shops"']), '"animal welfare" OR "pet shops"');
  assert.equal(tab.ftsQuery(["  ", "!!"]), null);
  const c = tab.cleanTerms([{ label: "A", terms: ["x"] }, { label: "a", terms: ["y"] }, { label: "", terms: ["z"] }, { label: "B", terms: [] }]);
  assert.deepEqual(c, [{ label: "A", terms: ["x"] }]);
  assert.equal(tab.cleanTerms(null).length, tab.DEFAULT_TERMS.length);
});
