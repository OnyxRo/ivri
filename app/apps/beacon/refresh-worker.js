// SQLite chores for the nightly refresh, off the main thread (a snapshot of
// a 300 MB database takes a while and node:sqlite is synchronous).
const { parentPort, workerData } = require("worker_threads");
const { DatabaseSync } = require("node:sqlite");

// Tables worth counting: not SQLite's own, not full-text index internals
const SKIP = /^sqlite_|_fts$|_fts_(data|idx|docsize|config|content)$/;

function counts(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const names = db.prepare("select name from sqlite_master where type = 'table' order by name").all().map((r) => r.name).filter((n) => !SKIP.test(n));
    const out = {};
    for (const n of names) out[n] = Number(db.prepare(`select count(*) as c from "${n.replace(/"/g, '""')}"`).get().c);
    return out;
  } finally { db.close(); }
}

function run({ op, src, dest, file, ids }) {
  if (op === "snapshot") {
    // A consistent copy, including anything still in the -wal file
    const db = new DatabaseSync(src, { readOnly: true });
    try { db.exec(`VACUUM INTO '${String(dest).replace(/'/g, "''")}'`); } finally { db.close(); }
    return true;
  }
  if (op === "counts") return counts(file);
  if (op === "finish") {
    // One self-contained file: fold the -wal in and go back to a rollback journal
    const db = new DatabaseSync(file);
    try {
      db.exec("pragma wal_checkpoint(truncate)");
      db.exec("pragma journal_mode = delete");
      const ok = db.prepare("pragma quick_check").get();
      return Object.values(ok)[0];
    } finally { db.close(); }
  }
  if (op === "lastLoad") {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const has = db.prepare("select 1 from sqlite_master where name = '_load_log'").get();
      return has ? db.prepare("select max(finished_at) as t from _load_log").get().t : null;
    } finally { db.close(); }
  }
  if (op === "bills") {
    // Tracked bills, for the alerts after a swap (see alerts.js)
    const db = new DatabaseSync(file, { readOnly: true });
    try { return require("./alerts").readBills(db, ids || []); } finally { db.close(); }
  }
  throw new Error(`Unknown op ${op}`);
}

try { parentPort.postMessage({ ok: true, value: run(workerData) }); }
catch (err) { parentPort.postMessage({ ok: false, error: err.message }); }
