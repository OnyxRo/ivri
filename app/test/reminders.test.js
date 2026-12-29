const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const L = require("../apps/notify/lib");
const Inbox = require("../apps/notify/inbox");
const createNotify = require("../apps/notify/service");

const MIN = 60000;
// Sat Nov 7 2026, 1:55 PM local
const NOW = new Date(2026, 10, 7, 13, 55, 0).getTime();
const at = (y, mo, d, h, mi = 0) => new Date(y, mo, d, h, mi, 0, 0).getTime();

const cases = [
  ["call Maria at 3pm", "Call Maria", at(2026, 10, 7, 15)],
  ["call Maria at 3 p.m.", "Call Maria", at(2026, 10, 7, 15)],
  ["Remind me to call Maria at 3pm.", "Call Maria", at(2026, 10, 7, 15)],
  ["tomorrow 9am", "Reminder", at(2026, 10, 8, 9)],
  ["remind me tomorrow at 9:30am to call the clerk", "Call the clerk", at(2026, 10, 8, 9, 30)],
  ["remind me at noon to eat lunch", "Eat lunch", at(2026, 10, 8, 12)],
  ["in an hour stretch", "Stretch", NOW + 60 * MIN],
  ["in half an hour check the oven", "Check the oven", NOW + 30 * MIN],
  ["on Monday at 2pm file the report", "File the report", at(2026, 10, 9, 14)],
  ["next friday pay rent", "Pay rent", at(2026, 10, 13, 9)],
  ["Nov 12 at 10am hearing", "Hearing", at(2026, 10, 12, 10)],
  ["dentist 11/20", "Dentist", at(2026, 10, 20, 9)],
  ["jan 5 renew license", "Renew license", at(2027, 0, 5, 9)],
  ["tonight take out the trash", "Take out the trash", at(2026, 10, 7, 20)],
  ["tomorrow morning gym", "Gym", at(2026, 10, 8, 9)],
  ["this evening read the bill", "Read the bill", at(2026, 10, 7, 18)],
  ["at 3 call mom", "Call mom", at(2026, 10, 7, 15)],
  ["at 1 lunch", "Lunch", at(2026, 10, 8, 13)],
  ["3:30 standup", "Standup", at(2026, 10, 7, 15, 30)],
  ["15:30 standup", "Standup", at(2026, 10, 7, 15, 30)],
  ["in 2 days follow up", "Follow up", at(2026, 10, 9, 9)],
  ["saturday at 8 dinner", "Dinner", at(2026, 10, 7, 20)],
  ["saturday at 9am farmers market", "Farmers market", at(2026, 10, 14, 9)],
  ["tomorrow at 2 call the office", "Call the office", at(2026, 10, 8, 14)],
];

for (const [input, text, when] of cases) {
  test(`reminder: "${input}"`, () => {
    const r = L.parseReminder(input, NOW);
    assert.equal(r.text, text);
    assert.equal(new Date(r.at).toString(), new Date(when).toString());
  });
}

test("words that aren't times stay in the reminder", () => {
  assert.equal(L.parseReminder("read chapter 3", NOW).at, null);
  assert.equal(L.parseReminder("read chapter 3", NOW).text, "Read chapter 3");
  assert.equal(L.parseReminder("mayor's office call", NOW).at, null);
});

function fakeCtx(userData) {
  const data = {}, events = [];
  return {
    data, events, userData,
    store: { read: (k, d) => (k in data ? JSON.parse(JSON.stringify(data[k])) : d), write: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } },
    settings: { get: () => undefined, set() {} },
    emit: (ev, p) => events.push([ev, p]),
    log: { info() {}, warn() {}, debug() {} },
    notify: { set() {}, clear() {} },
    external: { open: async () => {} },
    window: () => ({ isDestroyed: () => false, isVisible: () => true }),
    call: async () => ({}),
  };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ivri-remind-"));

test("other apps add a reminder with remind and hear back when it is", () => {
  let t = NOW;
  const ctx = fakeCtx(tmp());
  const svc = createNotify(ctx, { now: () => t });
  const r = svc.methods.remind("call Maria at 3pm");
  assert.equal(r.text, "Call Maria");
  assert.equal(r.when, "Today at 3:00 PM");
  assert.equal(ctx.data.state.reminders.length, 1);
  assert.throws(() => svc.methods.remind("no time here"), /Add a time/);
  assert.throws(() => svc.methods.remind({ text: "old", at: NOW - 3600000 }), /already passed/);
  const iso = svc.methods.remind({ text: "file it", at: new Date(at(2026, 10, 9, 10)).toISOString() });
  assert.equal(iso.at, at(2026, 10, 9, 10));
  assert.equal(svc.methods.parse("tomorrow 9am").when, "Tomorrow at 9:00 AM");
});

test("reminders survive a restart and a missed one fires saying when it was due", () => {
  let t = NOW;
  const ctx = fakeCtx(tmp());
  createNotify(ctx, { now: () => t }).methods.remind("call Maria at 3pm");
  // Ivri closed (or asleep) until 5 PM; a new copy reads the same store
  t = at(2026, 10, 7, 17);
  const again = createNotify(ctx, { now: () => t });
  again.methods.debugTick();
  const shown = ctx.events.filter(([e]) => e === "show").map(([, n]) => n);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, "Call Maria");
  assert.equal(shown[0].body, "Was due at 3:00 PM");
  assert.equal(ctx.data.state.reminders.length, 0);
});

test("the inbox hands dropped reminders to the service, even overdue ones", () => {
  let t = NOW;
  const ud = tmp();
  const ctx = fakeCtx(ud);
  const svc = createNotify(ctx, { now: () => t });
  const dir = Inbox.dirFor(ud);
  Inbox.drop(dir, { text: "Call Maria", at: at(2026, 10, 7, 15), source: "cli" });
  Inbox.drop(dir, { text: "Was due earlier", at: NOW - 10 * MIN, source: "cli" });
  fs.writeFileSync(path.join(dir, "0-bad.json"), "{nope");
  assert.equal(svc.methods.checkInbox(), 2);
  assert.deepEqual(fs.readdirSync(dir), []);
  // The overdue one fired straight away; the other waits for 3 PM
  assert.equal(ctx.data.state.reminders.length, 1);
  assert.equal(ctx.data.state.reminders[0].source, "cli");
  assert.ok(ctx.events.some(([e, n]) => e === "show" && n.title === "Was due earlier"));
});

test("remind.js drops a reminder in the inbox of IVRI_USER_DATA", () => {
  const ud = tmp();
  const script = path.join(__dirname, "..", "scripts", "remind.js");
  const env = { ...process.env, IVRI_USER_DATA: ud };
  const out = execFileSync(process.execPath, [script, "call", "Maria", "in", "20", "min"], { env, encoding: "utf8" });
  // Within 20 minutes of midnight the reminder lands tomorrow
  assert.match(out, /^Reminder set: Call Maria, (Today|Tomorrow) at/);
  const { items } = Inbox.drain(Inbox.dirFor(ud));
  assert.equal(items.length, 1);
  assert.equal(items[0].text, "Call Maria");
  assert.ok(Math.abs(items[0].at - (Date.now() + 20 * MIN)) < 10000);
  const check = execFileSync(process.execPath, [script, "--check", "pay rent in 2 hours"], { env, encoding: "utf8" });
  assert.match(check, /^Pay rent: /);
  assert.deepEqual(fs.readdirSync(Inbox.dirFor(ud)), []);
  assert.throws(() => execFileSync(process.execPath, [script, "no time at all"], { env, stdio: "pipe" }));
});
