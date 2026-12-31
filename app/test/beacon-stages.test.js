const test = require("node:test");
const assert = require("node:assert");
const { timeline, parseLongDate } = require("../apps/beacon/stages");

const A = (list) => list.map(([date, branch, action], i) => ({ seq: i + 1, date, branch, action }));
const TODAY = "2026-11-05";

test("a signed bill has every step done and is law", () => {
  const t = timeline({ id: "H3444", bill_number: "H3444" }, A([
    ["2025-02-27T10:38:52", "House", "Referred to the committee on Environment and Natural Resources"],
    ["2025-02-27T10:38:52", "Senate", "Senate concurred"],
    ["2025-04-23T09:51:17", "Joint", "Hearing scheduled for 05/06/2025 from 01:00 PM-05:00 PM in A-1"],
    ["2025-07-10T14:35:32", "House", "Bill reported favorably by committee and referred to the committee on House Steering, Policy and Scheduling"],
    ["2025-07-31T00:00:00", "House", "Read third and passed to be engrossed"],
    ["2025-10-20T12:34:43", "Senate", "Read second, amended, ordered to a third reading, read third and passed to be engrossed"],
    ["2025-11-10T00:00:00", "House", "Enacted"],
    ["2025-11-10T11:18:34", "Senate", "Enacted and laid before the Governor"],
    ["2025-11-19T13:23:00", "Executive", "Signed by the Governor, Chapter 62 of the Acts of 2025"],
  ]), [], TODAY);
  assert.equal(t.stage, "law");
  assert.ok(t.steps.every((s) => s.state === "done"));
  assert.equal(t.steps[2].date, "2025-05-06");
  assert.equal(t.steps[7].note, "Chapter 62 of the Acts of 2025");
  assert.equal(t.next, null);
});

test("a bill in committee with a reporting deadline points at the report", () => {
  const t = timeline({ id: "S100", bill_number: "S100" }, A([
    ["2025-02-27", "Senate", "Referred to the committee on Public Health"],
    ["2025-05-01", "Joint", "Hearing scheduled for 06/03/2025 from 01:00 PM-05:00 PM in A-1"],
    ["2025-11-20", "Joint", "Reporting date extended to Wednesday, March 18, 2026"],
  ]), [], TODAY);
  assert.equal(t.origin, "Senate");
  assert.equal(t.stage, "hearing");
  const next = t.steps.find((s) => s.state === "next");
  assert.equal(next.id, "reported");
  assert.equal(t.next.date, "2026-03-18");
  assert.equal(t.steps.find((s) => s.id === "first").label, "Passes Senate");
});

test("a future hearing is the next step, not a done one", () => {
  const t = timeline({ id: "H1", bill_number: "H1" }, A([
    ["2026-10-01", "House", "Referred to the committee on Housing"],
    ["2026-10-20", "Joint", "Hearing scheduled for 12/02/2026 from 10:00 AM-01:00 PM in B-1"],
  ]), [], TODAY);
  assert.equal(t.steps[2].state, "next");
  assert.equal(t.next.date, "2026-12-02");
});

test("study orders and new drafts stop the timeline", () => {
  const study = timeline({ id: "H2", bill_number: "H2" }, A([
    ["2025-02-01", "House", "Referred to the committee on Revenue"],
    ["2026-02-01", "House", "Accompanied a study order, see H5281 (under House Rule 27)"],
  ]), [], TODAY);
  assert.equal(study.stage, "study");
  assert.ok(study.steps.slice(2).every((s) => s.state === "off"));
  const draft = timeline({ id: "S3", bill_number: "S3" }, A([
    ["2025-02-01", "Senate", "Referred to the committee on Housing"],
    ["2026-01-10", "Senate", "Accompanied a new draft, see S2500"],
  ]), [], TODAY);
  assert.equal(draft.stage, "draft");
  assert.equal(draft.stop.ref, "S2500");
});

test("concurring in a referral does not count as passing", () => {
  const t = timeline({ id: "H9", bill_number: "H9" }, A([
    ["2025-02-01", "House", "Referred to the committee on Education"],
    ["2025-02-01", "Senate", "Senate concurred"],
  ]), [], TODAY);
  assert.equal(t.stage, "committee");
  assert.equal(t.steps[4].state, "todo");
});

test("laid before the governor gives a 10 day deadline", () => {
  const t = timeline({ id: "H8", bill_number: "H8" }, A([
    ["2026-07-01", "House", "Read third and passed to be engrossed"],
    ["2026-07-10", "Senate", "Passed to be engrossed"],
    ["2026-07-20", "House", "Enacted"],
    ["2026-07-21", "Senate", "Enacted and laid before the Governor"],
  ]), [], TODAY);
  assert.equal(t.stage, "enacted");
  assert.equal(t.next.date, "2026-07-31");
  assert.ok(t.steps[1].implied);
});

test("a reprint under a new number by the bill's own branch replaces it", () => {
  const t = timeline({ id: "S2538", bill_number: "S2538" }, A([
    ["2025-07-10", "Senate", "Reported from the committee on Senate Ways and Means"],
    ["2025-07-17", "Senate", "Read third (title changed)"],
    ["2025-07-17", "Senate", "Reprinted, as amended, see S2543"],
  ]), [], TODAY);
  assert.equal(t.stage, "draft");
  assert.equal(t.stop.ref, "S2543");
  assert.equal(t.next, null);
  const p = timeline({ id: "H57", bill_number: "H57" }, A([
    ["2025-01-30", "House", "Published as amended, see H58"],
  ]), [], TODAY);
  assert.equal(p.stage, "draft");
  assert.equal(p.stop.ref, "H58");
});

test("the other branch reprinting its amended version doesn't end the bill", () => {
  const t = timeline({ id: "H4010", bill_number: "H4010" }, A([
    ["2025-04-09", "House", "Passed to be engrossed"],
    ["2025-05-22", "Senate", "Passed to be engrossed"],
    ["2025-05-22", "Senate", "Reprinted as amended, see S2510"],
  ]), [], TODAY);
  assert.equal(t.stage, "second");
  assert.equal(t.stop, null);
});

test("long dates parse", () => {
  assert.equal(parseLongDate("Wednesday, December 31, 2025"), "2025-12-31");
});
