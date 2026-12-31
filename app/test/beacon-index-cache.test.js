// The saved bill index (apps/beacon/index-cache.js): used when the database
// hasn't changed, made again when it has, and moved on when the day changes
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const cache = require("../apps/beacon/index-cache");

function dir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-index-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
function database(file) {
  const db = new DatabaseSync(file);
  db.exec("create table x (a)");
  db.close();
}

test("a saved index comes back for the same database only", (t) => {
  const file = path.join(dir(t), "ma_politics.db");
  database(file);
  assert.equal(cache.read(file), null, "nothing saved yet");
  assert.equal(cache.write(file, { day: "2026-12-24", bills: [{ id: "H1" }] }), true);
  assert.deepEqual(cache.read(file).bills, [{ id: "H1" }]);
  const db = new DatabaseSync(file);
  db.exec("create table y (a)");
  db.close();
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(cache.read(file), null, "a new database makes the old index stale");
});

test("a broken cache file is ignored, and no file means no cache", (t) => {
  const file = path.join(dir(t), "ma_politics.db");
  database(file);
  cache.write(file, { day: "2026-12-24", bills: [] });
  fs.writeFileSync(cache.cacheFile(file), "not a cache");
  assert.equal(cache.read(file), null);
  assert.equal(cache.read(null), null);
  assert.equal(cache.write(null, {}), false);
});
