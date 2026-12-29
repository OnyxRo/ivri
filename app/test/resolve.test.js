// Resolve on an error notification: Claude Code gets the job in the background
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");

const fix = require("../apps/chat/fix");
const L = require("../apps/notify/lib");
const createNotify = require("../apps/notify/service");

const quiet = { info() {}, warn() {}, error() {}, child: () => quiet };

// A Claude Code stand-in: answers with `result`, or hangs when it is null
function fakeClaude(result, { exit = 0 } = {}) {
  const seen = { args: null, opts: null, stdin: "" };
  const spawn = (exe, args, opts) => {
    seen.exe = exe; seen.args = args; seen.opts = opts;
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.stdin = { end: (d) => { seen.stdin = String(d); }, on() {} };
    if (result !== null) {
      setImmediate(() => {
        c.stdout.emit("data", JSON.stringify({ type: "result", result, is_error: exit !== 0 }));
        c.emit("close", exit);
      });
    }
    return c;
  };
  return { spawn, seen };
}

test("an error notification offers Resolve, other kinds don't", () => {
  assert.deepEqual(L.actionsFor("job"), [["fix", "Resolve"], ["done", "OK"]]);
  assert.deepEqual(L.actionsFor("bill"), [["done", "OK"]]);
  assert.deepEqual(L.actionsFor("fix"), [["done", "OK"]]);
  assert.equal(L.OUTCOME.fix, "Claude Code is on it");
});

test("the prompt carries what failed, and the run has tools and the repo", async () => {
  const { spawn, seen } = fakeClaude("Fixed the DNS wait in net.js.");
  const text = await fix.runFix({
    exe: "claude", spawn, kill: () => {},
    prompt: fix.fixPrompt({ title: "Beacon data refresh didn't work", body: "load.py exited with code 1", jobId: "beacon.refresh", at: Date.UTC(2026, 10, 18, 13) }),
  });
  assert.equal(text, "Fixed the DNS wait in net.js.");
  assert.match(seen.stdin, /Beacon data refresh didn't work/);
  assert.match(seen.stdin, /load\.py exited with code 1/);
  assert.match(seen.stdin, /beacon\.refresh/);
  assert.match(seen.stdin, /one or two plain sentences/);
  assert.ok(seen.args.includes("--permission-mode") && seen.args.includes("bypassPermissions"), "tools are on");
  assert.equal(seen.opts.cwd, fix.REPO);
  assert.ok(!fix.fixArgs({}).includes("--model"));
  assert.ok(fix.fixArgs({ model: "sonnet" }).includes("sonnet"));
});

test("a Claude Code that never answers is stopped", async () => {
  const { spawn } = fakeClaude(null);
  let killed = false;
  await assert.rejects(
    fix.runFix({ exe: "claude", prompt: "x", spawn, kill: () => { killed = true; }, timeoutMs: 20 }),
    /still working/,
  );
  assert.equal(killed, true);
});

test("what comes back is worded for the notification", () => {
  assert.deepEqual(fix.fixResult({ title: "Beacon data refresh didn't work", text: "No internet at 8am; added a wait." }),
    { title: "Beacon data refresh: Claude Code had a look", body: "No internet at 8am; added a wait." });
  assert.equal(fix.fixResult({ title: "News feeds didn't work", error: "Claude Code isn't installed on this PC" }).title,
    "News feeds: Claude Code couldn't fix it");
});

test("pressing Resolve hands the failure to the chat app and says so", async () => {
  const data = {}, calls = [];
  const ctx = {
    store: { read: (k, d) => (k in data ? JSON.parse(JSON.stringify(data[k])) : d), write: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } },
    settings: { get: () => undefined, set() {} },
    emit() {}, log: quiet,
    notify: { set() {}, clear() {} },
    external: { open: async () => {} },
    window: () => ({ isDestroyed: () => false, isVisible: () => true }),
    call: async (app, method, note) => { calls.push([app, method, note]); return { started: true }; },
  };
  const svc = createNotify(ctx, { now: () => 1000 });
  svc.methods.post({ kind: "job", group: "job:beacon.refresh", key: "job:beacon.refresh:1", title: "Beacon data refresh didn't work", body: "load.py exited with code 1" }, { popup: false });
  const id = svc.methods.state().waiting[0].id;
  const v = await svc.methods.act(id, "fix");
  assert.deepEqual(calls[0].slice(0, 2), ["chat", "fix"]);
  assert.equal(calls[0][2].group, "job:beacon.refresh");
  assert.equal(calls[0][2].body, "load.py exited with code 1");
  assert.equal(v.waiting.length, 0, "it leaves the list");
  assert.equal(v.history[0].outcome, "Claude Code is on it");
});

test("Resolve twice on the same error says it is already on it, and a dead Claude Code is reported", async () => {
  const data = {};
  let answer = async () => ({ started: false, already: true });
  const ctx = {
    store: { read: (k, d) => (k in data ? JSON.parse(JSON.stringify(data[k])) : d), write: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } },
    settings: { get: () => undefined, set() {} },
    emit() {}, log: quiet,
    notify: { set() {}, clear() {} },
    external: { open: async () => {} },
    window: () => ({ isDestroyed: () => false, isVisible: () => true }),
    call: (...a) => answer(...a),
  };
  const svc = createNotify(ctx, { now: () => 1000 });
  const post = (key) => svc.methods.post({ kind: "job", group: "job:x", key, title: "A job didn't work" }, { popup: false });
  post("k1");
  let v = await svc.methods.act(svc.methods.state().waiting[0].id, "fix");
  assert.equal(v.history[0].outcome, "Claude Code is already on it");
  answer = async () => { throw new Error("Claude Code isn't installed on this PC"); };
  post("k2");
  v = await svc.methods.act(svc.methods.state().waiting[0].id, "fix");
  assert.match(v.history[0].outcome, /Couldn't start Claude Code/);
});
