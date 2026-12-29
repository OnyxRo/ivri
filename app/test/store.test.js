const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { createStore, createStores } = require("../core/store");
const { writeAtomic } = require("../core/fsx");
const { tmpdir } = require("./helpers");

test("read returns the fallback, write persists, update changes in place", (t) => {
  const dir = tmpdir(t);
  const s = createStore(dir);
  assert.deepEqual(s.read("things", { list: [] }), { list: [] });
  s.write("things", { list: [1, 2] });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "things.json"), "utf8")), { list: [1, 2] });
  s.update("things", (d) => { d.list.push(3); });
  s.update("things", (d) => ({ list: [...d.list, 4] }));
  assert.deepEqual(createStore(dir).read("things"), { list: [1, 2, 3, 4] }, "a fresh store reads from disk");
  assert.deepEqual(s.list(), ["things"]);
});

test("reads are copies, so callers can't change the cache by accident", (t) => {
  const s = createStore(tmpdir(t));
  s.write("a", { n: 1 });
  const got = s.read("a");
  got.n = 99;
  assert.equal(s.read("a").n, 1);
});

test("bad names are refused", (t) => {
  const s = createStore(tmpdir(t));
  for (const bad of ["../x", "a/b", "", ".hidden", "a\\b"]) assert.throws(() => s.write(bad, {}), /Bad document name/);
});

test("atomic write leaves no temp files and replaces the old content", (t) => {
  const dir = tmpdir(t), file = path.join(dir, "doc.json");
  writeAtomic(file, "one");
  writeAtomic(file, "two");
  assert.equal(fs.readFileSync(file, "utf8"), "two");
  assert.deepEqual(fs.readdirSync(dir), ["doc.json"]);
});

test("remove deletes the document", (t) => {
  const s = createStore(tmpdir(t));
  s.write("gone", { x: 1 });
  s.remove("gone");
  assert.equal(s.read("gone", null), null);
  assert.deepEqual(s.list(), []);
});

test("createStores gives each app its own folder", (t) => {
  const root = tmpdir(t);
  const stores = createStores(root);
  stores.for("people").write("contacts", { list: [] });
  stores.for("bookmarks").write("bookmarks", { items: [] });
  assert.ok(fs.existsSync(path.join(root, "people", "contacts.json")));
  assert.ok(fs.existsSync(path.join(root, "bookmarks", "bookmarks.json")));
  assert.equal(stores.for("people"), stores.for("people"));
  assert.throws(() => stores.for("../evil"), /Bad app id/);
});
