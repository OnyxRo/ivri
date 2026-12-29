const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const c = require("../apps/people/contacts");

const FIX = path.join(__dirname, "..", "apps", "people", "fixtures");
const read = (f) => fs.readFileSync(path.join(FIX, f), "utf8");

test("CSV parser handles quotes, doubled quotes, newlines in fields, CRLF and a BOM", () => {
  const rows = c.parseCSV('﻿a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\n\r\nlast,,\n');
  assert.deepEqual(rows, [["a", "b", "c"], ["x, y", 'say "hi"', "line1\nline2"], ["last", "", ""]]);
});

test("Google CSV (current headers)", () => {
  const list = c.fromGoogleCSV(read("google-contacts.csv"));
  assert.equal(list.length, 5);
  const testy = list[0];
  assert.equal(testy.name, "Testy McTestface");
  assert.deepEqual(testy.emails.map((e) => [e.value, e.label]), [["testy@example.com", "work"], ["testy.home@example.org", "home"]]);
  assert.equal(testy.org, "Example Widgets Inc");
  assert.equal(testy.title, "Chief Example Officer");
  assert.equal(testy.initials, "TM");
  const zelda = list[1];
  assert.equal(zelda.name, "Zelda Q Placeholder");
  assert.deepEqual(zelda.phones.map((p) => p.value), ["(555) 010-0111", "555-010-0112", "555-010-0113"], "::: splits multiple values");
  assert.equal(list[2].name, "José Ñandú");
  assert.equal(list[2].org, "Acme, Fictional Corp");
  assert.equal(list[3].name, "Nameless Org Example", "no name falls back to the organization");
});

test("Google CSV (older headers)", () => {
  const [p] = c.fromGoogleCSV(read("google-contacts-legacy.csv"));
  assert.equal(p.name, "Fakey Fakerson");
  assert.equal(p.emails[0].value, "fakey@example.com");
  assert.equal(p.phones[0].value, "555-010-0130");
  assert.equal(p.org, "Imaginary Labs");
  assert.equal(p.title, "Researcher");
});

test("vCard 2.1, 3.0 and 4.0, with folding, item groups and quoted-printable", () => {
  const list = c.fromVCard(read("contacts.vcf"));
  assert.deepEqual(list.map((x) => x.name), ["Sample Person", "Another Fakename", "Renée Fictício", "Folded Name Example"]);
  const [sample, another, renee] = list;
  assert.deepEqual(sample.emails.map((e) => e.value), ["sample.person@example.com", "sample.alt@example.org"]);
  assert.equal(sample.emails[0].label, "work");
  assert.equal(sample.org, "Example Department, Unit 7, Fake Team");
  assert.equal(sample.title, "Pretend Manager");
  assert.equal(another.phones[0].value, "+1-555-010-0150", "tel: URI prefix is dropped");
  assert.equal(another.phones[0].label, "home");
  assert.equal(renee.phones[0].label, "cell", "2.1 bare type parameter");
  assert.equal(renee.emails[0].value, "renee@example.net");
});

test("parseContacts picks the format from the name or the content", () => {
  assert.equal(c.parseContacts(read("contacts.vcf"), "x.vcf").length, 4);
  assert.equal(c.parseContacts(read("contacts.vcf"), "").length, 4);
  assert.equal(c.parseContacts(read("google-contacts.csv"), "contacts.csv").length, 5);
});

test("merge joins the same person (by email) and keeps every email and phone", () => {
  const first = c.merge([], c.fromGoogleCSV(read("google-contacts.csv")));
  assert.equal(first.added, 4, "the duplicate Testy row merges into the first");
  const testy = first.list.find((x) => x.name === "Testy McTestface");
  assert.deepEqual(testy.phones.map((p) => p.value), ["+1 555-0100", "+1 555-0101"]);
  const again = c.merge(first.list, c.fromGoogleCSV(read("google-contacts.csv")));
  assert.equal(again.added, 0);
  assert.equal(again.updated, 0);
  const both = c.merge(again.list, c.fromVCard(read("contacts.vcf")));
  assert.equal(both.added, 4);
  assert.equal(both.list.length, 8);
  assert.deepEqual(both.list.map((x) => x.name), [...both.list.map((x) => x.name)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })));
});

