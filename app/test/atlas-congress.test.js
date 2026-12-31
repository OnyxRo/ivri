// Public data tabs in Beacon Hill Data (apps/beacon/public): the Congress and Federal spending tabs, over a
// tiny congress.db and ma_districts.db.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { openAll, loadTabs, makeRunner } = require("../apps/beacon/public/db");
const { tidy } = require("../apps/beacon/public/tabs/fedspend.queries");

const ATLAS = path.join(__dirname, "..", "apps", "beacon", "public");
const ATLAS_WINDOW = path.join(__dirname, "..", "apps", "beacon", "window", "public");

function makeDb(dir, name, sql, rows = {}) {
  const db = new DatabaseSync(path.join(dir, `${name}.db`));
  db.exec(sql);
  db.exec("begin");
  for (const [table, list] of Object.entries(rows)) {
    for (const r of list) {
      const keys = Object.keys(r);
      db.prepare(`insert into ${table} (${keys.map((k) => `"${k}"`).join(",")}) values (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => r[k]));
    }
  }
  db.exec("commit");
  db.close();
}

// Four House members (two from Massachusetts), two senators, five House votes:
// three party-line (D yes, R no), one bipartisan, one where MA split.
function congressFixture(dir) {
  const MA = "Massachusetts";
  const members = [
    { bioguide: "MA1", name: "Ann Mass", last_name: "Mass", party: "Democratic", state: MA, chamber: "House of Representatives", current: 1 },
    { bioguide: "MA2", name: "Bob Bay", last_name: "Bay", party: "Democratic", state: MA, chamber: "House of Representatives", current: 1 },
    { bioguide: "TX1", name: "Cal Tex", last_name: "Tex", party: "Republican", state: "Texas", chamber: "House of Representatives", current: 1 },
    { bioguide: "TX2", name: "Dee Lone", last_name: "Lone", party: "Republican", state: "Texas", chamber: "House of Representatives", current: 1 },
    { bioguide: "SEN1", name: "Eve Sen", last_name: "Sen", party: "Democratic", state: MA, chamber: "Senate", current: 1 },
    { bioguide: "SEN2", name: "Fay Ind", last_name: "Ind", party: "Independent", state: "Vermont", chamber: "Senate", current: 1 },
  ];
  const terms = [
    { bioguide: "MA1", congress: 119, chamber: "House of Representatives", state: MA, district: 1 },
    { bioguide: "MA2", congress: 119, chamber: "House of Representatives", state: MA, district: 2 },
    { bioguide: "TX1", congress: 119, chamber: "House of Representatives", state: "Texas", district: 1 },
    { bioguide: "TX2", congress: 119, chamber: "House of Representatives", state: "Texas", district: 2 },
    { bioguide: "SEN1", congress: 119, chamber: "Senate", state: MA, district: null },
    { bioguide: "SEN2", congress: 119, chamber: "Senate", state: "Vermont", district: null },
  ];
  const votes = [], pos = [];
  const vote = (roll, yea, nay, by, extra = {}) => {
    const id = `119-1-${roll}`;
    votes.push({ id, congress: 119, session: 1, roll, date: `2025-0${Math.min(9, roll)}-01`, question: "On Passage", result: yea > nay ? "Passed" : "Failed", yea, nay, ...extra });
    for (const [b, v, party] of by) pos.push({ vote_id: id, bioguide: b, vote: v, vote_simple: v, party });
  };
  // Party-line: Dems Yea, Reps Nay. Clerk rows carry party, Voteview rows don't (null).
  for (const r of [1, 2, 3]) vote(r, 2, 2, [["MA1", "Yea", "D"], ["MA2", "Yea", null], ["TX1", "Nay", "R"], ["TX2", "Nay", null]]);
  // Bipartisan
  vote(4, 4, 0, [["MA1", "Yea", "D"], ["MA2", "Yea", "D"], ["TX1", "Yea", "R"], ["TX2", "Yea", "R"]], { bill_id: "119-hr-1" });
  // MA splits: MA2 crosses over on a party-line vote (a D tie counts as Yea)
  vote(5, 1, 3, [["MA1", "Yea", "D"], ["MA2", "Nay", "D"], ["TX1", "Nay", "R"], ["TX2", "Nay", "R"]]);
  // MA2 misses one
  vote(6, 2, 1, [["MA1", "Yea", "D"], ["MA2", "Not Voting", "D"], ["TX1", "Nay", "R"], ["TX2", "Yea", "R"]]);
  const bills = [
    { id: "119-hr-1", congress: 119, type: "HR", number: 1, title: "One Big Bill", latest_action: "Became Public Law No: 119-21.", latest_action_date: "2025-07-04", sponsor_bioguide: "MA1", details_fetched_at: "x", policy_area: "Taxation", introduced_date: "2025-01-03", url: "https://example.test/hr1" },
    { id: "119-hr-2", congress: 119, type: "HR", number: 2, title: "Fishing Rules Act", latest_action: "Referred to the House Committee on Natural Resources.", latest_action_date: "2025-02-01", sponsor_bioguide: "MA2", details_fetched_at: "x", policy_area: "Environmental Protection", introduced_date: "2025-02-01" },
    { id: "119-hr-3", congress: 119, type: "HR", number: 3, title: "Roads Act", latest_action: "Received in the Senate.", latest_action_date: "2025-03-01" },
    { id: "119-s-4", congress: 119, type: "S", number: 4, title: "Senate Roads Act", latest_action: "Placed on Senate Legislative Calendar under General Orders.", latest_action_date: "2025-03-02" },
    { id: "119-hres-5", congress: 119, type: "HRES", number: 5, title: "Honoring fish", latest_action: "Submitted in the House", latest_action_date: "2025-03-03" },
  ];
  makeDb(dir, "congress", `
    create table members (bioguide text primary key, name text, sort_name text, first_name text, last_name text, party text, state text, district int, chamber text,
      last_congress int, current int, birth_year int, website text, office_address text, phone text, image_url text, sponsored_count int, cosponsored_count int, updated text);
    create table member_terms (bioguide text, congress int, chamber text, state text, district int, party text, start_year int, end_year int, primary key (bioguide, congress, chamber));
    create table house_votes (id text primary key, congress int, session int, roll int, date text, started text, vote_type text, result text, legislation text, bill_id text,
      source text, positions_loaded int, question text, description text, yea int, nay int, present int, not_voting int);
    create table house_vote_positions (vote_id text, bioguide text, vote text, party text, state text, vote_simple text, primary key (vote_id, bioguide));
    create table senate_votes (id text primary key, congress int, session int, roll int, clerk_roll text, date text, question text, result text, description text,
      bill_number text, bill_id text, majority_required text, yea int, nay int);
    create table senate_vote_positions (vote_id text, bioguide text, vote text, vote_simple text, primary key (vote_id, bioguide));
    create table bills (id text primary key, congress int, type text, number int, title text, origin_chamber text, latest_action_date text, latest_action text, updated text,
      url text, details_fetched_at text, sponsor_bioguide text, policy_area text, introduced_date text, cosponsor_count int, law_number text, latest_summary text);
    create table bill_cosponsors (bill_id text, bioguide text, date text, original int, withdrawn int);
    create table bill_actions (bill_id text, seq int, date text, text text, type text, action_code text, source text);
    create table bill_subjects (bill_id text, subject text);
    create table bill_summaries (bill_id text, version_code text, action_date text, action_desc text, text text, updated text);
    create table committees_current (thomas_id text, name text, type text, parent text, url text);
    create table committee_members (thomas_id text, bioguide text, party text, rank int, title text);
    create table spending_by_geography (fiscal_year int, layer text, code text, name text, amount real, population int, per_capita real, primary key (fiscal_year, layer, code));
    create table spending_by_category (fiscal_year int, category text, rank int, name text, code text, recipient_id text, uei text, amount real, outlays text, primary key (fiscal_year, category, rank));
    create table spending_by_district_agency (fiscal_year int, district text, agency text, agency_code text, amount real);
    create table awards (id text primary key, award_id text, "group" text, type text, recipient text, recipient_id text, amount real, outlays real, agency text, sub_agency text,
      description text, start_date text, end_date text, zip5 text, url text);
    create table award_years (fiscal_year int, award text, "group" text, rank int);`,
  {
    members, member_terms: terms, house_votes: votes, house_vote_positions: pos, bills,
    senate_votes: [{ id: "119-1", congress: 119, session: 1, roll: 1, date: "2025-01-10", question: "On the Nomination", result: "Confirmed", yea: 2, nay: 0 }],
    senate_vote_positions: [{ vote_id: "119-1", bioguide: "SEN1", vote: "Yea", vote_simple: "Yea" }, { vote_id: "119-1", bioguide: "SEN2", vote: "Yea", vote_simple: "Yea" }],
    bill_cosponsors: [{ bill_id: "119-hr-1", bioguide: "TX1", date: "2025-01-04", original: 1, withdrawn: 0 }, { bill_id: "119-hr-1", bioguide: "MA2", date: "2025-01-05", original: 0, withdrawn: 0 }],
    bill_actions: [{ bill_id: "119-hr-1", seq: 1, date: "2025-01-03", text: "Introduced in House" }, { bill_id: "119-hr-1", seq: 2, date: "2025-07-04", text: "Became Public Law No: 119-21." }],
    bill_subjects: [{ bill_id: "119-hr-1", subject: "Income tax" }],
    bill_summaries: [{ bill_id: "119-hr-1", action_date: "2025-01-03", action_desc: "Introduced in House", text: "<p>Cuts&nbsp;taxes.</p>", updated: "2025-01-05" }],
    committees_current: [{ thomas_id: "HSWM", name: "House Committee on Ways and Means", parent: null }, { thomas_id: "HSWM01", name: "Subcommittee on Health", parent: "HSWM" }],
    committee_members: [{ thomas_id: "HSWM", bioguide: "MA1", party: "minority", rank: 1, title: "Ranking Member" }, { thomas_id: "HSWM01", bioguide: "MA1", party: "minority", rank: 2 }],
    spending_by_geography: [
      { fiscal_year: 2025, layer: "district", code: "2501", name: "MA-01", amount: 300, population: 3, per_capita: 100 },
      { fiscal_year: 2025, layer: "district", code: "2502", name: "MA-02", amount: 100, population: 2, per_capita: 50 },
      { fiscal_year: 2025, layer: "county", code: "25017", name: "Middlesex County", amount: 900, population: 5, per_capita: 180 },
      { fiscal_year: 2026, layer: "county", code: "25017", name: "Middlesex County", amount: 1000, population: 5, per_capita: 200 },
      { fiscal_year: 2026, layer: "district", code: "2501", name: "MA-01", amount: 500, population: 3, per_capita: 166.7 },
    ],
    spending_by_category: [
      { fiscal_year: 2025, category: "awarding_agency", rank: 1, name: "Department of Defense", code: "DOD", amount: 600 },
      { fiscal_year: 2025, category: "cfda", rank: 1, name: "Medicaid", code: "93.778", amount: 200 },
      { fiscal_year: 2025, category: "recipient", rank: 1, name: "MULTIPLE RECIPIENTS", amount: 500 },
      { fiscal_year: 2025, category: "recipient", rank: 2, name: "RAYTHEON COMPANY", amount: 100 },
    ],
    spending_by_district_agency: [
      { fiscal_year: 2025, district: "MA-01", agency: "Department of Defense", agency_code: "DOD", amount: 250 },
      { fiscal_year: 2025, district: "MA-01", agency: "Department of Education", agency_code: "ED", amount: 50 },
    ],
    awards: [
      { id: "A1", award_id: "C1", group: "contracts", recipient: "RAYTHEON COMPANY", amount: 1000, agency: "Department of Defense", description: "MISSILES", start_date: "2024-01-01", end_date: "2026-01-01" },
      { id: "A2", award_id: "G1", group: "grants", type: "FORMULA GRANT (A)", recipient: "THE COMMONWEALTH OF MASSACHUSETTS", amount: 500, agency: "HHS", description: "MEDICAID" },
      { id: "A3", award_id: "C2", group: "contracts", recipient: "MIT", amount: 50, agency: "Department of the Air Force",
        description: "200507!000127!5700!FA8721!ESC/XPK !FA872105C0002 !A!N! !Y! ! !20050401!20100331!RDTE/ELECTRONICS AND COMMUNICATION BASIC RESEARCH!S1 !SERVICES" },
    ],
    award_years: [
      { fiscal_year: 2025, award: "A1", group: "contracts", rank: 1 }, { fiscal_year: 2025, award: "A2", group: "grants", rank: 1 },
      { fiscal_year: 2025, award: "A3", group: "contracts", rank: 2 }, { fiscal_year: 2026, award: "A1", group: "contracts", rank: 1 },
    ],
  });
  makeDb(dir, "ma_districts", `create table congressional_districts (district_key text, name text, number int, rep_name text, rep_party text, url text, map_congress int, sq_miles real, geometry text);`, {
    congressional_districts: [{ district_key: "congress:1", number: 1, rep_name: "Ann Mass", rep_party: "D", geometry: '{"type":"Polygon","coordinates":[[[-72,42],[-73,42],[-73,43],[-72,42]]]}' }],
  });
}

// The member endpoints' lists (load.py load_member_legislation): Ann sponsored
// three bills (one without details yet) and cosponsored two more without
// details; Bob's record listed only part of his cosponsorships.
function addMemberLists(dir) {
  const db = new DatabaseSync(path.join(dir, "congress.db"));
  db.exec(`create table member_legislation (bioguide text, bill_id text, role text, congress int, introduced_date text, fetched_at text, primary key (bioguide, bill_id, role));
    create table member_legislation_totals (bioguide text, role text, lifetime int, listed int, complete int, fetched_at text, primary key (bioguide, role));`);
  db.exec(`insert into bills (id, congress, type, number, title, latest_action, latest_action_date, sponsor_bioguide) values
    ('119-hr-6', 119, 'HR', 6, 'Lighthouse Act', 'Became Public Law No: 119-30.', '2025-08-01', 'MA1'),
    ('119-hr-7', 119, 'HR', 7, 'Harbor Act', 'Referred to committee.', '2025-08-02', null),
    ('118-hr-8', 118, 'HR', 8, 'Old Act', 'Referred to committee.', '2024-01-02', 'MA1')`);
  const ins = db.prepare("insert into member_legislation values (?, ?, ?, ?, null, '2026-11-09T00:00:00+00:00')");
  for (const [b, bill, role, c] of [["MA1", "119-hr-1", "sponsor", 119], ["MA1", "119-hr-6", "sponsor", 119], ["MA1", "118-hr-8", "sponsor", 118],
    ["MA1", "119-hr-3", "cosponsor", 119], ["MA1", "119-hr-7", "cosponsor", 119], ["MA2", "119-hr-2", "sponsor", 119], ["MA2", "119-hr-1", "cosponsor", 119]]) ins.run(b, bill, role, c);
  const tot = db.prepare("insert into member_legislation_totals values (?, ?, ?, ?, ?, '2026-11-09T00:00:00+00:00')");
  for (const [b, role, n, listed] of [["MA1", "sponsor", 3, 3], ["MA1", "cosponsor", 2, 2], ["MA2", "sponsor", 1, 1], ["MA2", "cosponsor", 5, 1]]) tot.run(b, role, n, listed, listed >= n ? 1 : 0);
  db.close();
}

function boot(t, { memberLists = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-atlas-congress-"));
  let d = null;
  t.after(() => { if (d) d.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  congressFixture(dir);
  if (memberLists) addMemberLists(dir);
  d = openAll(dir);
  return { d, run: makeRunner(d, loadTabs(path.join(ATLAS, "tabs"))) };
}

test("congress party unity counts only party-line votes and fills in missing parties", (t) => {
  const { run } = boot(t);
  const u = run("congress.unity", { congress: 119, chamber: "house" });
  assert.equal(u.total, 6);
  // Members with fewer than 20 party-line votes are left out of the distribution
  assert.deepEqual(u.members, []);
  const all = run("congress.unity", { congress: 119, chamber: "house", minVotes: 1 });
  const pct = Object.fromEntries(all.members.map((m) => [m.bioguide, m.pct]));
  // Party-line rolls are 1, 2, 3 and 5. Bay has no party on rolls 1-3 (Voteview) and crossed on 5.
  assert.equal(all.partyLine, 4);
  assert.equal(pct.MA1, 100);
  assert.equal(pct.MA2, 75, "party filled in from members for Voteview rows");
  assert.equal(pct.TX2, 100);
  assert.equal(all.members.find((m) => m.bioguide === "MA2").party, "D");
});

test("congress delegation lists Massachusetts members with votes, misses, bills and committees", (t) => {
  const { run } = boot(t);
  const del = run("congress.delegation", { congress: 119 });
  assert.deepEqual(del.map((m) => m.bioguide).sort(), ["MA1", "MA2", "SEN1"]);
  const ann = del.find((m) => m.bioguide === "MA1"), bob = del.find((m) => m.bioguide === "MA2");
  assert.equal(ann.party, "D");
  assert.equal(ann.chamber, "house");
  assert.equal(ann.votes, 6);
  assert.equal(bob.missed, 1);
  assert.equal(ann.sponsored, 1);
  assert.equal(ann.laws, 1);
  assert.equal(bob.cosponsored, 1);
  assert.equal(ann.countSource, "details", "without the member lists, counts come from bill details and say so");
  assert.equal(ann.countsComplete, false);
  assert.deepEqual(ann.committees, [{ name: "House Committee on Ways and Means", title: "Ranking Member" }]);
  assert.equal(ann.subcommittees, 1);
  assert.equal(del.find((m) => m.bioguide === "SEN1").chamber, "senate");
});

test("congress bill counts come from the members' own lists, complete before details load", (t) => {
  const { run } = boot(t, { memberLists: true });
  const del = run("congress.delegation", { congress: 119 });
  const ann = del.find((m) => m.bioguide === "MA1"), bob = del.find((m) => m.bioguide === "MA2");
  // Two 119th bills sponsored (one has no details yet), the 118th one isn't counted here
  assert.equal(ann.sponsored, 2);
  assert.equal(ann.laws, 2, "status comes from the latest action, which every bill has");
  assert.equal(ann.cosponsored, 2, "cosponsorships count without the bills' details");
  assert.equal(ann.countSource, "member");
  assert.equal(ann.countsComplete, true);
  assert.equal(ann.countsAsOf, "2026-11-09T00:00:00+00:00");
  assert.equal(bob.cosponsored, 1);
  assert.equal(bob.countsComplete, false, "a record that didn't list in full is flagged");
  // The senator has no lists yet, so their counts fall back and say so
  assert.equal(del.find((m) => m.bioguide === "SEN1").countSource, "details");
  assert.equal(run("congress.delegation", { congress: 118 }).length, 0);

  // Massachusetts sponsors finds a bill from the member list even without a sponsor set
  const ma = run("congress.bills", { congress: 119, ma: true }).rows.map((r) => r.id).sort();
  assert.deepEqual(ma, ["119-hr-1", "119-hr-2", "119-hr-6"]);

  // Coverage figures so the tab can say what the policy areas and months cover
  const st = run("congress.billStats", { congress: 119 });
  assert.equal(st.total, 7);
  assert.equal(st.withArea, 2);
  assert.equal(st.withIntroduced, 2);
  assert.equal(st.byActionMonth.reduce((a, m) => a + m.n, 0), 7, "every bill has a latest action month");
  assert.equal(st.byMonth.reduce((a, m) => a + m.n, 0), 2, "introduced months only where the date is known");
  assert.equal(run("congress.bill", { id: "119-hr-7" }).cosponsorsPartial, true);
  assert.equal(run("congress.bill", { id: "119-hr-1" }).cosponsorsPartial, false);
});

test("congress finds votes where Massachusetts split and who was alone", (t) => {
  const { run } = boot(t);
  const sp = run("congress.maSplits", { congress: 119, chamber: "house" });
  assert.deepEqual(sp.votes.map((v) => v.id), ["119-1-5"]);
  assert.equal(sp.votes[0].yeas, "Mass");
  assert.equal(sp.votes[0].nays, "Bay");
  assert.deepEqual(sp.breaks, [], "a one-to-one split has nobody alone");
  const v = run("congress.vote", { id: "119-1-5", chamber: "house" });
  assert.deepEqual(v.ma.map((m) => [m.name, m.vote]), [["Ann Mass", "Yea"], ["Bob Bay", "Nay"]]);
  assert.ok(v.parties.some((p) => p.party === "R" && p.vote === "Nay" && p.n === 2));
  const close = run("congress.closest", { congress: 119, chamber: "house", limit: 2 });
  assert.equal(Math.abs(close[0].yea - close[0].nay), 0);
});

test("congress bill status comes from the latest action, and search takes bill numbers", (t) => {
  const { run } = boot(t);
  const st = run("congress.billStats", { congress: 119 });
  const by = Object.fromEntries(st.byStatus.map((s) => [s.status, s.n]));
  assert.deepEqual(by, { law: 1, introduced: 2, passed: 1, reported: 1 });
  assert.equal(st.detailed, 2);
  assert.deepEqual(st.areas.map((a) => a.area).sort(), ["Environmental Protection", "Taxation"]);

  // Default list is bills and joint resolutions only
  assert.equal(run("congress.bills", { congress: 119 }).total, 4);
  assert.equal(run("congress.bills", { congress: 119, kinds: "all" }).total, 5);
  assert.deepEqual(run("congress.bills", { congress: 119, q: "H.R. 1" }).rows.map((r) => r.id), ["119-hr-1"]);
  assert.deepEqual(run("congress.bills", { congress: 119, q: "hres 5" }).rows.map((r) => r.id), ["119-hres-5"]);
  assert.deepEqual(run("congress.bills", { congress: 119, q: "roads" }).rows.map((r) => r.id).sort(), ["119-hr-3", "119-s-4"]);
  assert.deepEqual(run("congress.bills", { congress: 119, status: "passed" }).rows.map((r) => r.id), ["119-hr-3"]);
  assert.deepEqual(run("congress.bills", { congress: 119, ma: true }).rows.map((r) => r.id).sort(), ["119-hr-1", "119-hr-2"]);
  assert.equal(run("congress.bills", { congress: 119, q: "One" }).rows[0].sponsor_party, "D");

  const b = run("congress.bill", { id: "119-hr-1" });
  assert.equal(b.bill.status, "law");
  assert.equal(b.sponsor.name, "Ann Mass");
  assert.equal(b.cosponsors.length, 2);
  assert.deepEqual(b.subjects, ["Income tax"]);
  assert.equal(b.actions[0].text, "Became Public Law No: 119-21.", "newest action first");
  assert.equal(b.votes[0].id, "119-1-4");
  assert.throws(() => run("congress.bill", { id: "nope" }), /Bill not found/);
});

test("federal spending years, one year, a district and the largest awards", (t) => {
  const { run } = boot(t);
  const ys = run("fedspend.years");
  assert.deepEqual(ys.map((y) => y.fy), [2025, 2026]);
  assert.equal(ys[0].county_total, 900);
  assert.equal(ys[0].district_total, 400);
  assert.deepEqual(ys[0].awards, { contracts: 2, grants: 1 });

  const y = run("fedspend.year", { year: 2025 });
  assert.deepEqual(y.districts.map((x) => x.name), ["MA-01", "MA-02"]);
  assert.equal(y.counties.length, 1);
  assert.equal(y.agencies[0].code, "DOD");
  assert.equal(y.recipients.length, 2);
  assert.deepEqual(y.byGroup.map((g) => [g.grp, g.n, g.amount]).sort(), [["contracts", 2, 1050], ["grants", 1, 500]]);

  const dist = run("fedspend.district", { year: 2025, district: "ma-01" });
  assert.equal(dist.agencies[0].agency, "Department of Defense");
  assert.deepEqual(dist.trend.map((x) => x.fy), [2025, 2026]);
  assert.equal(dist.rep.rep_name, "Ann Mass");

  const all = run("fedspend.awards", { year: 2025 });
  assert.equal(all.total, 3);
  assert.equal(all.rows[0].recipient, "RAYTHEON COMPANY");
  assert.equal(run("fedspend.awards", { year: 2025, group: "grants" }).rows[0].id, "A2");
  assert.equal(run("fedspend.awards", { year: 2025, q: "medicaid" }).total, 1);
  assert.equal(all.rows.find((r) => r.id === "A3").description, "RDTE/ELECTRONICS AND COMMUNICATION BASIC RESEARCH");

  assert.deepEqual(run("fedspend.shapes").map((s) => s.name), ["MA-01"]);
});

test("raw FPDS contract records are cut down to their readable description", () => {
  assert.equal(tidy("Plain words"), "Plain words");
  assert.equal(tidy(null), "");
  assert.equal(tidy("1!2!3!4!5!6!7!8!9!10!SOME LONG READABLE TEXT!X"), "SOME LONG READABLE TEXT");
});
