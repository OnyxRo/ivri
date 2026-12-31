// Beacon: My Network matching (apps/beacon/my-network.js). Fake contacts only.
const test = require("node:test");
const assert = require("node:assert/strict");

const { matchContacts, readBase, titleMentions } = require("../apps/beacon/my-network");

const BASE = {
  members: [
    { code: "NAH1", name: "Natalie M. Higgins", branch: "House", district: "4th Worcester", party: "Democratic", email: "natalie.higgins@mahouse.gov" },
    { code: "JMC1", name: "Joanne M. Comerford", branch: "Senate", district: "Hampshire, Franklin and Worcester", party: "Democratic", email: "jo.comerford@masenate.gov" },
    { code: "ASM1", name: "Alan Smith", branch: "House", district: "1st Essex", party: "Democratic", email: "alan.smith@mahouse.gov" },
    { code: "BSM1", name: "Beth Smith", branch: "House", district: "2nd Essex", party: "Republican", email: "beth.smith@mahouse.gov" },
    { code: "EMK1", name: "Edward Markey", branch: "Senate", district: "Middlesex", party: "Democratic", email: "edward.markey@masenate.gov" },
  ],
  committees: [
    { code: "J1", name: "Joint Committee on Housing", branch: "Joint" },
    { code: "J2", name: "Joint Committee on Public Health", branch: "Joint" },
  ],
  staff: [
    { name: "Pat Rivera", first: "Patricia", last: "Rivera", title: "Chief of Staff", office: "Rep. Natalie Higgins", kind: "member office", chamber: "House", member: "NAH1", committee: null },
    { name: "Sam Okafor", first: "Samuel", last: "Okafor", title: "Research Director", office: "Joint Public Health Committee", kind: "committee", chamber: "House", member: null, committee: "J2" },
    { name: "Lee Chen", first: "Lee", last: "Chen", title: "Counsel", office: "House Counsel's Office", kind: "chamber office", chamber: "House", member: null, committee: null },
  ],
};

const run = (contacts, opts) => matchContacts(contacts.map((c, i) => ({ id: "c" + i, org: "", title: "", emails: [], folders: [], ...c })), BASE, opts);
const linksOf = (r, id) => r.links.filter((l) => l.contactLink && l.source === "contact:" + id);

test("my network: a member's official address links to that member, high", () => {
  const r = run([{ name: "Natalie Higgins", emails: ["Natalie.Higgins@mahouse.gov"] }]);
  const [l] = linksOf(r, "c0");
  assert.equal(l.target, "NAH1");
  assert.equal(l.level, "high");
  assert.match(l.reasons[0], /official address/);
});

test("my network: staff directory name plus their address links to the member they work for", () => {
  const r = run([{ name: "Patricia Rivera", emails: ["patricia.rivera@mahouse.gov"] }]);
  const [l] = linksOf(r, "c0");
  assert.equal(l.target, "NAH1");
  assert.ok(l.confidence >= 0.95);
  assert.match(l.reasons[0], /Chief of Staff in Rep\. Natalie Higgins/);
});

test("my network: nickname and the email's own name both find staff", () => {
  // "Pat" for Patricia, name taken from the contact
  const a = run([{ name: "Pat Rivera", emails: ["privera@mahouse.gov"] }]);
  assert.equal(linksOf(a, "c0")[0].target, "NAH1");
  assert.equal(linksOf(a, "c0")[0].level, "high");
  // No name on the contact: read from the address
  const b = run([{ name: "", emails: ["samuel.okafor@mahouse.gov"] }]);
  assert.equal(linksOf(b, "c0")[0].target, "committee:J2");
});

test("my network: committee and chamber office staff go to the committee or the office", () => {
  const r = run([{ name: "Samuel Okafor", emails: ["samuel.okafor@masenate.gov"] }, { name: "Lee Chen", emails: ["lee.chen@mahouse.gov"] }]);
  assert.equal(linksOf(r, "c0")[0].target, "committee:J2");
  // A joint committee's staff can be on either mail system, so this stays high
  assert.equal(linksOf(r, "c0")[0].level, "high");
  assert.equal(linksOf(r, "c1")[0].target, "office:House Counsel's Office");
  assert.equal(r.nodes.find((n) => n.id === "office:House Counsel's Office").kind, "office");
});

test("my network: a staff name without a Legislature address is not enough", () => {
  const r = run([{ name: "Patricia Rivera", emails: ["pat@gmail.com"] }]);
  assert.equal(r.counts.matched, 0);
  assert.equal(r.counts.unmatched, 1);
});

test("my network: 'Rep. X' in a name, company or title", () => {
  const r = run([
    { name: "Natalie - Rep. Higgins", emails: ["someone@gmail.com"] },
    { name: "Kim Doe", org: "Office of Senator Jo Comerford" },
    { name: "Ann Roe", title: "Aide to Rep. Higgins", emails: ["ann.roe@mahouse.gov"] },
  ]);
  const a = linksOf(r, "c0")[0];
  assert.equal(a.target, "NAH1");
  assert.equal(a.level, "medium"); // last name only
  assert.match(a.reasons[0], /name says "Rep\. Higgins"/);
  const b = linksOf(r, "c1")[0];
  assert.equal(b.target, "JMC1"); // Jo is short for Joanne... or her name: first and last fit
  assert.match(b.reasons[0], /company says "Senator Jo Comerford"/);
  // A House address backs up "Rep."
  const c = linksOf(r, "c2")[0];
  assert.equal(c.target, "NAH1");
  assert.ok(c.confidence > a.confidence);
  assert.match(c.reasons[0], /House address/);
});

