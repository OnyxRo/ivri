const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../apps/people/contacts");
const g = require("../apps/people/groups");

const person = (name, email, org = "") => c.makeContact({ name, emails: email ? [{ value: email, label: "" }] : [], org });
const ada = person("Ada Senator", "ada@example.gov");
const bo = person("Bo Staffer", "bo@district.example.gov");
const cy = person("Cy Outsider", "cy@notexample.gov");
const di = person("Di Friend", "di@example.com", "Massachusetts Senate");

test("folders need a unique name", () => {
  const a = g.makeGroup("  MA   Senate ");
  assert.equal(a.name, "MA Senate");
  assert.throws(() => g.makeGroup("ma senate", [a]), /already a folder/);
  assert.throws(() => g.makeGroup("  "), /needs a name/);
});

test("email rule matches the domain and its subdomains, not lookalikes", () => {
  for (const v of ["example.gov", "@example.gov", " EXAMPLE.GOV "]) {
    const r = g.makeRule("emailEnds", v);
    assert.equal(g.matchesRule(ada, r), true, v);
    assert.equal(g.matchesRule(cy, r), false, v);
  }
  assert.equal(g.matchesRule(bo, g.makeRule("emailEnds", "example.gov")), true, "subdomain");
  assert.equal(g.matchesRule(bo, g.makeRule("emailEnds", "@example.gov")), false, "@ means exactly that domain");
  assert.equal(g.matchesRule(di, g.makeRule("orgHas", "massachusetts senate")), true);
  assert.throws(() => g.makeRule("emailEnds", "@"), /needs something/);
});

test("rules pull people in, hand adds and removes stick", () => {
  let f = g.makeGroup("MA Senate");
  f = { ...f, rules: [g.makeRule("emailEnds", "example.gov")] };
  const list = [ada, bo, cy, di];
  assert.deepEqual(g.members(f, list).map((x) => x.name), ["Ada Senator", "Bo Staffer"]);
  f = g.add(f, di);
  assert.deepEqual(f.include, [di.id]);
  f = g.add(f, ada);
  assert.deepEqual(f.include, [di.id], "already in by rule, not stored again");
  f = g.remove(f, ada);
  assert.deepEqual(f.exclude, [ada.id], "taken out stays out even though the rule matches");
  assert.deepEqual(g.members(f, list).map((x) => x.name), ["Bo Staffer", "Di Friend"]);
  f = g.add(f, ada);
  assert.deepEqual(f.exclude, []);
  f = g.remove(f, di);
  assert.deepEqual([f.include, f.exclude], [[], []]);
  assert.deepEqual(g.prune({ ...f, include: ["gone", bo.id] }, list).include, [bo.id]);
});

test("editing a contact: name, emails and phones change, and a shared email merges the other contact in", () => {
  const C = require("../apps/people/contacts");
  const m = C.makeContact({ name: "Dana \"Debate\" Reyes", phones: [{ value: "+15555550142", label: "mobile" }] });
  const o = C.makeContact({ name: "dreyes@example.com", emails: [{ value: "dreyes@example.com", label: "" }], org: "Example U" });
  const r = C.edit(m, [m, o], { name: "Dana Reyes", emails: ["dreyes@example.com"], phones: ["+15555550142", "617 555 0100"] });
  assert.equal(r.list.length, 1);
  assert.equal(r.contact.id, m.id);
  assert.equal(r.contact.name, "Dana Reyes");
  assert.equal(r.contact.initials, "DR");
  assert.deepEqual(r.contact.emails, [{ value: "dreyes@example.com", label: "" }]);
  assert.deepEqual(r.contact.phones.map((p) => p.label), ["mobile", ""]);
  assert.equal(r.contact.org, "Example U");
  assert.deepEqual(r.absorbed, [o.id]);
  assert.throws(() => C.edit(m, [m], { emails: ["nope"] }), /isn't an email/);
  assert.throws(() => C.edit(m, [m], { name: "  " }), /name is needed/);
});
