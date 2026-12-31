const test = require("node:test");
const assert = require("node:assert");
const { normName, personParts, legislatorMatcher, billKeys, billKey, billMatcher, orgKey, lobbyGraph } = require("../apps/beacon/lobby-match");

const LEGS = [
  { id: "JMC0", name: "Joanne M. Comerford" },
  { id: "KES0", name: "Karen E. Spilka" },
  { id: "R_M1", name: "Ronald Mariano" },
  { id: "WJD1", name: "William J. Driscoll, Jr." },
  { id: "M_S1", name: "Michael J. Smith" },
  { id: "M_S2", name: "Margaret Smith" },
  { id: "D_Z1", name: "Diana DiZoglio" },
];

test("names normalise: case, punctuation, suffixes and ampersands", () => {
  assert.strictEqual(normName("William J. Driscoll, Jr."), "william j driscoll");
  assert.strictEqual(normName("Joyce & Joyce"), "joyce and joyce");
  assert.deepStrictEqual(personParts("Comerford, Joanne M."), { first: "joanne", last: "comerford" });
  assert.deepStrictEqual(personParts("Sen. Karen Spilka"), { first: "karen", last: "spilka" });
  assert.deepStrictEqual(personParts("Committee to Elect Karen Spilka"), { first: "karen", last: "spilka" });
  assert.deepStrictEqual(personParts("The Committee to Re-Elect Ronald Mariano"), { first: "ronald", last: "mariano" });
  assert.deepStrictEqual(personParts("Friends of Joanne Comerford"), { first: "joanne", last: "comerford" });
});

test("recipient names match legislators, ambiguous ones stay unmatched", () => {
  const m = legislatorMatcher(LEGS);
  assert.strictEqual(m("Comerford, Joanne M."), "JMC0");
  assert.strictEqual(m("Ronald Mariano"), "R_M1");
  assert.strictEqual(m("Ron Mariano"), "R_M1");
  assert.strictEqual(m("Committee to Elect Karen Spilka"), "KES0");
  assert.strictEqual(m("Rep. William Driscoll Jr."), "WJD1");
  assert.strictEqual(m("Mariano"), "R_M1");
  assert.strictEqual(m("Smith"), null, "two Smiths and no first name");
  assert.strictEqual(m("Michael Smith"), "M_S1");
  assert.strictEqual(m("M. Smith"), null, "initial fits both Smiths");
  assert.strictEqual(m("Margaret Smith"), "M_S2");
  assert.strictEqual(m("Karen Comerford"), null, "first name must fit");
  assert.strictEqual(m("Pat Nobody"), null);
  assert.strictEqual(m(""), null);
});

test("bill references normalise to H/S/HD/SD keys", () => {
  assert.deepStrictEqual(billKeys("H.1234"), ["H1234"]);
  assert.deepStrictEqual(billKeys("S 100; House Bill 4200"), ["S100", "H4200"]);
  assert.deepStrictEqual(billKeys("HD.789 and SD 0012"), ["HD789", "SD12"]);
  assert.deepStrictEqual(billKeys("Senate No. 2500"), ["S2500"]);
  assert.deepStrictEqual(billKeys("Department of Environmental Protection"), []);
  assert.strictEqual(billKey("h 5"), "H5");
  const find = billMatcher([{ id: "H1234", bill_number: "H1234", docket_number: "HD1358" }, { id: "SD99", bill_number: null, docket_number: "SD99" }]);
  assert.strictEqual(find("H.1234"), "H1234");
  assert.strictEqual(find("HD1358"), "H1234");
  assert.strictEqual(find("SD 99"), "SD99");
  assert.strictEqual(find("H9999"), null);
});

test("organisation keys merge spelling variants", () => {
  assert.strictEqual(orgKey("Kearney, Donovan & McGee, P.C."), orgKey("Kearney Donovan and McGee"));
  assert.strictEqual(orgKey("Beacon Strategies LLC"), "beacon strategies");
});

const members = LEGS.map((l) => ({ id: l.id, label: l.name }));

