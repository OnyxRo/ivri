// Per-app data store: named JSON documents in userData/data/<app id>/.
// Writes are atomic (temp file, then rename), so a crash mid-write leaves the
// previous version in place. Reads are cached in memory; the store assumes it
// is the only writer of its folder.
const fs = require("fs");
const path = require("path");
const { readJSON, writeJSON, clone } = require("./fsx");

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function createStore(dir) {
  if (!dir) throw new Error("store: dir is required");
  const cache = new Map();

  function fileFor(name) {
    if (!NAME.test(name) || name.includes("..")) throw new Error(`Bad document name: ${name}`);
    return path.join(dir, `${name}.json`);
  }

  function read(name, fallback = null) {
    if (!cache.has(name)) cache.set(name, readJSON(fileFor(name), fallback));
    const v = cache.get(name);
    return clone(v === undefined ? fallback : v);
  }

  function write(name, data) {
    const file = fileFor(name);
    writeJSON(file, data);
    cache.set(name, clone(data));
    return clone(data);
  }

  // Read, change, write. `fn` gets a copy and returns the new value (or
  // changes the copy in place and returns nothing).
  function update(name, fn, fallback = null) {
    const cur = read(name, fallback);
    const next = fn(cur);
    return write(name, next === undefined ? cur : next);
  }

  function remove(name) {
    cache.delete(name);
    fs.rmSync(fileFor(name), { force: true });
  }

  function list() {
    try {
      return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
    } catch {
      return [];
    }
  }

  return { read, write, update, remove, list, dir };
}

// One store per app, all under a shared root
function createStores(root) {
  const stores = new Map();
  return {
    for(appId) {
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(appId)) throw new Error(`Bad app id: ${appId}`);
      if (!stores.has(appId)) stores.set(appId, createStore(path.join(root, appId)));
      return stores.get(appId);
    },
    root,
  };
}

module.exports = { createStore, createStores };
