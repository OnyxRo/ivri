const test = require("node:test");
const assert = require("node:assert");
const c = require("../apps/people/contacts");
const g = require("../apps/people/gsync");

// A People API person, the way connections.list sends it
const person = (rn, f = {}) => ({
  resourceName: rn, etag: "e" + rn,
  names: f.name === undefined ? [{ displayName: "Sample Person", givenName: "Sample", familyName: "Person" }] : f.name ? [{ displayName: f.name }] : [],
  emailAddresses: (f.emails || []).map((value, i) => ({ value, type: i ? "work" : "home", metadata: { primary: !i } })),
  phoneNumbers: (f.phones || []).map((value) => ({ value, type: "mobile" })),
  organizations: f.org ? [{ name: f.org, title: f.title || "" }] : [],
  addresses: f.address ? [{ formattedValue: f.address, type: "home" }] : [],
  birthdays: f.birthday ? [{ date: f.birthday }] : [],
  photos: [{ url: "https://example.invalid/default.png", default: true }, ...(f.photo ? [{ url: f.photo }] : [])],
  memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/myContacts" } }],
});
const imported = (name, email, phone) => c.makeContact({ name, emails: email ? [{ value: email, label: "" }] : [], phones: phone ? [{ value: phone, label: "" }] : [], source: "google-csv" });
const byName = (list, n) => list.find((x) => x.name === n);

test("fromPerson reads every field and skips Google's placeholder photo", () => {
  const p = g.fromPerson(person("people/c1", { emails: ["a@example.com", "b@example.org"], phones: ["(555) 010-0100"], org: "Example Office", title: "Aide", address: "1 Fake St\nSomewhere, MA 00000", birthday: { month: 3, day: 9 }, photo: "https://example.invalid/me.jpg" }));
  assert.equal(p.rn, "people/c1");
  assert.equal(p.name, "Sample Person");
  assert.deepEqual(p.emails.map((e) => [e.value, e.label]), [["a@example.com", "home"], ["b@example.org", "work"]]);
  assert.equal(p.addresses[0].value, "1 Fake St, Somewhere, MA 00000");
  assert.equal(p.birthday, "--03-09");
  assert.equal(p.photo, "https://example.invalid/me.jpg");
  assert.deepEqual(p.groups, ["contactGroups/myContacts"]);
  assert.deepEqual(g.fromPerson({ resourceName: "people/c2", metadata: { deleted: true } }), { rn: "people/c2", deleted: true });
  assert.equal(g.fromPerson(person("people/c3", { name: "" })), null, "no name, email or phone: nothing to show");
  assert.equal(g.fromPerson(person("people/c4", { name: "", emails: ["only@example.com"] })).name, "only@example.com");
});

test("an imported contact is matched, not duplicated: by email, then phone, then exact name", () => {
  const list = [imported("Email Match", "same@example.com"), imported("Phone Match", "", "555-010-0199"), imported("Name Match"), imported("Stranger", "x@example.com")];
  const r = g.apply(list, [
    person("people/1", { name: "Email Match Google", emails: ["SAME@example.com"] }),
    person("people/2", { name: "Phone M.", phones: ["+1 (555) 010-0199"] }),
    person("people/3", { name: "name match" }),
    person("people/4", { name: "Brand New", emails: ["new@example.com"] }),
  ]);
  assert.equal(r.list.length, 5);
  assert.deepEqual([r.linked, r.added, r.updated, r.removed], [3, 1, 0, 0]);
  const e = r.list.find((x) => x.google && x.google.rn === "people/1");
  assert.equal(e.name, "Email Match", "the name you had stays on first link");
  assert.equal(e.id, list[0].id, "ids don't change, so folders still find them");
  assert.equal(e.source, "google-csv");
  assert.equal(r.list.find((x) => x.google && x.google.rn === "people/2").id, list[1].id);
  assert.equal(r.list.find((x) => x.google && x.google.rn === "people/3").id, list[2].id);
  const n = byName(r.list, "Brand New");
  assert.equal(n.source, "google");
  assert.equal(byName(r.list, "Stranger").google, undefined);
});

test("two people with the same name aren't guessed at", () => {
  const list = [imported("Twin Name", "one@example.com"), imported("Twin Name", "two@example.com")];
  const r = g.apply(list, [person("people/t", { name: "Twin Name" })]);
  assert.equal(r.added, 1);
  assert.equal(r.list.length, 3);
});