// network.create over a tiny ma_politics schema, with and without ma_lobbying data
function politics() {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(`create table legislators (member_code, name, branch, district, party, leadership_position);
    create table leadership (member_code, position); create table committee_members (member_code, committee_code);
    create table bill_sponsors (bill_id, sponsor_id, role); create table bill_actions (bill_id, date);`);
  const ins = db.prepare("insert into legislators values (?, ?, ?, ?, ?, null)");
  ins.run("JMC0", "Joanne M. Comerford", "Senate", "Hampshire, Franklin and Worcester", "Democrat");
  ins.run("R_M1", "Ronald Mariano", "House", "3rd Norfolk", "Democrat");
  ins.run("KES0", "Karen E. Spilka", "Senate", "Middlesex and Norfolk", "Democrat");
  db.exec("insert into bill_sponsors values ('H1234', 'R_M1', 'primary')");
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const bills = [{ id: "H1234", bill_number: "H1234", docket_number: "HD1358", stage: "committee" }];
  return { all, billIndex: () => ({ bills, byId: new Map(bills.map((b) => [b.id, b])) }), stageSet: () => null };
}

function lobbyFrom(tables) {
  return {
    all: (table, sql) => {
      if (!tables[table]) return [];
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(":memory:");
      const rows = tables[table];
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      db.exec(`create table ${table} (${cols.join(", ")})`);
      const ins = db.prepare(`insert into ${table} values (${cols.map(() => "?").join(", ")})`);
      for (const r of rows) ins.run(...cols.map((c) => r[c] ?? null));
      return db.prepare(sql).all();
    },
    available: () => !!(tables.lobbyist_contributions?.length || tables.registrations?.length),
  };
}

test("network lobbying mode works with no ma_lobbying.db", () => {
  const net = require("../apps/beacon/network").create(politics());
  const r = net.people({ link: "lobbying", hideLonely: false });
  assert.strictEqual(r.lobbyAvailable, false);
  assert.strictEqual(r.nodes.filter((n) => n.kind !== "member").length, 0);
  assert.match(r.note, /No lobbying data/);
  assert.strictEqual(net.people({ link: "cosponsor" }).lobbyAvailable, false);
});

test("network lobbying mode adds lobbyist and client nodes from ma_lobbying.db", () => {
  const lobby = lobbyFrom({
    _sources: [{ source: "sec" }],
    lobbyist_contributions: [
      { lobbyist_id: "l:smith-john", lobbyist_name: "John A. Smith", employer: null, recipient_name: "Comerford, Joanne M.", member_code: null, amount: 200, source: "sec" },
      { lobbyist_id: "l:smith-john", lobbyist_name: "John A. Smith", employer: null, recipient_name: "Ronald Mariano", member_code: null, amount: 200, source: "sec" },
      { lobbyist_id: "l:x", lobbyist_name: "Ocpf Person", employer: null, recipient_name: "Ron Mariano", member_code: null, amount: 200, source: "ocpf" },
    ],
    registrations: [{ lobbyist_id: "l:smith-john", client_id: "c:pharmacy", client_name: "Pharmacy Coalition" }],
    lobbying_issues: [{ lobbyist_id: "l:smith-john", client_id: "c:pharmacy", client_name: "Pharmacy Coalition", bill_key: "H1234", bill_ref: "H.1234" }],
  });
  const net = require("../apps/beacon/network").create({ ...politics(), lobby });
  const r = net.people({ link: "lobbying", minRecipients: 2, hideLonely: false });
  assert.strictEqual(r.lobbyAvailable, true);
  const ids = r.nodes.filter((n) => n.kind !== "member").map((n) => n.id).sort();
  assert.deepStrictEqual(ids, ["client:c:pharmacy", "lobbyist:l:smith-john"], "OCPF rows aren't name-matched, so that donor has no recipients");
  assert.ok(r.links.some((l) => l.source === "client:c:pharmacy" && l.target === "R_M1" && l.billLink));
  assert.ok(r.clusters.length >= 1);
});

