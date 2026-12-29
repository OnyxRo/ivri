const test = require("node:test");
const assert = require("node:assert/strict");
const { createBus } = require("../core/bus");

test("exact, namespace and catch-all handlers all fire, in that order", () => {
  const bus = createBus();
  const seen = [];
  bus.on("people:imported", (p, m) => seen.push(["exact", p.n, m.name, m.source]));
  bus.on("people:*", () => seen.push(["ns"]));
  bus.on("*", (_p, m) => seen.push(["all", m.name]));
  bus.on("files:*", () => seen.push(["other"]));
  assert.equal(bus.emit("people:imported", { n: 3 }), 3);
  assert.deepEqual(seen, [["exact", 3, "people:imported", "main"], ["ns"], ["all", "people:imported"]]);
});

test("off and once", () => {
  const bus = createBus();
  let a = 0, b = 0;
  const stop = bus.on("x:y", () => a++);
  bus.once("x:y", () => b++);
  bus.emit("x:y");
  stop();
  bus.emit("x:y");
  assert.equal(a, 1);
  assert.equal(b, 1);
  assert.equal(bus.listenerCount(), 0);
});

test("names must be namespaced", () => {
  const bus = createBus();
  assert.throws(() => bus.emit("nonamespace"), /Bad event name/);
  assert.throws(() => bus.emit("Upper:case"), /Bad event name/);
  assert.throws(() => bus.on("a:b:c", () => {}), /Bad event pattern/);
});

test("a throwing handler is logged and the rest still run", () => {
  const errors = [];
  const bus = createBus({ log: { error: (m, d) => errors.push(d) } });
  let ran = false;
  bus.on("a:b", () => { throw new Error("boom"); });
  bus.on("a:b", () => { ran = true; });
  bus.emit("a:b");
  assert.equal(ran, true);
  assert.equal(errors[0].error, "boom");
});

test("meta is passed through and scoped views stay in their namespace", () => {
  const bus = createBus();
  const got = [];
  bus.on("chat:*", (p, m) => got.push([m.name, m.toRenderer, m.source]));
  const chat = bus.scoped("chat");
  chat.emit("delta", { text: "hi" }, { toRenderer: true });
  bus.emit("chat:incoming", {}, { source: "renderer" });
  assert.deepEqual(got, [["chat:delta", true, "main"], ["chat:incoming", undefined, "renderer"]]);
  let other = 0;
  chat.on("core:dot", () => other++);
  bus.emit("core:dot", {});
  assert.equal(other, 1, "scoped.on can still listen to other namespaces with a full name");
});
