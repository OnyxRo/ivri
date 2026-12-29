const test = require("node:test");
const assert = require("node:assert");
const L = require("../apps/tasks/lib");
const createTasks = require("../apps/tasks/service");

function fakeCtx({ stored = {}, inbox = { signedIn: true, items: [] } } = {}) {
  const data = Object.keys(stored).length ? { ...stored } : { todo: { items: [] } };
  const calls = [];
  const events = [];
  return {
    data, calls, events,
    store: { read: (k, d) => (k in data ? JSON.parse(JSON.stringify(data[k])) : d), write: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } },
    emit: (ev, p) => events.push([ev, p]),
    on: () => () => {},
    log: { info() {}, warn() {}, debug() {} },
    call: async (app, method, ...args) => {
      calls.push([app, method, ...args]);
      if (method === "inbox") return typeof inbox === "function" ? inbox() : inbox;
      if (method === "block") return { trashed: 0 };
      return 1;
    },
  };
}

const thread = (id, title, at, extra = {}) => ({ id, title, from: "Ana", addr: "ana@example.com", at, unread: true, count: 1, ...extra });

test("titles are trimmed, collapsed and required", () => {
  assert.equal(L.cleanTitle("  call   Ana \n back "), "call Ana back");
  assert.throws(() => L.cleanTitle("   "), /Type something/);
  assert.equal(L.cleanTitle("x".repeat(400)).length, 300);
});

test("your tasks come first, then the inbox newest first", () => {
  const tasks = [L.newTask("b"), L.newTask("a")];
  const mails = [thread("1", "old", "2026-11-01T10:00:00Z"), thread("2", "new", "2026-11-06T10:00:00Z")].map(L.fromMail);
  const all = L.merge(tasks, mails);
  assert.deepEqual(all.map((t) => t.title), ["b", "a", "new", "old"]);
  assert.equal(all[2].id, "mail:2");
  assert.ok(L.isMail("mail:2") && !L.isMail(tasks[0].id));
  assert.equal(L.threadId("mail:2"), "2");
});

test("first run keeps the old app's open actions only", () => {
  const old = { items: [
    { id: "a", title: "Open one", type: "action", list: "inbox" },
    { id: "b", title: "Done one", type: "action", list: "next", completedAt: 1 },
    { id: "c", title: "Trashed", type: "action", list: "trash" },
    { id: "d", title: "A project", type: "project", list: "next" },
  ] };
  const ctx = fakeCtx({ stored: { tasks: old } });
  createTasks(ctx);
  assert.deepEqual(ctx.data.todo.items.map((t) => t.title), ["Open one"]);
});

test("add, remove and undo a task", async () => {
  const ctx = fakeCtx();
  const svc = createTasks(ctx).methods;
  const a = svc.add("Buy stamps");
  svc.add("Call DUA");
  let r = await svc.list();
  assert.deepEqual(r.items.map((t) => t.title), ["Call DUA", "Buy stamps"]);
  await svc.remove(a.id);
  assert.deepEqual(ctx.data.todo.items.map((t) => t.title), ["Call DUA"]);
  await svc.undo();
  assert.deepEqual(ctx.data.todo.items.map((t) => t.title), ["Call DUA", "Buy stamps"]);
  await assert.rejects(() => svc.remove("nope"), /already gone/);
  assert.throws(() => svc.add(" "), /Type something/);
});

test("emails show up as tasks, and ticking one archives it in Gmail", async () => {
  let items = [thread("t1", "Hearing Tuesday", "2026-11-06T09:00:00Z")];
  const ctx = fakeCtx({ inbox: () => ({ signedIn: true, items }) });
  const svc = createTasks(ctx).methods;
  svc.add("Mine");
  let r = await svc.list();
  assert.deepEqual(r.items.map((t) => t.title), ["Mine", "Hearing Tuesday"]);
  assert.equal(r.items[1].mail, true);
  await svc.remove("mail:t1");
  assert.deepEqual(ctx.calls.find((c) => c[1] === "archive"), ["google", "archive", ["t1"]]);
  r = await svc.list();
  assert.deepEqual(r.items.map((t) => t.title), ["Mine"]);
  await svc.undo();
  assert.deepEqual(ctx.calls.find((c) => c[1] === "unarchive"), ["google", "unarchive", ["t1"]]);
  // New mail arrives: a refresh picks it up
  items = [thread("t2", "New one", "2026-11-06T12:00:00Z"), ...items];
  await svc.refresh();
  r = await svc.list();
  assert.deepEqual(r.items.map((t) => t.title), ["Mine", "New one", "Hearing Tuesday"]);
});

test("not signed in to Google: just your tasks", async () => {
  const ctx = fakeCtx({ inbox: { signedIn: false, items: [] } });
  const svc = createTasks(ctx).methods;
  svc.add("Only mine");
  const r = await svc.list();
  assert.equal(r.signedIn, false);
  assert.deepEqual(r.items.map((t) => t.title), ["Only mine"]);
});

test("archived in Gmail, gone from the list: a fresh list asks Gmail again", async () => {
  let items = [thread("t1", "Hearing Tuesday", "2026-11-06T09:00:00Z"), thread("t2", "Budget numbers", "2026-11-06T08:00:00Z")];
  const ctx = fakeCtx({ inbox: () => ({ signedIn: true, items }) });
  const svc = createTasks(ctx).methods;
  let r = await svc.list();
  assert.deepEqual(r.items.map((t) => t.title), ["Hearing Tuesday", "Budget numbers"]);
  const asked = () => ctx.calls.filter((c) => c[1] === "inbox").length;
  const first = asked();

  // Archived in Gmail, so it leaves the inbox there
  items = items.filter((m) => m.id !== "t1");

  // A plain list within the time limit keeps the copy it has
  r = await svc.list();
  assert.equal(asked(), first);
  assert.deepEqual(r.items.map((t) => t.title), ["Hearing Tuesday", "Budget numbers"]);

  // The panel opening or Home coming back asks for a fresh one
  r = await svc.list({ fresh: true });
  assert.equal(asked(), first + 1);
  assert.deepEqual(r.items.map((t) => t.title), ["Budget numbers"]);
});

test("highlight: add highlighted, toggle off and on", async () => {
  const ctx = fakeCtx();
  const s = createTasks(ctx);
  const t = s.methods.add({ title: "Pay Rhythm Wraps", highlight: true });
  assert.equal(t.highlight, true);
  assert.equal(ctx.data.todo.items[0].highlight, true);
  assert.equal(s.methods.add("plain").highlight, undefined);
  s.methods.highlight(t.id);
  assert.equal(ctx.data.todo.items.find((x) => x.id === t.id).highlight, undefined);
  s.methods.highlight(t.id, true);
  assert.equal(ctx.data.todo.items.find((x) => x.id === t.id).highlight, true);
  assert.throws(() => s.methods.highlight("nope"), /already gone/);
});