test("empty lobbying data gives no nodes", () => {
  const g = lobbyGraph({ members, legislators: LEGS });
  assert.deepStrictEqual(g.nodes, []);
  assert.deepStrictEqual(g.links, []);
  assert.deepStrictEqual(lobbyGraph().nodes, []);
});

test("lobbyists link to the members they gave to, by member code or name", () => {
  const contributions = [
    { lobbyist_id: "l:a", lobbyist_name: "Ann Lobby", employer: "Beacon Strategies LLC", member_code: "JMC0", amount: 200 },
    { lobbyist_id: "l:a", lobbyist_name: "Ann Lobby", recipient_name: "Ronald Mariano", amount: 200 },
    { lobbyist_id: "l:a", lobbyist_name: "Ann Lobby", recipient_name: "Committee to Elect Karen Spilka", amount: 100 },
    { lobbyist_id: "l:a", lobbyist_name: "Ann Lobby", recipient_name: "Ronald Mariano", amount: 50 },
    { lobbyist_id: "l:a", lobbyist_name: "Ann Lobby", recipient_name: "Pat Nobody", amount: 50 },
    { lobbyist_id: "l:b", lobbyist_name: "Bob Few", recipient_name: "Ronald Mariano", amount: 200 },
  ];
  const g = lobbyGraph({ members, legislators: LEGS, contributions, opts: { minRecipients: 2 } });
  const lob = g.nodes.filter((n) => n.kind === "lobbyist");
  assert.deepStrictEqual(lob.map((n) => n.id), ["lobbyist:l:a"], "Bob gave to one member, below the threshold");
  assert.strictEqual(lob[0].recipients, 3);
  const toMariano = g.links.find((l) => l.source === "lobbyist:l:a" && l.target === "R_M1");
  assert.strictEqual(toMariano.amount, 250);
  assert.strictEqual(g.stats.unmatched, 1);
  // Without registrations, the employer stands in as the client
  const emp = g.nodes.find((n) => n.kind === "client");
  assert.strictEqual(emp.label, "Beacon Strategies LLC");
  assert.strictEqual(emp.clientKind, "employer");
  assert.ok(g.links.some((l) => l.source === emp.id && l.target === "lobbyist:l:a"));
});

test("members off the map are left out", () => {
  const contributions = [
    { lobbyist_id: "l:a", lobbyist_name: "Ann", member_code: "JMC0", amount: 1 },
    { lobbyist_id: "l:a", lobbyist_name: "Ann", member_code: "KES0", amount: 1 },
  ];
  const g = lobbyGraph({ members: members.filter((m) => m.id !== "KES0"), legislators: LEGS, contributions, opts: { minRecipients: 1, showClients: false } });
  assert.deepStrictEqual(g.links.map((l) => l.target), ["JMC0"]);
  assert.ok(!g.nodes.some((n) => n.kind === "client"));
});

test("clients link to their lobbyists and to the lead sponsors of bills they lobbied", () => {
  const contributions = [
    { lobbyist_id: "l:smith-john", lobbyist_name: "John Smith", recipient_name: "Comerford, Joanne M.", amount: 200 },
    { lobbyist_id: "l:smith-john", lobbyist_name: "John Smith", recipient_name: "Ronald Mariano", amount: 200 },
  ];
  const ties = [
    { lobbyist_id: "l:smith-john", client_id: "c:pharmacy", client_name: "Pharmacy Coalition" },
    { lobbyist_id: "l:other", client_id: "c:hospital", client_name: "Hospital Association" },
  ];
  const issues = [
    { client_id: "c:pharmacy", client_name: "Pharmacy Coalition", bill_key: "H1234" },
    { client_id: "c:water", client_name: "Clean Water Fund", bill_ref: "S 100" },
  ];
  const bills = [{ id: "H1234", bill_number: "H1234" }, { id: "S100", bill_number: "S100" }];
  const sponsors = { H1234: [{ sponsor_id: "R_M1", role: "primary" }, { sponsor_id: "JMC0", role: "cosponsor" }], S100: [{ sponsor_id: "KES0", role: "primary" }] };
  const g = lobbyGraph({ members, legislators: LEGS, contributions, ties, issues, bills, sponsorsOf: (id) => sponsors[id], opts: { minRecipients: 2 } });
  const ids = g.nodes.map((n) => n.id).sort();
  assert.deepStrictEqual(ids, ["client:c:pharmacy", "client:c:water", "lobbyist:l:smith-john"], "hospital's lobbyist isn't on the map");
  assert.ok(g.links.some((l) => l.source === "client:c:pharmacy" && l.target === "lobbyist:l:smith-john"));
  const bill = g.links.find((l) => l.source === "client:c:pharmacy" && l.billLink);
  assert.strictEqual(bill.target, "R_M1", "lead sponsor only, cosponsors left out");
  assert.deepStrictEqual(bill.bills, ["H1234"]);
  assert.ok(g.links.some((l) => l.source === "client:c:water" && l.target === "KES0"));
  assert.ok(!g.nodes.some((n) => n.clientKind === "employer"), "registrations replace the employer stand-in");
});

