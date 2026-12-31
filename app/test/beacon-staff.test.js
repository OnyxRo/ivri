// Beacon: staff and committee emails, committee matching, hearing calendar
// links, .ics files and testimony, cluster names, the District map's Focus
// score and the election note on member pages.
const test = require("node:test");
const assert = require("node:assert/strict");

const E = require("../apps/beacon/emails");
const { committeeStaff, committeeScore } = require("../apps/beacon/staff");
const H = require("../apps/beacon/hearing-tools");
const { nameClusters } = require("../apps/beacon/network");
const D = require("../apps/beacon/public/tabs/districts.queries");

test("standard Legislature emails: first.last, initials, hyphens, apostrophes, suffixes", () => {
  assert.equal(E.standardEmail("Karen", "Rooney", "House"), "Karen.Rooney@mahouse.gov");
  assert.equal(E.standardEmail("Juliette", "Vertare", "Senate"), "Juliette.Vertare@masenate.gov");
  assert.equal(E.standardEmail("Andrew J.", "Synnott", "House"), "Andrew.Synnott@mahouse.gov", "middle initial dropped");
  assert.equal(E.standardEmail("J. Michael", "Smith", "House"), "Michael.Smith@mahouse.gov", "leading initial skipped");
  assert.equal(E.standardEmail("Matthew Reese Mobley", "Marcil", "House"), "Matthew.Marcil@mahouse.gov", "middle names dropped");
  assert.equal(E.standardEmail("Erin", "O'Connor", "House"), "Erin.OConnor@mahouse.gov", "apostrophe dropped");
  assert.equal(E.standardEmail("Tricia", "Farley-Bouvier", "House"), "Tricia.Farley-Bouvier@mahouse.gov", "hyphen kept");
  assert.equal(E.standardEmail("Donald III", "Weisse", "House"), "Donald.Weisse@mahouse.gov", "suffix in the first name");
  assert.equal(E.standardEmail("Bruce Samuel", "Adams Jr.", "Senate"), "Bruce.Adams@masenate.gov", "suffix in the last name");
  assert.equal(E.standardEmail("Elizabeth Ann", "Donovan Noonan", "House"), "Elizabeth.DonovanNoonan@mahouse.gov", "two-word last name joined");
  assert.equal(E.standardEmail("Laura Elena", "Gómez Arango", "House"), "Laura.GomezArango@mahouse.gov", "accents dropped");
  assert.equal(E.standardEmail("", "Nobody", "House"), null);
});

test("staff chamber: member offices by chamber, joint committees by payroll or the other office", () => {
  assert.equal(E.staffChamber({ chamber: "Senate" }), "Senate");
  assert.equal(E.staffChamber({ chamber: "Joint", payroll_chamber: "Senate" }), "Senate");
  assert.equal(E.staffChamber({ chamber: "Joint", payroll_chamber: "Joint", also_office: "State Sen. Jason Lewis (D-MA)" }), "Senate");
  assert.equal(E.staffChamber({ chamber: "Joint", also_office: "State Rep. Mike Finn (D-MA)" }), "House");
  assert.equal(E.staffChamber({ chamber: "Joint" }), "House");
});

