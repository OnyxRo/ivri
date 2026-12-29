// core/net.js: waiting for one site that may be down
const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const { reachable, waitReachable, abroad } = require("../core/net");

test("reachable: true for a listening port, false for a closed one", async () => {
  const srv = net.createServer((s) => s.destroy());
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  assert.equal(await reachable("127.0.0.1", { port }), true);
  await new Promise((r) => srv.close(r));
  assert.equal(await reachable("127.0.0.1", { port, timeoutMs: 3000 }), false);
});

test("waitReachable: keeps checking until the site is back, gives up when time runs out or it's stopped", async () => {
  let n = 0;
  assert.equal(await waitReachable("x", { minutes: 1, everyMs: 5, check: async () => ++n === 3 }), true);
  assert.equal(n, 3);
  assert.equal(await waitReachable("x", { minutes: 0.001, everyMs: 10, check: async () => false }), false);
  assert.equal(await waitReachable("x", { minutes: 1, everyMs: 5, signal: AbortSignal.abort(), check: async () => false }), false);
});

test("abroad: the country outside the US, null at home or when it can't tell", async () => {
  const says = (t) => ({ get: async () => ({ text: async () => t }) });
  assert.equal(await abroad(says("ip=1.2.3.4\nloc=IL\ntls=TLSv1.3\n")), "IL");
  assert.equal(await abroad(says("loc=US\n")), null);
  assert.equal(await abroad(says("nonsense")), null);
  assert.equal(await abroad({ get: async () => { throw new Error("offline"); }, everyMs: 1 }), null);
  let n = 0;
  assert.equal(await abroad({ get: async () => { if (++n < 3) throw new Error("lost"); return { text: async () => "loc=IL" }; }, everyMs: 1 }), "IL");
});
