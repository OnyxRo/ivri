const test = require("node:test");
const assert = require("node:assert");
const { waitUntilUp } = require("../core/servers");

test("a sleep during a server start doesn't count against its time limit", async () => {
  let t = 0, tries = 0;
  const sleep = async (ms) => { t += tries === 1 ? 3 * 3600 * 1000 : ms; };
  assert.equal(await waitUntilUp(async () => ++tries === 3, { limitMs: 120000, now: () => t, sleep }), true);
});

test("a server that never answers is given up on", async () => {
  let t = 0;
  assert.equal(await waitUntilUp(async () => false, { limitMs: 5000, now: () => t, sleep: async (ms) => { t += ms; } }), false);
});