test("a People contact with a Legislature address wins over the standard format", () => {
  const idx = E.contactIndex([
    { name: "Kaitlin McKenzie", email: "kaitlin.mckenzie@mahouse.gov" },
    { name: "kate.lipper-garabedian@mahouse.gov", email: "kate.lipper-garabedian@mahouse.gov" },
    { name: "Natalie - Rep. Higgins", email: "Natalie.Higgins@mahouse.gov" },
    { name: "Tim Sheridan", email: "tsheridan@gmail.com" }, // not a Legislature address: ignored
    { name: "Doug Botelho", email: "doug.botelho@mahouse.gov" },
  ]);
  assert.deepEqual(E.emailFor({ first: "Kaitlin Mary", last: "McKenzie", chamber: "House" }, idx), { email: "kaitlin.mckenzie@mahouse.gov", source: "contacts" });
  assert.deepEqual(E.emailFor({ first: "Kate", last: "Lipper-Garabedian", chamber: "House" }, idx), { email: "kate.lipper-garabedian@mahouse.gov", source: "contacts" }, "name read from the address");
  assert.equal(E.emailFor({ first: "Natalie", last: "Higgins", chamber: "House" }, idx).source, "contacts", "titles in the contact name ignored");
  assert.deepEqual(E.emailFor({ first: "Douglas", last: "Botelho", chamber: "House" }, idx), { email: "doug.botelho@mahouse.gov", source: "contacts" }, "nickname");
  assert.deepEqual(E.emailFor({ first: "Tim", last: "Sheridan", chamber: "House" }, idx), { email: "Tim.Sheridan@mahouse.gov", source: "standard" });
  const r = E.addEmails({ office: { staff: [{ name: "Jo Doe", first: "Jo", last: "Doe", chamber: "Senate" }] } }, idx);
  assert.equal(r.office.staff[0].email, "Jo.Doe@masenate.gov");
  assert.equal(r.office.staff[0].emailSource, "standard");
  assert.equal(E.mailtoAll(["a@x.gov", "", "b@x.gov", "a@x.gov"], "Hi there"), "mailto:a@x.gov,b@x.gov?subject=Hi%20there");
});

test("committees match the directory's office names by subject words and chamber", () => {
  const joint = { full_name: "Joint Committee on Racial Equity, Civil Rights, and Inclusion", branch: "Joint" };
  assert.equal(committeeScore(joint, "Joint Racial Equity, Civil Rights and Inclusion Committee"), 1);
  assert.equal(committeeScore({ full_name: "House Committee on Ways and Means", branch: "House of Representatives" }, "Senate Ways and Means Committee"), 0, "other chamber");
  assert.equal(committeeScore({ full_name: "House Committee on Ways and Means", branch: "House of Representatives" }, "House Ways and Means Committee"), 1);
  assert.ok(committeeScore({ full_name: "Joint Committee on Public Health", branch: "Joint" }, "Joint Public Safety and Homeland Security Committee") < 0.75);
  const rows = [
    { name: "Rooney, Karen", first_name: "Karen", last_name: "Rooney", title: "Research Director", office: "Joint Election Laws Committee", office_kind: "committee", chamber: "Joint", payroll_chamber: "House" },
    { name: "Walsh, Erin", first_name: "Erin", last_name: "Walsh", title: "Chief of Staff", office: "Joint Election Laws Committee", office_kind: "committee", chamber: "Joint", also_office: "State Sen. John Keenan (D-MA)" },
    { name: "Fay, Mo", first_name: "Mo", last_name: "Fay", title: "Aide", office: "Rep. Dan Hunt", office_kind: "member office", chamber: "House", legislator: "Dan Hunt" },
  ];
  const r = committeeStaff({ full_name: "Joint Committee on Election Laws", branch: "Joint" }, rows);
  assert.equal(r.office, "Joint Election Laws Committee");
  assert.deepEqual(r.staff.map((s) => [s.name, s.chamber]), [["Erin Walsh", "Senate"], ["Karen Rooney", "House"]], "chief of staff first; each on their own mail system");
  assert.equal(committeeStaff({ full_name: "Joint Committee on Revenue", branch: "Joint" }, rows), null);
});

const hearing = {
  hearing: { event_id: 5806, name: "Joint Committee on Election Laws", event_date: "2026-11-24T13:00:00", start_time: "2026-11-24T13:00:00",
    location: "A-1", address: "24 Beacon Street, Boston", url: "https://malegislature.gov/Events/Hearings/Detail/5806", description: "Late files" },
  committee: { code: "J15", full_name: "Joint Committee on Election Laws" },
  bills: [{ number: "H5674", title: "An Act providing for recall elections in the town of Arlington" }],
};

