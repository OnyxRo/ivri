const test = require("node:test");
const assert = require("node:assert");
const L = require("../apps/notify/lib");
const createNotify = require("../apps/notify/service");

const MIN = 60000;
// Sat Nov 7 2026, 1:55 PM local
const NOW = new Date(2026, 10, 7, 13, 55, 0).getTime();

function fakeCtx({ events = [], card = { state: "no-password" }, settings = {}, visible = true } = {}) {
  const data = {}, calls = [], events_ = [], opened = [], dots = [];
  const values = { ...settings };
  return {
    data, calls, events: events_, opened, dots,
    store: { read: (k, d) => (k in data ? JSON.parse(JSON.stringify(data[k])) : d), write: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } },
    settings: { get: (k) => values[k], set: (k, v) => { values[k] = v; } },
    emit: (ev, p) => events_.push([ev, p]),
    log: { info() {}, warn() {}, debug() {} },
    notify: { set: (r) => dots.push(["set", r]), clear: () => dots.push(["clear"]) },
    external: { open: async (u) => opened.push(u) },
    window: () => ({ isDestroyed: () => false, isVisible: () => visible }),
    call: async (app, method, ...args) => {
      calls.push([app, method, ...args]);
      if (app === "google" && method === "upcoming") return { connected: true, events };
      if (app === "budget" && method === "card") return card;
      return true;
    },
  };
}

test("reminders read a time from what you type", () => {
  const a = L.parseReminder("call Ana in 20 min", NOW);
  assert.equal(a.text, "Call Ana");
  assert.equal(a.at, NOW + 20 * MIN);
  const b = L.parseReminder("remind me to send the draft at 3pm", NOW);
  assert.equal(b.text, "Send the draft");
  assert.equal(new Date(b.at).getHours(), 15);
  assert.equal(new Date(b.at).getDate(), 7);
  // A time already past today means tomorrow
  const c = L.parseReminder("water plants at 9am", NOW);
  assert.equal(new Date(c.at).getDate(), 8);
  const d = L.parseReminder("tomorrow call the district office", NOW);
  assert.equal(new Date(d.at).getHours(), 9);
  assert.equal(d.text, "Call the district office");
  assert.equal(L.parseReminder("just text", NOW).at, null);
  assert.throws(() => L.parseReminder("   ", NOW), /Type something/);
});

test("only timed events with a video link become calls", () => {
  const start = new Date(NOW + 5 * MIN).toISOString();
  const notes = L.meetingNotes([
    { id: "a", title: "Budget prep", start, end: start, meet: "https://meet.google.com/abc", meetKind: "Google Meet" },
    { id: "b", title: "Lunch", start, end: start, meet: "" },
    { id: "c", title: "Holiday", start, end: start, allDay: true, meet: "https://zoom.us/j/1" },
  ], { lead: 5 });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].fireAt, NOW);
  assert.equal(notes[0].body, "Google Meet");
  assert.equal(L.dueMeetings(notes, NOW - MIN).length, 0);
  assert.equal(L.dueMeetings(notes, NOW).length, 1);
  assert.equal(L.dueMeetings(notes, NOW, { [notes[0].key]: 1 }).length, 0);
  // Long started: too late to ask
  assert.equal(L.dueMeetings(notes, NOW + 7 * MIN).length, 0);
});

test("renewals within the window get a plain title", () => {
  const n = L.renewalNotes([
    { payee: "p1", name: "Spotify", amount: 1199, next: "2026-11-09", inDays: 2 },
    { payee: "p2", name: "Adobe", amount: 5999, next: "2026-11-21", inDays: 14 },
  ], { today: "2026-11-07", days: 2 });
  assert.equal(n.length, 1);
  assert.equal(n[0].title, "Spotify renews Monday");
  assert.match(n[0].body, /^\$11\.99 on Nov 9$/);
  assert.equal(L.dayWord("2026-11-08", "2026-11-07"), "tomorrow");
});

test("a call fires once, toasts, and Join opens the link", async () => {
  const start = new Date(NOW + 4 * MIN).toISOString();
  const ctx = fakeCtx({ events: [{ id: "m1", title: "Budget prep", start, end: start, meet: "https://meet.google.com/x" }] });
  const svc = createNotify(ctx, { now: () => NOW });
  await svc.methods.debugRefresh();
  svc.methods.debugTick();
  svc.methods.debugTick();
  const shows = ctx.events.filter(([e]) => e === "show");
  assert.equal(shows.length, 1);
  assert.equal(shows[0][1].kind, "meeting");
  assert.deepEqual(shows[0][1].acts[0], ["join", "Join"]);
  assert.equal(ctx.dots[0][0], "set");
  const v = await svc.methods.act(shows[0][1].id, "join");
  assert.deepEqual(ctx.opened, ["https://meet.google.com/x"]);
  assert.equal(v.waiting.length, 0);
  assert.match(v.history[0].outcome, /Joined/);
  assert.deepEqual(ctx.dots.at(-1), ["clear"]);
});

