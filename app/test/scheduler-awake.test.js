const test = require("node:test");
const assert = require("node:assert");
const { awakeCounter } = require("../core/scheduler");

test("scheduler: a job's time limit skips time spent asleep", () => {
  const awake = awakeCounter(15000);
  awake(15000); awake(15200);
  assert.strictEqual(awake(4 * 3600 * 1000), 45200); // a 4 hour sleep counts as one tick
  assert.strictEqual(awake(14800), 60000);
});