test("Google Calendar link: State House time with its zone, bills, room and hearing link", () => {
  const u = new URL(H.googleCalendarUrl(hearing));
  assert.equal(u.origin + u.pathname, "https://calendar.google.com/calendar/render");
  assert.equal(u.searchParams.get("action"), "TEMPLATE");
  assert.equal(u.searchParams.get("dates"), "20261124T130000/20261124T150000");
  assert.equal(u.searchParams.get("ctz"), "America/New_York");
  assert.equal(u.searchParams.get("text"), "Hearing: Joint Committee on Election Laws (H.5674)");
  assert.match(u.searchParams.get("details"), /H\.5674: An Act providing for recall elections/);
  assert.match(u.searchParams.get("details"), /Hearing page: https:\/\/malegislature\.gov\/Events\/Hearings\/Detail\/5806/);
  assert.equal(u.searchParams.get("location"), "Room A-1, State House, 24 Beacon St, Boston, MA 02133");
  assert.equal(H.googleCalendarUrl({ hearing: {} }), null);
});

test(".ics: UTC times across daylight saving, escaped text, folded lines", () => {
  assert.equal(H.zonedToUtc("2026-11-24T13:00:00").toISOString(), "2026-11-24T18:00:00.000Z", "EST");
  assert.equal(H.zonedToUtc("2026-07-01T10:00:00").toISOString(), "2026-07-01T14:00:00.000Z", "EDT");
  const ics = H.icsText(hearing, new Date("2026-11-09T16:00:00Z"));
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /\r\nDTSTART:20261124T180000Z\r\nDTEND:20261124T200000Z\r\n/);
  assert.match(ics, /\r\nUID:hearing-5806@beacon\.ivri\r\n/);
  assert.match(ics, /\r\nLOCATION:Room A-1\\, State House\\, 24 Beacon St\\, Boston\\, MA 02133\r\n/);
  for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75, `line too long: ${line}`);
  assert.match(ics.replace(/\r\n /g, ""), /DESCRIPTION:Late files\\n\\nCommittee: Joint Committee on Election Laws/);
  const allDay = H.icsText({ hearing: { event_id: 1, event_date: "2026-12-31" }, bills: [] });
  assert.match(allDay, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101/);
});

test("testimony: emails from the notice, online form, and a ready mailto", () => {
  const page = `<p>Written testimony may be submitted to the Joint Committee on Election Laws at 24 Beacon Street, Room 445, Boston, MA 02133, or by e-mail to <a href="mailto:Juliette.Vertare@masenate.gov">Juliette.Vertare@masenate.gov</a> and Karen.Rooney@mahouse.gov.</p>
    <p>Questions regarding this process may be directed to Geoff.Richelew@mahouse.gov.</p>
    <p>Testimony should be addressed to House Chair Rep. Jack Lewis and Senate Chair Sen. Becca Rausch, and may be submitted via email to muni.committee@malegislature.gov or by mail.</p>
    <p>Online Testimony will be accepted until Friday, December 04 at 6:00 PM . To submit testimony online you need an account. If you already have an account <a>submit testimony online</a> .</p>`;
  const t = H.testimonyInfo(page);
  assert.deepEqual(t.emails, ["Juliette.Vertare@masenate.gov", "Karen.Rooney@mahouse.gov", "muni.committee@malegislature.gov"], "the questions contact left out");
  assert.equal(t.online, true);
  assert.equal(t.onlineUntil, "Friday, December 04 at 6:00 PM");
  assert.deepEqual(H.testimonyInfo("<p>No hearing notice</p>"), { emails: [], online: false, onlineUntil: null });
  const m = H.testimonyMailto(hearing, t.emails.slice(0, 2));
  assert.match(m, /^mailto:Juliette\.Vertare@masenate\.gov,Karen\.Rooney@mahouse\.gov\?subject=/);
  const subject = decodeURIComponent(/subject=([^&]*)/.exec(m)[1]);
  assert.equal(subject, "Testimony on H.5674: Joint Committee on Election Laws hearing, Nov 24, 2026");
  assert.match(decodeURIComponent(/body=(.*)$/.exec(m)[1]), /Bill number\(s\): H\.5674\r\nName:\r\nMailing address:/);
  assert.equal(H.testimonyMailto(hearing, []), null);
});

