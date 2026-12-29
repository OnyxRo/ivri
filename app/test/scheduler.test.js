// Schedule math (daylight saving, month ends, catch-up after sleep) and the
// scheduler itself (servers held and let go, failure streaks, locks).
// Boston time, so the DST dates below are real ones.
process.env.TZ = "America/New_York";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const S = require("../core/scheduler");
const { tmpdir } = require("./helpers");

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const HOUR = 3600e3;
const fmt = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
const quiet = { info() {}, warn() {}, error() {}, debug() {}, child() { return quiet; } };

test("the time zone took effect", () => {
  // Nov 1 2026 is the fall-back day in Boston: 25 hours long
  assert.equal(local(2026, 11, 2) - local(2026, 11, 1), 25 * HOUR);
});

test("daily: across spring forward the slot stays at 3:00 local, 23 hours later", () => {
  const s = { daily: "03:00" };
  const mar7 = local(2026, 3, 7, 3);
  const next = S.nextSlot(s, mar7);
  assert.equal(fmt(next), "2026-3-8 3:00");
  assert.equal(next - mar7, 23 * HOUR);
  assert.equal(fmt(S.nextSlot(s, next)), "2026-3-9 3:00");
});

test("daily: a time skipped by spring forward runs an hour later that night, then goes back to normal", () => {
  const s = { daily: "02:30" };
  const slot = S.nextSlot(s, local(2026, 3, 7, 12));
  assert.equal(fmt(slot), "2026-3-8 3:30");
  assert.equal(fmt(S.nextSlot(s, slot)), "2026-3-9 2:30");
});

test("daily: in the repeated fall-back hour the job runs once, at the first 1:30", () => {
  const s = { daily: "01:30" };
  const first = S.nextSlot(s, local(2026, 10, 31, 12));
  assert.equal(new Date(first).toISOString(), "2026-11-01T05:30:00.000Z"); // 1:30 EDT
  // An hour later the clock reads 1:30 again (EST); that isn't a new slot
  const second = first + HOUR;
  assert.equal(new Date(second).getHours(), 1);
  const st = { since: local(2026, 10, 1), lastRun: first };
  assert.equal(S.isDue(s, st, second), false);
  assert.equal(fmt(S.nextRun(s, st, second)), "2026-11-2 1:30");
});

test("monthly: a day past the month's end means its last day, leap years included", () => {
  const s = { monthly: { day: 31, at: "07:00" } };
  assert.equal(fmt(S.nextSlot(s, local(2027, 2, 1))), "2027-2-28 7:00");
  assert.equal(fmt(S.nextSlot(s, local(2028, 2, 1))), "2028-2-29 7:00");
  assert.equal(fmt(S.nextSlot(s, local(2026, 4, 15))), "2026-4-30 7:00");
  assert.equal(fmt(S.nextSlot(s, local(2026, 4, 30, 7))), "2026-5-31 7:00");
  const first = { monthly: { day: 1, at: "07:00" } };
  assert.equal(fmt(S.nextSlot(first, local(2026, 12, 15))), "2027-1-1 7:00");
  assert.equal(fmt(S.prevSlot(first, local(2026, 11, 7))), "2026-11-1 7:00");
});

test("weekly and every-N-minutes slots", () => {
  const s = { weekly: { day: 0, at: "09:00" } }; // Sundays
  assert.equal(fmt(S.nextSlot(s, local(2026, 11, 7, 12))), "2026-11-8 9:00");
  assert.equal(fmt(S.prevSlot(s, local(2026, 11, 7, 12))), "2026-11-1 9:00");
  const e = { every: 30 };
  const t = local(2026, 11, 7, 10);
  assert.equal(S.nextRun(e, { lastRun: t }, t + 60e3), t + 30 * 60e3);
  assert.equal(S.isDue(e, { lastRun: t }, t + 31 * 60e3), true);
});

test("catch-up: four nights asleep make one run at wake, not four", () => {
  const s = { daily: "03:00" };
  const st = { since: local(2026, 10, 1), lastRun: local(2026, 11, 3, 3) };
  const wake = local(2026, 11, 7, 9, 15);
  assert.equal(S.isDue(s, st, wake), true);
  assert.equal(fmt(S.nextRun(s, st, wake)), "2026-11-7 3:00"); // owed since this morning
  // Ran at wake: nothing more until tomorrow at 3
  const after = { ...st, lastRun: wake };
  assert.equal(S.isDue(s, after, wake + 60e3), false);
  assert.equal(fmt(S.nextRun(s, after, wake + 60e3)), "2026-11-8 3:00");
});

test("a new job waits for its first real slot", () => {
  const s = { daily: "03:00" };
  const now = local(2026, 11, 7, 14);
  assert.equal(S.isDue(s, { since: now }, now), false);
  assert.equal(fmt(S.nextRun(s, { since: now }, now)), "2026-11-8 3:00");
  // Monthly memo registered on the 7th: next is Dec 1, October isn't owed
  assert.equal(fmt(S.nextRun({ monthly: { day: 1, at: "07:00" } }, { since: now }, now)), "2026-12-1 7:00");
});