test("my network: two members with the same last name are not guessed", () => {
  const r = run([{ name: "Chris Poe", org: "Rep. Smith's office" }, { name: "Dana Poe", org: "Rep. Beth Smith" }]);
  assert.equal(linksOf(r, "c0").length, 0);
  assert.equal(linksOf(r, "c1")[0].target, "BSM1");
});

test("my network: federal offices are not state legislators", () => {
  const r = run([{ name: "Jo Staff", title: "Sen. Markey", emails: ["jo_staff@markey.senate.gov"] }]);
  assert.equal(r.counts.matched, 0);
});

test("my network: committees named in a company or title, and People folders", () => {
  const r = run([
    { name: "Ray Lu", org: "Joint Committee on Housing" },
    { name: "Mo Ali", folders: ["Rep. Natalie Higgins office"] },
    { name: "Bo Ek", title: "Housing advocate" },
  ]);
  const a = linksOf(r, "c0")[0];
  assert.equal(a.target, "committee:J1");
  const b = linksOf(r, "c1")[0];
  assert.equal(b.target, "NAH1");
  assert.match(b.reasons[0], /People folder "Rep\. Natalie Higgins office"/);
  assert.ok(b.confidence < 0.8); // a folder counts a little less than their own details
  assert.equal(linksOf(r, "c2").length, 0); // "Housing" alone isn't a committee
});

test("my network: you in the middle, counts, and the confidence filter", () => {
  const contacts = [
    { name: "Patricia Rivera", emails: ["patricia.rivera@mahouse.gov"] },
    { name: "Natalie - Rep. Higgins" },
    { name: "Nobody Special", emails: ["x@mahouse.gov"] },
    { name: "Plain Friend", emails: ["friend@example.com"] },
  ];
  const r = run(contacts);
  assert.equal(r.nodes[0].id, "me");
  assert.equal(r.links.filter((l) => l.meLink).length, 2);
  assert.deepEqual({ ...r.counts }, { contacts: 4, matched: 2, unmatched: 2, legAddress: 2, legUnmatched: 1, high: 1, medium: 1, low: 0, links: 2 });
  assert.equal(r.nodes.find((n) => n.id === "NAH1").contacts, 2);
  // Unmatched contacts never reach the map
  assert.ok(!r.nodes.some((n) => n.label === "Plain Friend" || n.label === "Nobody Special"));
  const sure = run(contacts, { minConfidence: 0.85 });
  assert.equal(sure.counts.matched, 1);
  assert.equal(sure.matched[0].name, "Patricia Rivera");
});

test("my network: two reasons for the same link make it surer", () => {
  const r = run([{ name: "Patricia Rivera", org: "Office of Rep. Higgins", emails: ["patricia.rivera@mahouse.gov"] }]);
  const ls = linksOf(r, "c0");
  assert.equal(ls.length, 1);
  assert.equal(ls[0].reasons.length, 2);
  assert.ok(ls[0].confidence > 0.95);
});

test("my network: title mentions", () => {
  assert.deepEqual(titleMentions("Office of State Rep. Natalie Higgins").map((m) => [m.chamber, m.words]), [["House", ["Natalie", "Higgins"]]]);
  assert.deepEqual(titleMentions("Senator Comerford's office").map((m) => [m.chamber, m.words]), [["Senate", ["Comerford"]]]);
  assert.deepEqual(titleMentions("Representative Office"), []);
  assert.deepEqual(titleMentions("Repairs and Senior services"), []);
});

test("my network: readBase gives each directory office to its member or committee", () => {
  const rows = {
    legislators: [
      { code: "NAH1", name: "Natalie M. Higgins", branch: "House", district: "4th Worcester", party: "Democratic", email: "n@mahouse.gov", leader: null },
      { code: "ACA1", name: "Antonio F. D. Cabral", branch: "House", district: "13th Bristol", party: "Democratic", email: "a@mahouse.gov", leader: "Majority Leader" },
    ],
    committees: [{ code: "J2", name: "Joint Committee on Public Health", branch: "Joint" }],
  };
  const all = (sql) => (/from legislators/.test(sql) ? rows.legislators : rows.committees);
  const directory = [
    { name: "Rivera, Patricia", title: "Chief of Staff", office: "Rep. Natalie Higgins", office_kind: "member office", chamber: "House", legislator: "Natalie Higgins" },
    { name: "Jo Park", first_name: "Jo", last_name: "Park", title: "Aide", office: "Rep. Tony Cabral", office_kind: "member office", chamber: "House", legislator: "Tony Cabral" },
    { name: "Sam Okafor", first_name: "Sam", last_name: "Okafor", title: "Counsel", office: "Joint Public Health Committee", office_kind: "committee", chamber: null, legislator: null, payroll_chamber: "Senate" },
  ];
  const b = readBase({ all, directory });
  assert.equal(b.staff[0].member, "NAH1");
  assert.deepEqual([b.staff[0].first, b.staff[0].last], ["Patricia", "Rivera"]);
  assert.equal(b.staff[1].member, "ACA1"); // Tony for Antonio
  assert.equal(b.staff[2].committee, "J2");
  assert.equal(b.staff[2].chamber, "Senate");
  assert.equal(b.members[1].leader, "Majority Leader");
});