test("resourceName wins over email on later syncs, and a second sync changes nothing", () => {
  const first = g.apply([], [person("people/9", { name: "Linked Person", emails: ["old@example.com"] })]).list;
  const r = g.apply(first, [person("people/9", { name: "Linked Person", emails: ["new@example.com"] })]);
  assert.equal(r.list.length, 1);
  assert.deepEqual(r.list[0].emails.map((e) => e.value), ["new@example.com"], "an email Google dropped goes, the new one comes in");
  assert.equal(r.updated, 1);
  const again = g.apply(r.list, [person("people/9", { name: "Linked Person", emails: ["new@example.com"] })]);
  assert.deepEqual([again.added, again.updated, again.linked], [0, 0, 0]);
  assert.deepEqual(again.list, r.list);
});

test("edits made in Ivri are kept; fields you didn't touch follow Google", () => {
  let list = g.apply([], [person("people/5", { name: "Original Name", emails: ["a@example.com"], org: "Old Org", title: "Aide" })]).list;
  // Edit in the People panel: new name, an extra email
  list = c.edit(list[0], list, { name: "My Name For Them", emails: ["a@example.com", "mine@example.com"] }).list;
  assert.ok(list[0].google, "editing keeps the Google link");
  assert.ok(g.editedHere(list[0]));
  const r = g.apply(list, [person("people/5", { name: "Google Renamed", emails: ["a@example.com", "b@example.com"], org: "New Org", title: "Aide" })]);
  const x = r.list[0];
  assert.equal(x.name, "My Name For Them");
  assert.deepEqual(x.emails.map((e) => e.value), ["a@example.com", "mine@example.com", "b@example.com"]);
  assert.equal(x.org, "New Org", "org wasn't edited here, so Google's change comes in");
});

test("deleted in Google: removed when it came from Google untouched, kept (unlinked) otherwise", () => {
  const imp = imported("Imported Person", "imp@example.com");
  let list = g.apply([imp], [
    person("people/a", { name: "Plain Google", emails: ["plain@example.com"] }),
    person("people/b", { name: "Edited Google", emails: ["edited@example.com"] }),
    person("people/c", { name: "Imported Person", emails: ["imp@example.com"] }),
  ]).list;
  const edited = byName(list, "Edited Google");
  list = c.edit(edited, list, { title: "My note" }).list;
  const gone = (rn) => ({ resourceName: rn, metadata: { deleted: true } });
  const r = g.apply(list, [gone("people/a"), gone("people/b"), gone("people/c")]);
  assert.deepEqual(r.list.map((x) => x.name).sort(), ["Edited Google", "Imported Person"]);
  assert.equal(r.removed, 1);
  assert.equal(r.unlinked, 2);
  assert.ok(r.list.every((x) => !x.google));
  assert.equal(r.removedIds.length, 1);
});

test("a full pull treats linked contacts missing from it as deleted, unless it came back empty", () => {
  const list = g.apply([], [person("people/x", { name: "Stays", emails: ["s@example.com"] }), person("people/y", { name: "Goes", emails: ["g@example.com"] })]).list;
  const r = g.apply(list, [person("people/x", { name: "Stays", emails: ["s@example.com"] })], { full: true });
  assert.deepEqual(r.list.map((x) => x.name), ["Stays"]);
  const empty = g.apply(list, [], { full: true });
  assert.equal(empty.list.length, 2);
  const inc = g.apply(list, [person("people/x", { name: "Stays", emails: ["s@example.com"] })]);
  assert.equal(inc.list.length, 2, "an incremental sync only lists changes");
});

test("contacts you deleted in Ivri aren't brought back", () => {
  const r = g.apply([], [person("people/h", { name: "Hidden", emails: ["h@example.com"] })], { full: true, hidden: ["people/h"] });
  assert.equal(r.list.length, 0);
});

test("CSV imports and merges keep the Google link and extra fields", () => {
  const list = g.apply([], [person("people/m", { name: "Merge Me", emails: ["m@example.com"], birthday: { year: 1990, month: 12, day: 1 } })]).list;
  const r = c.merge(list, c.fromGoogleCSV("Name,E-mail 1 - Value,Phone 1 - Value\r\nMerge Me,m@example.com,555-010-0177\r\n"));
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].google.rn, "people/m");
  assert.equal(r.list[0].birthday, "1990-12-01");
  assert.deepEqual(r.list[0].phones.map((p) => p.value), ["555-010-0177"]);
  assert.equal("google" in c.makeContact({ name: "Plain" }), false, "contacts without Google fields stay as they were");
});

test("two Google contacts sharing an email don't collide", () => {
  const r = g.apply([], [person("people/d1", { name: "Dup One", emails: ["dup@example.com"] }), person("people/d2", { name: "Dup Two", emails: ["dup@example.com"] })]);
  assert.equal(r.list.length, 2);
  assert.equal(new Set(r.list.map((x) => x.id)).size, 2);
});
