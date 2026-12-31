// My Rep in Beacon Hill Data: finding your districts from a point (geo.js and
// districts.locate), your members' districts and towns, the address lookup,
// office staff matching, the one "Raised" figure, the hearings filter for your
// reps' bills and local aid for a district's towns.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { DatabaseSync } = require("node:sqlite");
const geo = require("../apps/beacon/public/geo");
const { openAll, makeRunner } = require("../apps/beacon/public/db");
const { townKey } = require("../apps/beacon/public/lib");
const districtsTab = require("../apps/beacon/public/tabs/districts.queries");
const budgetTab = require("../apps/beacon/public/tabs/budget.queries");
const { geocode, parseCoords, parseCensus } = require("../apps/beacon/geocode");
const { officeStaff, nameScore } = require("../apps/beacon/staff");
const { reportTotals } = require("../apps/beacon/raised");
const { create } = require("../apps/beacon/queries");

function fill(db, rows) {
  for (const [table, list] of Object.entries(rows)) for (const r of list) {
    const keys = Object.keys(r);
    db.prepare(`insert into ${table} (${keys.join(",")}) values (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => r[k]));
  }
}
function makeDb(dir, name, sql, rows = {}) {
  const db = new DatabaseSync(path.join(dir, `${name}.db`));
  db.exec(sql);
  fill(db, rows);
  db.close();
}

// A unit square from (x, y), as a GeoJSON string
const box = (x, y, w = 1, h = 1) => ({ type: "Polygon", coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] });

test("point in polygon handles holes, multipolygons and strings", () => {
  const donut = { type: "Polygon", coordinates: [box(0, 0, 4, 4).coordinates[0], box(1, 1, 2, 2).coordinates[0]] };
  assert.equal(geo.contains(donut, [0.5, 0.5]), true);
  assert.equal(geo.contains(donut, [2, 2]), false, "inside the hole");
  assert.equal(geo.contains(donut, [5, 5]), false);
  const multi = JSON.stringify({ type: "MultiPolygon", coordinates: [box(0, 0).coordinates, box(10, 10).coordinates] });
  assert.equal(geo.contains(multi, [10.5, 10.5]), true, "second part of a multipolygon");
  assert.equal(geo.contains("not json", [0, 0]), false);
  assert.equal(geo.contains(null, [0, 0]), false);
});

test("a point just outside every simplified shape takes the nearest one within reach", () => {
  const rows = [{ name: "a", geometry: JSON.stringify(box(-71, 42, 0.1, 0.1)) }, { name: "b", geometry: JSON.stringify(box(-70.8, 42, 0.1, 0.1)) }];
  assert.equal(geo.locate(rows, [-70.95, 42.05]).row.name, "a");
  // About 400 m east of a's edge
  const near = geo.locate(rows, [-70.895, 42.05]);
  assert.equal(near.row.name, "a");
  assert.ok(near.km > 0.3 && near.km < 0.5, `km ${near.km}`);
  assert.equal(geo.locate(rows, [-70.5, 42.05]), null, "too far from anything");
  assert.equal(geo.kmTo(rows[0].geometry, [-70.95, 42.05]), 0);
});

function districtFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beacon-myrep-"));
  makeDb(dir, "ma_districts", `
    create table house_districts (district_key text, name text, dist_code text, number int, member_code text, rep_name text, rep_party text, url text, sq_miles real, geometry text);
    create table senate_districts (district_key text, name text, number int, member_code text, senator_name text, senator_party text, url text, sq_miles real, geometry text);
    create table congressional_districts (district_key text, name text, number int, rep_name text, rep_party text, url text, map_congress int, sq_miles real, geometry text);
    create table wards_precincts (id text, town_id int, town text, ward text, precinct text, name text, pop_2020 int, sq_miles real, geometry text);`, {
    house_districts: [
      { district_key: "house:1st essex", name: "1st Essex", member_code: "AAA1", rep_name: "Ann Able", rep_party: "D", geometry: JSON.stringify(box(-71, 42, 0.1, 0.1)) },
      { district_key: "house:2nd essex", name: "2nd Essex", member_code: "BBB1", rep_name: "Bo Baker", rep_party: "R", geometry: JSON.stringify(box(-70.9, 42, 0.1, 0.1)) },
    ],
    senate_districts: [
      { district_key: "senate:1st essex", name: "First Essex", member_code: "SSS1", senator_name: "Sal Senator", senator_party: "D", geometry: JSON.stringify(box(-71, 42, 0.2, 0.1)) },
    ],
    congressional_districts: [{ district_key: "congress:6", name: "6th Congressional District", rep_name: "Seth Moulton", rep_party: "D", geometry: JSON.stringify(box(-72, 41, 3, 3)) }],
    wards_precincts: [
      { town: "Lynn", ward: "1", precinct: "1", pop_2020: 3000 }, { town: "Lynn", ward: "1", precinct: "2", pop_2020: 3000 },
      { town: "Saugus", ward: null, precinct: "1", pop_2020: 4000 }, { town: "N. Andover", ward: null, precinct: "1", pop_2020: 4000 },
    ],
  });
  makeDb(dir, "ma_politics", `
    create table legislators (member_code text primary key, name text, branch text, district text, party text, leadership_position text);
    create table bill_sponsors (bill_id text, sponsor_id text, role text);`, {
    legislators: [
      { member_code: "AAA1", name: "Ann Able", branch: "House", district: "1st Essex", party: "Democrat" },
      { member_code: "BBB1", name: "Bo Baker", branch: "House", district: "2nd Essex", party: "Republican" },
      { member_code: "SSS1", name: "Sal Senator", branch: "Senate", district: "First Essex", party: "Democrat" },
    ],
  });
  makeDb(dir, "ma_elections", `
    create table elections (id integer primary key, year int, office text, district text, stage text, special int, chamber text, district_key text, total_votes int);
    create table candidates (election_id int, name text, party text, votes int, pct real, is_winner int);
    create table precinct_results (election_id int, city_town text, ward text, precinct text, candidate text, votes int);`, {
    elections: [
      { id: 1, year: 2024, stage: "General", special: 0, district_key: "house:1st essex" },
      { id: 2, year: 2024, stage: "General", special: 0, district_key: "house:2nd essex" },
      { id: 3, year: 2024, stage: "General", special: 0, district_key: "senate:1st essex" },
    ],
    candidates: [{ election_id: 1, name: "Ann Able", votes: 1, pct: 100 }],
    precinct_results: [
      { election_id: 1, city_town: "Lynn", ward: "1", precinct: "1", candidate: "Ann Able", votes: 1 },
      { election_id: 1, city_town: "Lynn", ward: "1", precinct: "2", candidate: "Ann Able", votes: 1 },
      { election_id: 1, city_town: "Saugus", ward: "", precinct: "1", candidate: "Ann Able", votes: 1 },
      { election_id: 2, city_town: "N. Andover", ward: "", precinct: "1", candidate: "Bo Baker", votes: 1 },
      { election_id: 3, city_town: "Lynn", ward: "1", precinct: "1", candidate: "Sal", votes: 1 },
      { election_id: 3, city_town: "N. Andover", ward: "", precinct: "1", candidate: "Sal", votes: 1 },
    ],
  });
  const d = openAll(dir, ["ma_districts", "ma_politics", "ma_elections"]);
  return { run: makeRunner(d, [districtsTab]), done: () => { d.db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("districts.locate finds the House, Senate and Congress seats for a point", (t) => {
  const f = districtFixture(); t.after(f.done);
  const r = f.run("districts.locate", { lon: -70.85, lat: 42.05 });
  assert.equal(r.house.key, "house:2nd essex");
  assert.equal(r.house.member, "BBB1");
  assert.equal(r.senate.member, "SSS1");
  assert.equal(r.senate.near, false);
  assert.equal(r.congress.rep, "Seth Moulton");
  const out = f.run("districts.locate", { lon: -71.5, lat: 42.05 });
  assert.equal(out.house, null, "outside every House district");
  assert.throws(() => f.run("districts.locate", {}), /No location/);
});

test("districts.mine gives each member's seat and towns, biggest share first", (t) => {
  const f = districtFixture(); t.after(f.done);
  const m = f.run("districts.mine", { rep: "AAA1", senator: "SSS1" });
  assert.equal(m.house.key, "house:1st essex");
  assert.deepEqual(m.house.towns.map((x) => [x.name, x.key, x.whole]), [["Lynn", "lynn", true], ["Saugus", "saugus", true]]);
  assert.deepEqual(m.senate.towns.map((x) => [x.key, x.whole]), [["lynn", false], ["north andover", true]]);
  // A member page asks with the same code in both slots
  const one = f.run("districts.mine", { rep: "SSS1", senator: "SSS1" });
  assert.equal(one.house, null);
  assert.equal(one.senate.member, "SSS1");
  assert.deepEqual(f.run("districts.mine", {}), { house: null, senate: null });
});

test("typed coordinates skip the lookup, and addresses get MA added", async () => {
  assert.deepEqual(parseCoords("42.3588, -71.0638"), { lat: 42.3588, lon: -71.0638 });
  assert.deepEqual(parseCoords("-71.0638 42.3588"), { lat: 42.3588, lon: -71.0638 }, "longitude first is swapped");
  assert.equal(parseCoords("24 Beacon St"), null);
  let asked = null;
  const fake = async (url) => { asked = url; return { ok: true, json: async () => ({ result: { addressMatches: [
    { matchedAddress: "24 BEACON ST, BOSTON, MA, 02133", coordinates: { x: -71.0637, y: 42.3587 } },
    { matchedAddress: "24 BEACON ST, SOMEWHERE, NH", coordinates: { x: -71.5, y: 43.5 } },
  ] } }) }; };
  const r = await geocode("24 Beacon St, Boston", { fetch: fake });
  assert.match(asked, /onelineaddress\?address=24\+Beacon\+St%2C\+Boston%2C\+MA&benchmark=Public_AR_Current&format=json/);
  assert.deepEqual(r.matches, [{ address: "24 BEACON ST, BOSTON, MA, 02133", lon: -71.0637, lat: 42.3587 }], "out-of-state matches dropped");
  const c = await geocode("42.36, -71.06", { fetch: () => { throw new Error("no lookup for coordinates"); } });
  assert.equal(c.matches[0].lat, 42.36);
  await assert.rejects(geocode("40.7, -74.0", { fetch: fake }), /aren't in Massachusetts/);
  await assert.rejects(geocode("", { fetch: fake }), /Type an address/);
  await assert.rejects(geocode("x", { fetch: async () => ({ ok: false, status: 503 }) }), /answered 503/);
  await assert.rejects(geocode("x", { fetch: async () => { throw new Error("offline"); } }), /Couldn't reach.*offline/);
  assert.throws(() => parseCensus({}), /unexpected/);
});

test("office staff match by chamber, last name, then first name or nickname", () => {
  assert.equal(nameScore("Antonio F. D. Cabral", "Tony Cabral"), 3, "nickname");
  assert.equal(nameScore("James J. O'Day", "Jim O'Day"), 3);
  assert.equal(nameScore("William J. Driscoll, Jr.", "William Driscoll"), 4, "suffix dropped");
  assert.equal(nameScore("Ann Able", "Bo Baker"), 0);
  const rows = [
    { name: "Doe, Jo", first_name: "Jo", last_name: "Doe", title: "Legislative Aide", office: "Rep. Tony Cabral", office_kind: "member office", chamber: "House", legislator: "Tony Cabral" },
    { name: "Roe, Al", first_name: "Al", last_name: "Roe", title: "Chief of Staff", office: "Rep. Tony Cabral", office_kind: "member office", chamber: "House", legislator: "Tony Cabral", start_year: 2021 },
    { name: "Poe, Ed", first_name: "Ed", last_name: "Poe", title: "Aide", office: "Sen. Mark Cabral", office_kind: "member office", chamber: "Senate", legislator: "Mark Cabral" },
    { name: "Ray, Di", first_name: "Di", last_name: "Ray", title: "Aide", office: "Rep. Paul Garcia", office_kind: "member office", chamber: "House", legislator: "Paul Garcia" },
    { name: "Fay, Mo", first_name: "Mo", last_name: "Fay", title: "Counsel", office: "Joint Committee on Health", office_kind: "committee", chamber: "Joint", legislator: null },
  ];
  const members = [
    { member_code: "AFC", name: "Antonio F. D. Cabral", branch: "House" },
    { member_code: "JG1", name: "Judith A. Garcia", branch: "House" },
    { member_code: "PG1", name: "Paul J. Garcia", branch: "House" },
  ];
  const r = officeStaff(members[0], rows, members);
  assert.equal(r.office, "Rep. Tony Cabral", "the Senate office with the same last name doesn't count");
  assert.deepEqual(r.staff.map((s) => [s.name, s.title, s.since]), [["Al Roe", "Chief of Staff", 2021], ["Jo Doe", "Legislative Aide", null]]);
  assert.equal(officeStaff(members[1], rows, members), null, "Paul Garcia's office fits Paul better than Judith");
  assert.equal(officeStaff(members[2], rows, members).office, "Rep. Paul Garcia");
  assert.equal(officeStaff({ member_code: "X", name: "Nobody Here", branch: "House" }, rows), null);
});

test("Raised is the receipts on a committee's own reports", () => {
  const t = reportTotals([
    { cpf_id: 1, t: "Deposit Report", receipts_total: 500 },
    { cpf_id: 1, t: "Bank Report", receipts_total: 1000, expenditures_total: 200, end_balance: "50", end_date: "2025-01-31" },
    { cpf_id: 1, t: "Bank Report", receipts_total: 300, expenditures_total: 100, end_balance: "250", end_date: "2025-02-28" },
    { cpf_id: 2, t: "Year-End Report", receipts_total: 70 },
    { cpf_id: 2, t: "Pre-election Report", receipts_total: 40, end_balance: "9", end_date: "2025-10-01" },
  ]);
  assert.deepEqual(t.get(1), { raised: 1300, spent: 300, balance: 250 }, "bank reports only, deposits repeat them");
  assert.deepEqual(t.get(2), { raised: 40, spent: 0, balance: 9 }, "no bank reports: periodic reports, year-end left out");
});

// A tiny ma_politics.db for the hearing queries
function politicsDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table legislators (member_code text primary key, name text, branch text, district text, party text);
    create table bills (id text primary key, bill_number text, docket_number text, title text, primary_sponsor_id text, primary_sponsor_name text,
      legislation_type text, last_action_date text, last_action text);
    create table bill_actions (bill_id text, seq int, date text, branch text, action text);
    create table bill_committees (bill_id text, committee_code text, status text);
    create table bill_sponsors (bill_id text, sponsor_id text, sponsor_name text, role text);
    create table hearings (event_id integer primary key, name text, status text, committee_code text, event_date text, start_time text, location text,
      address text, rescheduled_to text, description text, url text);
    create table hearing_bills (event_id int, bill_id text, topic text);
    create table committees (code text, full_name text);`);
  fill(db, {
    legislators: [
      { member_code: "ME1", name: "Mia Mine", branch: "House", party: "Democrat" },
      { member_code: "OT1", name: "Otto Other", branch: "House", party: "Republican" },
      { member_code: "SN1", name: "Sue Senator", branch: "Senate", party: "Democrat" },
    ],
    bills: [
      { id: "H1", bill_number: "H1", title: "Filed by mine", primary_sponsor_id: "ME1", primary_sponsor_name: "Mia Mine", legislation_type: "Bill" },
      { id: "H2", bill_number: "H2", title: "Cosponsored by the senator", primary_sponsor_id: "OT1", primary_sponsor_name: "Otto Other", legislation_type: "Bill" },
      { id: "H3", bill_number: "H3", title: "Nobody of yours", primary_sponsor_id: "OT1", primary_sponsor_name: "Otto Other", legislation_type: "Bill" },
    ],
    bill_sponsors: [
      { bill_id: "H1", sponsor_id: "ME1", sponsor_name: "Mia Mine", role: "primary" },
      { bill_id: "H1", sponsor_id: "OT1", sponsor_name: "Otto Other", role: "cosponsor" },
      { bill_id: "H2", sponsor_id: "OT1", sponsor_name: "Otto Other", role: "primary" },
      { bill_id: "H2", sponsor_id: "SN1", sponsor_name: "Sue Senator", role: "cosponsor" },
      { bill_id: "H3", sponsor_id: "OT1", sponsor_name: "Otto Other", role: "primary" },
    ],
    hearings: [
      { event_id: 1, name: "Hearing one", event_date: "2099-01-10" },
      { event_id: 2, name: "Hearing two", event_date: "2099-01-11" },
      { event_id: 3, name: "Hearing three", event_date: "2000-01-01" },
    ],
    hearing_bills: [
      { event_id: 1, bill_id: "H1", topic: "A" }, { event_id: 1, bill_id: "H2", topic: "A" },
      { event_id: 2, bill_id: "H3", topic: "B" },
      { event_id: 3, bill_id: "H1", topic: "C" },
    ],
  });
  return create(db, {});
}

test("hearings narrow to your reps' bills, and agendas carry every sponsor", () => {
  const q = politicsDb();
  assert.equal(q.hearings({}).length, 2, "no filter: every upcoming hearing");
  const mine = q.hearings({ sponsors: ["ME1", "SN1"] });
  assert.deepEqual(mine.map((h) => h.event_id), [1]);
  assert.deepEqual(mine[0].mineBills, [{ id: "H1", number: "H1", who: ["ME1"] }, { id: "H2", number: "H2", who: ["SN1"] }]);
  assert.deepEqual(q.hearings({ when: "past", sponsors: ["ME1"] }).map((h) => h.event_id), [3]);
  assert.deepEqual(q.hearings({ sponsors: [] }), [], "an empty list of reps matches nothing");
  const h = q.hearing({ id: 1 });
  const h1 = h.bills.find((b) => b.id === "H1"), h2 = h.bills.find((b) => b.id === "H2");
  assert.deepEqual(h1.lead, [{ id: "ME1", name: "Mia Mine", party: "Democrat" }]);
  assert.deepEqual(h1.cosponsors, ["OT1"]);
  assert.deepEqual(h2.cosponsors, ["SN1"]);
  assert.equal(h2.sponsor, "Otto Other");
});

test("local aid keeps only a district's towns when asked", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beacon-aid-"));
  makeDb(dir, "ma_budget", `create table local_aid (fiscal_year int, municipality text, program text, amount real);`, {
    local_aid: [
      { fiscal_year: 2026, municipality: "Lynn", program: "Chapter 70", amount: 100 },
      { fiscal_year: 2026, municipality: "Manchester", program: "Chapter 70", amount: 10 },
      { fiscal_year: 2026, municipality: "Boston", program: "Chapter 70", amount: 900 },
      { fiscal_year: 2025, municipality: "Lynn", program: "Chapter 70", amount: 80 },
      { fiscal_year: 2026, municipality: "Total Chapter 70", program: "Chapter 70", amount: 1010 },
    ],
  });
  const d = openAll(dir, ["ma_budget"]);
  t.after(() => { d.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const run = makeRunner(d, [budgetTab]);
  const all = run("budget.localAid", {});
  assert.equal(all.towns.length, 3);
  // DLS and MassGIS write "Manchester-by-the-Sea"; the budget writes "Manchester"
  const some = run("budget.localAid", { towns: [townKey("Lynn"), townKey("Manchester-by-the-Sea")] });
  assert.deepEqual(some.towns.map((x) => [x.town, x.key, x.amount, x.prev]), [["Lynn", "lynn", 100, 80], ["Manchester", "manchester", 10, 0]]);
  assert.equal(some.years.find((y) => y.fy === 2026).total, 110, "yearly totals cover only those towns");
});