test("schedules are checked and described in words", () => {
  assert.throws(() => S.checkSchedule({ daily: "25:00" }), /Bad time/);
  assert.throws(() => S.checkSchedule({ weekly: { day: 7, at: "09:00" } }), /weekly.day/);
  assert.throws(() => S.checkSchedule({ monthly: { day: 0, at: "09:00" } }), /monthly.day/);
  assert.throws(() => S.checkSchedule({ hourly: true }), /daily, weekly, monthly or every/);
  assert.equal(S.describe({ daily: "03:00" }), "Every day at 3:00 AM");
  assert.equal(S.describe({ weekly: { day: 0, at: "21:30" } }), "Sundays at 9:30 PM");
  assert.equal(S.describe({ monthly: { day: 1, at: "07:00" } }), "The 1st of each month at 7:00 AM");
  assert.equal(S.describe({ every: 120 }), "Every 2 hours");
});

// ---------- The scheduler ----------
function fakeServers() {
  const calls = [];
  return {
    calls,
    name: (id) => ({ actual: "Actual" }[id] || id),
    start: async (id, holder) => { calls.push(["start", id, holder]); if (id === "broken") throw new Error("not installed"); return "http://x/"; },
    release: (id, holder) => calls.push(["release", id, holder]),
  };
}

function make(t, extra = {}) {
  const dir = tmpdir(t);
  let clock = extra.start || local(2026, 11, 7, 2, 0);
  const failures = [];
  const servers = fakeServers();
  const sch = S.createScheduler({
    file: path.join(dir, "scheduler.json"), lockDir: path.join(dir, "locks"), log: quiet,
    getServers: () => servers, now: () => clock, onFailure: (f) => failures.push(f), ...extra.opts,
  });
  return { sch, dir, failures, servers, set: (v) => { clock = v; }, now: () => clock };
}

test("a due job runs once with its servers held under its own name, then they're let go", async (t) => {
  const { sch, servers, set } = make(t);
  let runs = 0;
  sch.register("budget", { id: "bank-sync", schedule: { daily: "03:00" }, servers: ["actual"], run: async () => { runs++; return { message: "3 new" }; } });
  assert.deepEqual(await sch.tick(), []); // 2:00, not yet
  set(local(2026, 11, 7, 3, 0, 30));
  const ran = await sch.tick();
  assert.equal(runs, 1);
  assert.equal(ran[0].result, "ok");
  assert.deepEqual(servers.calls, [["start", "actual", "job:budget.bank-sync"], ["release", "actual", "job:budget.bank-sync"]]);
  await sch.tick();
  assert.equal(runs, 1, "not again the same night");
  const v = sch.get("budget.bank-sync");
  assert.equal(v.lastResult, "ok");
  assert.equal(v.lastMessage, "3 new");
  assert.equal(fmt(v.next), "2026-11-8 3:00");
});

test("state is kept on disk: a second scheduler (the next start) sees the last run and catches up once", async (t) => {
  const a = make(t);
  let runs = 0;
  const job = { id: "backup", schedule: { daily: "03:00" }, run: () => { runs++; } };
  a.sch.register("core", job);
  a.set(local(2026, 11, 7, 3, 5));
  await a.sch.tick();
  assert.equal(runs, 1);
  // Ivri closed for three days, opened on the 10th at noon
  const file = path.join(a.dir, "scheduler.json");
  let clock = local(2026, 11, 10, 12);
  const b = S.createScheduler({ file, log: quiet, now: () => clock });
  b.register("core", job);
  await b.tick();
  await b.tick();
  assert.equal(runs, 2);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).jobs["core.backup"].lastRun, local(2026, 11, 10, 12));
});

test("skipped is not a failure, and a precheck skip starts no servers", async (t) => {
  const { sch, servers, failures } = make(t);
  sch.register("budget", { id: "bank-sync", schedule: { daily: "06:30" }, servers: ["actual"], precheck: () => "Teller isn't set up yet", run: () => { throw new Error("should not run"); } });
  sch.register("budget", { id: "memo", schedule: { daily: "06:30" }, run: () => ({ skipped: "No data" }) });
  const a = await sch.run("budget.bank-sync");
  assert.deepEqual([a.result, a.message], ["skipped", "Teller isn't set up yet"]);
  assert.deepEqual(servers.calls, []);
  assert.equal((await sch.run("budget.memo")).result, "skipped");
  assert.equal(failures.length, 0);
});

test("failures notify quietly, the third in a row pops up, and a success resets the streak", async (t) => {
  const { sch, failures } = make(t);
  let fail = true;
  sch.register("beacon", { id: "refresh", label: "Beacon data refresh", schedule: { daily: "03:00" }, run: () => { if (fail) throw new Error("load.py exited with code 1"); } });
  for (let i = 0; i < 3; i++) await sch.run("beacon.refresh");
  assert.deepEqual(failures.map((f) => [f.failStreak, f.popup]), [[1, false], [2, false], [3, true]]);
  assert.equal(failures[0].message, "load.py exited with code 1");
  assert.equal(failures[0].job.label, "Beacon data refresh");
  fail = false;
  await sch.run("beacon.refresh");
  assert.equal(sch.get("beacon.refresh").failStreak, 0);
  fail = true;
  await sch.run("beacon.refresh");
  assert.equal(failures.at(-1).popup, false);
});