test("network lobbying mode: consensus clusters members on shared lobbyists, and hubs follow", () => {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(`create table legislators (member_code, name, branch, district, party, leadership_position);
    create table leadership (member_code, position); create table committee_members (member_code, committee_code);
    create table bill_sponsors (bill_id, sponsor_id, role); create table bill_actions (bill_id, date);`);
  const ids = ["A0", "A1", "A2", "A3", "B0", "B1", "B2", "B3"];
  for (const id of ids) db.prepare("insert into legislators values (?, ?, 'House', '1st Suffolk', 'Democrat', null)").run(id, `Member ${id}`);
  const base = { all: (sql, ...a) => db.prepare(sql).all(...a), billIndex: () => ({ bills: [], byId: new Map() }), stageSet: () => null };
  // Four lobbyists give to every A member, four to every B member, and one gives to A3 and B0 (plus A2 so it clears minRecipients)
  const contributions = [];
  const give = (lob, to) => { for (const m of to) contributions.push({ lobbyist_id: lob, lobbyist_name: `Lobbyist ${lob}`, employer: null, recipient_name: null, member_code: m, amount: 100, source: "sec" }); };
  for (let i = 0; i < 4; i++) { give(`la${i}`, ids.slice(0, 4)); give(`lb${i}`, ids.slice(4)); }
  give("bridge", ["A2", "A3", "B0"]);
  const lobby = lobbyFrom({
    _sources: [{ source: "sec" }],
    lobbyist_contributions: contributions,
    // A client tied only to an A lobbyist, with no bills of its own
    registrations: [{ lobbyist_id: "la0", client_id: "c:a", client_name: "A Client" }],
  });
  const net = require("../apps/beacon/network").create({ ...base, lobby });
  const run = (args = {}) => net.people({ link: "lobbying", minRecipients: 3, hideLonely: false, ...args });
  const r = run();
  const cl = (g) => Object.fromEntries(g.nodes.map((x) => [x.id, x.cluster]));
  const c = cl(r);
  assert.strictEqual(r.clusters.length, 2);
  for (const m of ids.slice(1, 4)) assert.strictEqual(c[m], c.A0, `${m} is with A0`);
  for (const m of ids.slice(5)) assert.strictEqual(c[m], c.B0, `${m} is with B0`);
  assert.notStrictEqual(c.A0, c.B0);
  assert.strictEqual(c["lobbyist:la1"], c.A0, "a lobbyist sits with the members it gave to");
  assert.strictEqual(c["lobbyist:lb2"], c.B0);
  assert.strictEqual(c["lobbyist:bridge"], c.A0, "the bridge gave to more A members");
  assert.strictEqual(c["client:c:a"], c.A0, "a client tied only to a lobbyist follows that lobbyist");
  assert.ok(r.between.some((t) => t.w > 0), "the bridge ties the two clusters together");
  assert.ok(r.nodes.find((x) => x.id === "A0").degree > 0, "member dots are sized by partners");
  // Same answer every time, and the lines-per-member slider doesn't move anyone
  assert.deepStrictEqual(cl(run()), c);
  assert.deepStrictEqual(cl(run({ topK: 1 })), c);
});
