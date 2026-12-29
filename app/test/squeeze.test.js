const test = require("node:test");
const assert = require("node:assert");
const { stripFor, createSqueezer, LEAD } = require("../core/squeeze");

const settings = (v) => (k) => v[k];
const on = settings({ "ask.dock": true, "overlay.squeeze": true });
const ask = { id: "chat", panel: { width: 360, dock: 0.2 } };
const people = { id: "people", panel: { width: 320 } };

test("squeeze: a panel reserves the capsule column plus its width", () => {
  assert.equal(stripFor(people, on, 1500), 320 + LEAD);
  assert.equal(stripFor({ id: "x", panel: {} }, on, 1500), 320 + LEAD);
  assert.equal(stripFor({ id: "x", panel: { width: 280, squeeze: false } }, on, 1500), 0);
  assert.equal(stripFor({ id: "x" }, on, 1500), 0);
  assert.equal(stripFor(null, on, 1500), 0);
});

test("squeeze: Ask takes its share of the screen and follows ask.dock only", () => {
  assert.equal(stripFor(ask, on, 1500), 300 + LEAD);
  assert.equal(stripFor(ask, settings({ "ask.dock": true, "overlay.squeeze": false }), 1500), 300 + LEAD);
  assert.equal(stripFor(ask, settings({ "ask.dock": false, "overlay.squeeze": true }), 1500), 0);
  assert.equal(stripFor(people, settings({ "ask.dock": true, "overlay.squeeze": false }), 1500), 0);
});

// Timers the test runs by hand
function clock() {
  let n = 0;
  const due = new Map();
  return {
    setTimer: (fn, ms) => { const id = ++n; due.set(id, { fn, ms }); return id; },
    clearTimer: (id) => { due.delete(id); },
    run() { const all = [...due.values()]; due.clear(); all.forEach((t) => t.fn()); },
    delays: () => [...due.values()].map((t) => t.ms),
  };
}
function setup() {
  const c = clock(), applied = [];
  const sq = createSqueezer({ apply: (t, o) => applied.push(t ? [t.id, t.width, o.animate] : ["off", o.animate]), openDelay: 150, closeDelay: 250, ...c });
  return { c, applied, sq };
}
const W = {};
const tgt = (id, width, win = W) => ({ win, id, width });

test("squeeze: opening docks after a short wait, closing undocks after a longer one", () => {
  const { c, applied, sq } = setup();
  sq.want(tgt("people", 380));
  assert.deepEqual(applied, []);
  assert.deepEqual(c.delays(), [150]);
  c.run();
  assert.deepEqual(applied, [["people", 380, true]]);
  sq.want(null);
  assert.deepEqual(c.delays(), [250]);
  c.run();
  assert.deepEqual(applied.at(-1), ["off", true]);
});

test("squeeze: a quick open and close never moves the windows", () => {
  const { c, applied, sq } = setup();
  sq.want(tgt("people", 380));
  sq.want(null);
  c.run();
  assert.deepEqual(applied, []);
  assert.equal(sq.pending(), false);
});

test("squeeze: one panel replacing another resizes the strip without undocking", () => {
  const { c, applied, sq } = setup();
  sq.want(tgt("people", 380)); c.run();
  sq.want(null);                     // People closes...
  sq.want(tgt("notify", 400));       // ...and Notifications opens in its place
  c.run();
  assert.deepEqual(applied, [["people", 380, true], ["notify", 400, true]]);
});

test("squeeze: the same width keeps the strip as it is and takes the new panel's id", () => {
  const { c, applied, sq } = setup();
  sq.want(tgt("people", 380)); c.run();
  sq.want(null);
  sq.want(tgt("files", 380));
  assert.equal(sq.pending(), false);
  assert.equal(sq.current().id, "files");
  assert.equal(applied.length, 1);
});

test("squeeze: now skips the wait, and hold keeps what's up", () => {
  const { c, applied, sq } = setup();
  sq.want(tgt("people", 380)); c.run();
  sq.want(null);
  sq.hold();                         // Ask opening: wait for its slide
  assert.equal(sq.pending(), false);
  assert.equal(sq.wanted().id, "people");
  sq.want(tgt("chat", 360), { now: true });
  sq.want(null, { now: true, animate: false });
  assert.deepEqual(applied, [["people", 380, true], ["chat", 360, true], ["off", false]]);
  c.run();
  assert.equal(applied.length, 3);
});

test("squeeze: another rail's panel is a different strip even at the same width", () => {
  const { c, applied, sq } = setup();
  sq.want(tgt("people", 380)); c.run();
  sq.want(tgt("people", 380, {})); c.run();
  assert.equal(applied.length, 2);
});
