// The bill index (queries.js) kept on disk between runs, in the .cache folder
// next to the database. It belongs to one version of the database file: when
// the nightly refresh swaps a new one in, the old index is ignored and the
// next one replaces it. A cache that can't be read or written is skipped.
const fs = require("fs");
const path = require("path");
const v8 = require("v8");

// Raise when stages.js or what the index holds changes
const VERSION = 1;

const cacheFile = (dbFile) => path.join(path.dirname(dbFile), ".cache", "bill-index.bin");

// What identifies this version of the database, pending -wal changes included
function stamp(dbFile) {
  const one = (f) => { try { const s = fs.statSync(f); return s.size ? `${s.size}-${Math.round(s.mtimeMs)}` : "0"; } catch { return "0"; } };
  return [VERSION, one(dbFile), one(dbFile + "-wal")].join("|");
}

function read(dbFile) {
  if (!dbFile) return null;
  try {
    const c = v8.deserialize(fs.readFileSync(cacheFile(dbFile)));
    return c && c.stamp === stamp(dbFile) && Array.isArray(c.bills) ? c : null;
  } catch { return null; }
}

function write(dbFile, data) {
  if (!dbFile) return false;
  const out = cacheFile(dbFile), tmp = `${out}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(tmp, v8.serialize({ ...data, stamp: stamp(dbFile) }));
    fs.renameSync(tmp, out);
    return true;
  } catch { try { fs.rmSync(tmp, { force: true }); } catch {} return false; }
}

module.exports = { read, write, stamp, cacheFile, VERSION };
