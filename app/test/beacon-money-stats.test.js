const test = require("node:test");
const assert = require("node:assert");
const { DatabaseSync } = require("node:sqlite");
const { create } = require("../apps/beacon/money-stats");

// A tiny OCPF database: two committees, one amended report, a self-funding candidate
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table ocpf_filers (cpf_id integer primary key, comm_name text, candidate_first_name text, candidate_last_name text,
      office_type_held text, office_type_sought text, district_name_held text, district_name_sought text, party_affiliation text, account_type_code text);
    create table ocpf_reports (report_id integer primary key, cpf_id integer, amendment_to_report_id integer);
    create table ocpf_report_items (item_id integer primary key, report_id integer, record_type_id integer, date text, amount real,
      name text, first_name text, city text, state text, employer text, occupation text);
    create table legislator_ocpf (member_code text, cpf_id integer, comm_name text);
    insert into ocpf_filers values
      (1, 'Lee Committee', 'Ann', 'Lee', 'House', 'House', '1st Suffolk', '', 'Democratic', 'U'),
      (2, 'Good Roads PAC', null, null, 'N/A', 'N/A', '', '', null, 'P');
    insert into legislator_ocpf values ('ALEE', 1, 'Lee Committee');
    insert into ocpf_reports values (10, 1, null), (11, 2, null), (12, 2, null), (13, 2, 12);
    insert into ocpf_report_items values
      (1, 10, 201, '2025-03-04', 100, 'Smith', 'Jo', 'Boston', 'MA', 'Acme Inc', 'Engineer'),
      (2, 10, 201, '2025-04-10', 1000, 'SMITH', 'JO A.', 'BOSTON', 'MA', 'Acme', 'Engineer'),
      (3, 10, 201, '2025-04-11', 50, 'Diaz', 'Max', 'Albany', 'NY', 'Retired', null),
      (4, 11, 203, '2026-01-02', 5000, 'Teachers Union', null, 'Quincy', 'MA', null, null),
      (5, 12, 201, '2026-02-01', 999, 'Old', 'Ignored', 'Boston', 'MA', null, null),
      (6, 13, 201, '2026-02-01', 250, 'Smith', 'Jo', 'Boston', 'MA', 'Acme', 'Engineer'),
      (7, 10, 201, '2026-03-01', 20000, 'Lee', 'Ann', 'Boston', 'MA', 'State of Massachusetts', 'Candidate'),
      (8, 10, 301, '2026-03-01', 75, 'Printer', null, 'Boston', 'MA', null, null);
  `);
  return create(db, null);
}

test("totals skip amended originals and expenditures", () => {
  const s = fixture().stats({});
  assert.strictEqual(s.count, 6);
  assert.strictEqual(s.total, 100 + 1000 + 50 + 5000 + 250 + 20000);
  assert.strictEqual(s.types[2].total, 5000); // union
});

test("donors merge across case, punctuation and middle initials", () => {
  const s = fixture().stats({});
  const jo = s.topDonors.find((d) => d.name.startsWith("Jo"));
  assert.strictEqual(jo.total, 1350);
  assert.strictEqual(jo.gifts, 3);
  assert.strictEqual(s.donors, 4); // Jo Smith, Max Diaz, Ann Lee, the union
});

test("employers drop company suffixes, non-employers and self-funding candidates", () => {
  const s = fixture().stats({});
  assert.deepStrictEqual(s.topEmployers.map((e) => [e.name, e.total, e.donors]), [["Acme Inc", 1350, 1]]);
});

test("filters combine", () => {
  const q = fixture();
  assert.strictEqual(q.stats({ places: ["1"] }).total, 50);
  assert.strictEqual(q.stats({ offices: ["PACs"] }).total, 5250);
  assert.strictEqual(q.stats({ legislators: true, types: ["0"], bands: ["5"] }).total, 1000);
  assert.strictEqual(q.stats({ from: "2026-01" }).count, 3);
  assert.strictEqual(q.stats({ to: "2025-12", employer: "acme" }).total, 1100);
  assert.strictEqual(q.stats({ parties: ["D"], min: 60, max: 5000 }).count, 2);
});

test("a donor page lists every gift and who got it", () => {
  const q = fixture();
  const id = q.stats({}).topDonors.find((d) => d.name.startsWith("Jo")).id;
  const d = q.statsDonor({ id });
  assert.strictEqual(d.giftCount, 3);
  assert.deepStrictEqual(d.recipients.map((r) => [r.name, r.total]), [["Lee Committee", 1100], ["Good Roads PAC", 250]]);
  assert.strictEqual(d.gifts[0].date, "2026-02-01");
});
