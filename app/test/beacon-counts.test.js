// Beacon's member list and member page count a member's bills the same way:
// filed or joint filed this session (the list used to show the Legislature's
// own count, which leaves out joint filings, so the two disagreed).
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { create } = require("../apps/beacon/queries");

function fill(db, rows) {
  for (const [table, list] of Object.entries(rows)) for (const r of list) {
    const keys = Object.keys(r);
    db.prepare(`insert into ${table} (${keys.join(",")}) values (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => r[k]));
  }
}

test("bills filed: the member list matches the member page, joint filings included", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table legislators (member_code text primary key, name text, branch text, district text, party text, leadership_position text,
      sponsored_count int, cosponsored_count int);
    create table committee_members (committee_code text, member_code text);
    create table bills (id text primary key, bill_number text, docket_number text, title text, primary_sponsor_id text, primary_sponsor_name text,
      legislation_type text, last_action_date text, last_action text);
    create table bill_actions (bill_id text, seq int, date text, branch text, action text);
    create table bill_committees (bill_id text, committee_code text, status text);
    create table bill_sponsors (bill_id text, sponsor_id text, sponsor_name text, role text);
    create table hearings (event_id integer primary key, name text, status text, committee_code text, event_date text, start_time text, location text,
      address text, rescheduled_to text, description text, url text);
    create table hearing_bills (event_id int, bill_id text, topic text);
    create table committees (code text, full_name text, senate_chair text, house_chair text);
    create table roll_calls (id text, branch text, number int, question text, yeas int, nays int);
    create table roll_call_votes (roll_call_id text, member_code text, vote text);
    create table leadership (member_code text, position text);`);
  fill(db, {
    // The Legislature's own count says 1 for Mia: her joint filing isn't in it
    legislators: [
      { member_code: "ME1", name: "Mia Mine", branch: "House", party: "Democrat", sponsored_count: 1 },
      { member_code: "OT1", name: "Otto Other", branch: "House", party: "Republican", sponsored_count: 2 },
    ],
    bills: [
      { id: "H1", bill_number: "H1", title: "Filed by Mia", primary_sponsor_id: "ME1", primary_sponsor_name: "Mia Mine", legislation_type: "Bill" },
      { id: "H2", bill_number: "H2", title: "Otto's, Mia joint filed", primary_sponsor_id: "OT1", primary_sponsor_name: "Otto Other", legislation_type: "Bill" },
      { id: "H3", bill_number: "H3", title: "Otto's, Mia cosponsored", primary_sponsor_id: "OT1", primary_sponsor_name: "Otto Other", legislation_type: "Bill" },
    ],
    bill_sponsors: [
      { bill_id: "H1", sponsor_id: "ME1", role: "primary" },
      { bill_id: "H2", sponsor_id: "OT1", role: "primary" },
      { bill_id: "H2", sponsor_id: "ME1", role: "joint" },
      { bill_id: "H3", sponsor_id: "OT1", role: "primary" },
      { bill_id: "H3", sponsor_id: "ME1", role: "cosponsor" },
    ],
  });
  const q = create(db, {});
  const list = Object.fromEntries(q.legislators({}).map((l) => [l.member_code, l.sponsored_count]));
  assert.deepEqual(list, { ME1: 2, OT1: 2 });
  assert.equal(q.legislator({ code: "ME1" }).billTotal, list.ME1, "the list and the page agree");
  assert.equal(q.legislator({ code: "ME1" }).cosponsoredTotal, 1);
});