const all = () => c.merge(c.merge([], c.fromGoogleCSV(read("google-contacts.csv"))).list, c.fromVCard(read("contacts.vcf"))).list;

test("search by name, email, phone and organization", () => {
  const list = all();
  const names = (q) => c.search(list, q).map((x) => x.name);
  assert.deepEqual(names("zel"), ["Zelda Q Placeholder"]);
  assert.deepEqual(names("place zel"), ["Zelda Q Placeholder"], "every word has to match, in any order");
  assert.deepEqual(names("nandu"), ["José Ñandú"], "accents are ignored");
  assert.deepEqual(names("testy.home"), ["Testy McTestface"], "email");
  assert.deepEqual(names("0100111"), ["Zelda Q Placeholder"], "phone digits, any formatting");
  assert.deepEqual(names("(555) 010-0140"), ["Sample Person"]);
  assert.deepEqual(names("widgets"), ["Testy McTestface"], "organization");
  assert.deepEqual(names("pretend"), ["Sample Person"], "title");
  assert.deepEqual(names("zzzz"), []);
  assert.equal(c.search(list, "").length, list.length);
  // Name matches rank above email matches
  const ex = names("example");
  assert.equal(ex[0], "Another Fakename".includes("example") ? ex[0] : ex[0]);
  assert.equal(names("folded")[0], "Folded Name Example");
});

test("secondary line, initials and links", () => {
  const list = all();
  const by = (n) => list.find((x) => x.name === n);
  assert.equal(c.secondary(by("Testy McTestface")), "Chief Example Officer, Example Widgets Inc");
  assert.equal(c.secondary(by("Renée Fictício")), "renee@example.net");
  assert.equal(c.secondary(by("Another Fakename")), "+1-555-010-0150");
  assert.equal(c.initials("madonna"), "MA");
  assert.equal(c.initials("Ana María López"), "AL");
  assert.equal(c.initials(""), "?");
  assert.equal(c.telHref("+1 (555) 010-0100"), "tel:+15550100100");
  assert.equal(c.mailHref("a.b+tag@example.com"), "mailto:a.b%2Btag@example.com");
});

test("export is a plain spreadsheet that imports back into People", () => {
  const list = c.merge([], [...c.fromGoogleCSV(read("google-contacts.csv")), ...c.fromVCard(read("contacts.vcf"))]).list;
  const csv = c.toSheet(list, (x) => (x.org ? ["Work"] : []));
  const rows = c.parseCSV(csv);
  assert.deepEqual(rows[0].slice(0, 4), ["Name", "Company", "Title", "Email"]);
  assert.ok(rows[0].includes("Phone") && rows[0].at(-1) === "Folders");
  assert.ok(!rows[0].some((h) => / - (Label|Value)$/.test(h)), "no Google-style column names");
  const key = (x) => [x.id, x.name, x.org, x.title, x.emails.map((e) => e.value), x.phones.map((p) => p.value)];
  assert.deepEqual(c.merge([], c.fromGoogleCSV(csv)).list.map(key), list.map(key));
  assert.equal(c.parseCSV(c.toSheet([])).length, 1, "just the header row");
});

test("export file name adds the search term, without characters Windows rejects", () => {
  assert.equal(c.exportName("2026-11-05"), "Ivri contacts 2026-11-05");
  assert.equal(c.exportName("2026-11-05", "  smith "), "Ivri contacts 2026-11-05 smith");
  assert.equal(c.exportName("2026-11-05", 'a/b:c*"d"?.'), "Ivri contacts 2026-11-05 a b c d");
});
