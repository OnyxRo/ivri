const test = require("node:test");
const assert = require("node:assert");
const { pickDisplay } = require("../core/screens");

const laptop = { id: 1, bounds: { x: 0, y: 0, width: 1366, height: 768 } };
const monitor = { id: 2, bounds: { x: 1366, y: 0, width: 1493, height: 933 } };
const displays = [laptop, monitor];

test("main is the primary display", () => {
  assert.strictEqual(pickDisplay({ displays, primaryId: 1, mode: "main" }), laptop);
});
test("monitor is the largest other screen, or the main one when alone", () => {
  assert.strictEqual(pickDisplay({ displays, primaryId: 1, mode: "monitor" }), monitor);
  assert.strictEqual(pickDisplay({ displays: [laptop], primaryId: 1, mode: "monitor" }), laptop);
});
test("follow picks the screen under the mouse", () => {
  assert.strictEqual(pickDisplay({ displays, primaryId: 1, mode: "follow", cursor: { x: 1400, y: 10 } }), monitor);
  assert.strictEqual(pickDisplay({ displays, primaryId: 1, mode: "follow", cursor: { x: 10, y: 10 } }), laptop);
});
test("follow without a mouse position keeps the current screen", () => {
  assert.strictEqual(pickDisplay({ displays, primaryId: 1, mode: "follow", currentId: 2 }), monitor);
  assert.strictEqual(pickDisplay({ displays: [laptop], primaryId: 1, mode: "follow", currentId: 2 }), laptop);
});