test("clusters are named for their policy focus, never a person", () => {
  const cs = nameClusters([
    { id: 0, issues: ["Housing", "Tenants"], committee: null },
    { id: 1, issues: [], committee: "Municipalities and Regional Government" },
    { id: 2, issues: [], committee: null, lead: "Bill Driscoll" },
    { id: 3, issues: ["ICE"], committee: null },
    { id: 4, issues: [], committee: "Cannabis Policy" },
    { id: 5, issues: ["Housing", "Tenants"] },
  ]);
  assert.deepEqual(cs.map((c) => c.title), [
    "Housing and tenants policy cluster", "Municipalities and regional government policy cluster", "Policy cluster 3",
    "ICE policy cluster", "Cannabis policy cluster", "Housing and tenants policy cluster 2",
  ]);
  assert.deepEqual(cs.map((c) => c.theme), ["issues", "committee", null, "issues", "committee", "issues"]);
});

test("Focus: a focused filer outranks a heavy cosponsor, and tiny records don't spike", () => {
  // Weighted with filed 1, cosponsored 0.2. Heavy cosponsor: 20 filed and 400
  // cosponsored (weighted 100), 2 filed and 80 cosponsored on the term (18).
  // Focused filer: 30 filed and 20 cosponsored (34), 15 filed on the term.
  const totals = new Map([["heavy", 100], ["focused", 34], ["tiny", 1]]);
  const matches = new Map([["heavy", [18]], ["focused", [15]], ["tiny", [1]]]);
  for (let i = 0; i < 10; i++) { totals.set("m" + i, 40); matches.set("m" + i, [4]); }
  const F = D.focusScores(matches, totals, 1);
  assert.equal(F.a, 40, "prior strength is the median weighted total");
  const p = (18 + 15 + 1 + 40) / (100 + 34 + 1 + 400);
  assert.ok(Math.abs(F.p[0] - p) < 1e-9);
  const heavy = F.focus.get("heavy")[0], focused = F.focus.get("focused")[0], typical = F.focus.get("m0")[0], tiny = F.focus.get("tiny")[0];
  assert.ok(focused > heavy, `focused ${focused} > heavy ${heavy}`);
  assert.ok(focused > 1.8, "about twice the average");
  assert.ok(heavy < 1.5, "the heavy cosponsor is only a little above average");
  assert.ok(typical < 1, "a typical member sits under the average here");
  assert.ok(tiny < 1.5, `one bill out of one doesn't make 7x (${tiny})`);
  assert.equal(D.focusScores(new Map([["x", [0]]]), new Map([["x", 10]]), 1).focus.get("x")[0], null, "no matches anywhere gives no score");
});

test("member pages: the latest state election and whether the seat changes hands", () => {
  assert.deepEqual(D.lastStateElection(new Date("2026-11-09T12:00:00Z")), { year: 2026, date: "2026-11-03" });
  assert.deepEqual(D.lastStateElection(new Date("2026-10-01T12:00:00Z")), { year: 2024, date: "2024-11-05" });
  assert.deepEqual(D.lastStateElection(new Date("2027-03-01T12:00:00Z")), { year: 2026, date: "2026-11-03" });
  const el = { year: 2026, date: "2026-11-03" };
  assert.equal(D.seatChange(null, "Kelly A. Dooner", el), null, "no results yet");
  assert.equal(D.seatChange({ name: "Kelly Dooner", party: "Republican", pct: 55 }, "Kelly A. Dooner", el).changes, false);
  const c = D.seatChange({ name: "Pat Newcomer", party: "Democratic", pct: 51.2 }, "Kelly A. Dooner", el);
  assert.equal(c.changes, true);
  assert.equal(c.takesOffice, "January 2027");
  assert.equal(c.winner, "Pat Newcomer");
});