test("reminders fire at their time and snooze puts them back", async () => {
  let t = NOW;
  const ctx = fakeCtx();
  const svc = createNotify(ctx, { now: () => t });
  svc.methods.addReminder("Call the district office", NOW + 5 * MIN);
  assert.equal(svc.methods.state().upcoming.length, 1);
  svc.methods.debugTick();
  assert.equal(ctx.events.filter(([e]) => e === "show").length, 0);
  t = NOW + 5 * MIN;
  svc.methods.debugTick();
  const shown = ctx.events.filter(([e]) => e === "show");
  assert.equal(shown.length, 1);
  const v = await svc.methods.act(shown[0][1].id, "snooze", 10);
  assert.equal(v.upcoming.length, 1);
  assert.equal(v.upcoming[0].title, "Call the district office");
  t += 10 * MIN;
  svc.methods.debugTick();
  assert.equal(ctx.events.filter(([e]) => e === "show").length, 2);
  assert.throws(() => svc.methods.addReminder("no time here"), /Add a time/);
});

test("quiet lets only calls pop up; a hidden overlay doesn't get a toast event", () => {
  const ctx = fakeCtx({ settings: { "apps.notify.quiet": true } });
  const svc = createNotify(ctx, { now: () => NOW });
  svc.methods.test("reminder");
  svc.methods.test("meeting");
  const shows = ctx.events.filter(([e]) => e === "show").map(([, n]) => n.kind);
  assert.deepEqual(shows, ["meeting"]);
  assert.equal(svc.methods.state().waiting.length, 2);
  const hidden = fakeCtx({ visible: false });
  createNotify(hidden, { now: () => NOW }).methods.test("reminder");
  assert.equal(hidden.events.filter(([e]) => e === "show").length, 0);
});

test("a fullscreen app on the main screen: nothing pops, the note waits in the tab", () => {
  const ctx = fakeCtx();
  const handlers = {};
  ctx.on = (name, fn) => { handlers[name] = fn; };
  const svc = createNotify(ctx, { now: () => NOW });
  handlers["core:fullscreen"]({ main: true });
  svc.methods.test("meeting");
  assert.equal(ctx.events.filter(([e]) => e === "show").length, 0);
  assert.equal(svc.methods.state().waiting.length, 1);
  assert.ok(ctx.dots.some(([op]) => op === "set"));
  // Back from fullscreen, the next one pops again
  handlers["core:fullscreen"]({ main: false });
  svc.methods.test("reminder");
  assert.equal(ctx.events.filter(([e]) => e === "show").length, 1);
});

test("renewals are checked once a day after 9 AM, with an hour between failed tries", async () => {
  let t = new Date(2026, 10, 7, 8, 0).getTime();
  const ctx = fakeCtx({ card: { state: "no-password" } });
  const svc = createNotify(ctx, { now: () => t });
  svc.methods.debugTick(); await new Promise((r) => setImmediate(r));
  assert.equal(ctx.calls.filter(([a]) => a === "budget").length, 0);
  t = new Date(2026, 10, 7, 9, 5).getTime();
  svc.methods.debugTick(); await new Promise((r) => setTimeout(r, 5));
  svc.methods.debugTick(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(ctx.calls.filter(([a]) => a === "budget").length, 1);

  const ok = fakeCtx({ card: { state: "ok", renewals: [{ payee: "p1", name: "Spotify", amount: 1199, next: "2026-11-08", inDays: 1 }] } });
  const svc2 = createNotify(ok, { now: () => t });
  svc2.methods.debugTick(); await new Promise((r) => setTimeout(r, 5));
  svc2.methods.debugTick(); await new Promise((r) => setTimeout(r, 5));
  const shows = ok.events.filter(([e]) => e === "show");
  assert.equal(shows.length, 1);
  assert.equal(shows[0][1].title, "Spotify renews tomorrow");
});

test("opening the tab marks everything seen", () => {
  const ctx = fakeCtx();
  const svc = createNotify(ctx, { now: () => NOW });
  svc.methods.test("renewal");
  assert.equal(svc.methods.state().waiting[0].seen, false);
  assert.equal(svc.methods.seen().waiting[0].seen, true);
});