test("a server that won't start fails the job and releases what it did start", async (t) => {
  const { sch, servers, failures } = make(t);
  sch.register("x", { id: "two", schedule: { daily: "03:00" }, servers: ["actual", "broken"], run: () => {} });
  const r = await sch.run("x.two");
  assert.equal(r.result, "failed");
  assert.match(r.message, /broken didn't start: not installed/);
  assert.deepEqual(servers.calls.at(-1), ["release", "actual", "job:x.two"]);
  assert.equal(failures.length, 1);
});

test("a job past its timeout fails and its signal is aborted", async (t) => {
  const { sch } = make(t);
  let aborted = false;
  sch.register("x", { id: "slow", schedule: { daily: "03:00" }, timeoutMs: 50, run: ({ signal }) => new Promise((resolve) => { signal.addEventListener("abort", () => { aborted = true; resolve(); }); }) });
  const r = await sch.run("x.slow");
  assert.equal(r.result, "failed");
  assert.match(r.message, /stopped/);
  assert.equal(aborted, true);
});

test("Run now while running joins the same run; turning a job off stops it being due", async (t) => {
  const { sch, set } = make(t);
  let runs = 0, finish;
  sch.register("x", { id: "a", schedule: { daily: "03:00" }, run: () => { runs++; return new Promise((r) => { finish = r; }); } });
  const p1 = sch.run("x.a"), p2 = sch.run("x.a");
  assert.equal(sch.get("x.a").running, true);
  finish();
  await Promise.all([p1, p2]);
  assert.equal(runs, 1);
  sch.setEnabled("x.a", false);
  set(local(2026, 11, 9, 3, 1));
  await sch.tick();
  assert.equal(runs, 1);
  assert.equal(sch.get("x.a").next, null);
  // Back on: no catch-up for the nights it was off
  sch.setEnabled("x.a", true);
  await sch.tick();
  assert.equal(runs, 1);
  assert.equal(fmt(sch.get("x.a").next), "2026-11-10 3:00");
});

test("a built-in job is always on, even if it was turned off before", async (t) => {
  const { sch, set } = make(t);
  let runs = 0;
  const job = { id: "a", schedule: { daily: "03:00" }, builtIn: true, run: () => { runs++; } };
  sch.register("x", job);
  assert.throws(() => sch.setEnabled("x.a", false), /always on/);
  assert.equal(sch.get("x.a").builtIn, true);
  set(local(2026, 11, 9, 3, 1));
  await sch.tick();
  assert.equal(runs, 1);
});

test("a job another copy of Ivri is running is left alone; a stale lock is cleared", async (t) => {
  const { sch, dir, set } = make(t);
  let runs = 0;
  sch.register("x", { id: "a", schedule: { daily: "03:00" }, run: () => { runs++; } });
  set(local(2026, 11, 7, 3, 1));
  fs.mkdirSync(path.join(dir, "locks"), { recursive: true });
  // The test runner's parent process is alive, so this lock is held
  fs.writeFileSync(path.join(dir, "locks", "x.a.lock"), String(process.ppid));
  assert.deepEqual(await sch.tick(), []);
  assert.equal(sch.get("x.a").running, true);
  assert.equal((await sch.run("x.a")).message, "Already running in another copy of Ivri");
  assert.equal(runs, 0);
  // A lock left by a process that's gone
  fs.writeFileSync(path.join(dir, "locks", "x.a.lock"), "999999");
  await sch.tick();
  assert.equal(runs, 1);
  assert.equal(fs.existsSync(path.join(dir, "locks", "x.a.lock")), false, "dropped after the run");
});

test("quitting aborts a running job", async (t) => {
  const { sch } = make(t);
  let aborted = false;
  sch.register("x", { id: "long", schedule: { daily: "03:00" }, run: ({ signal }) => new Promise((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve(); })) });
  const p = sch.run("x.long");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sch.running(), ["x.long"]);
  sch.stop();
  await p;
  assert.equal(aborted, true);
});

test("bad jobs are refused at registration", (t) => {
  const { sch } = make(t);
  assert.throws(() => sch.register("x", { id: "Bad Id", schedule: { daily: "03:00" }, run() {} }), /Bad job id/);
  assert.throws(() => sch.register("x", { id: "a", schedule: { daily: "03:00" } }), /run function/);
  sch.register("x", { id: "a", schedule: { daily: "03:00" }, run() {} });
  assert.throws(() => sch.register("x", { id: "a", schedule: { daily: "03:00" }, run() {} }), /already registered/);
  sch.register("x", { id: "b", schedule: { every: 15 }, important: true, run() {} });
  assert.deepEqual(sch.important().map((j) => j.id), ["x.b"]);
});
