// Opens the Datasette databases for Public Data as one read-only connection.
// Every file is ATTACHed under its own name (ma_elections, congress, ...), so
// queries always use qualified names like ma_elections.elections. SQLite
// allows 10 attached databases by default; there are 9 today.
const fs = require("fs");
const path = require("path");

const DATABASES = [
  "ma_elections", "ma_districts", "ma_local_finance", "ma_budget", "ma_contracts",
  "boston", "congress", "ma_politics", "ma_openstates",
];

// Same lookup as Beacon: the app's own data folder first, then the shared one
function dataDir(userData) {
  const own = path.join(userData || "", "datasette");
  if (userData && fs.existsSync(own) && fs.readdirSync(own).some((f) => f.endsWith(".db"))) return own;
  return path.join(process.env.APPDATA || "", "ivri", "datasette");
}

function openAll(dir, names = DATABASES) {
  const { DatabaseSync } = require("node:sqlite");
  const present = names.filter((n) => fs.existsSync(path.join(dir, `${n}.db`)));
  const missing = names.filter((n) => !present.includes(n));
  if (!present.length) throw new Error(`No databases found in ${dir}`);
  // The main connection is opened read-only; attached files inherit that.
  const db = new DatabaseSync(path.join(dir, `${present[0]}.db`), { readOnly: true });
  for (const n of present) {
    const file = path.join(dir, `${n}.db`).replace(/'/g, "''");
    db.exec(`ATTACH DATABASE '${file}' AS ${n}`);
  }
  const has = (n) => present.includes(n);
  const d = {
    db, dir, present, missing, has,
    all: (sql, ...params) => db.prepare(sql).all(...params),
    get: (sql, ...params) => db.prepare(sql).get(...params),
    // A tab that needs a database that isn't loaded gets a readable error
    need(...dbs) {
      const gone = dbs.filter((n) => !has(n));
      if (gone.length) throw new Error(`Not loaded yet: ${gone.join(", ")}`);
    },
    cache: new Map(),
    // Memoize expensive aggregates for the life of the worker
    memo(key, fn) {
      if (!d.cache.has(key)) d.cache.set(key, fn());
      return d.cache.get(key);
    },
  };
  return d;
}

// Every tabs/*.queries.js module, sorted by order
function loadTabs(dir = path.join(__dirname, "tabs")) {
  return fs.readdirSync(dir).filter((f) => f.endsWith(".queries.js")).sort()
    .map((f) => require(path.join(dir, f)))
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}

// method is "<tab id>.<query name>"
function makeRunner(d, tabs) {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  return function run(method, args) {
    const [tabId, name] = String(method).split(".");
    const tab = byId.get(tabId);
    const fn = tab && tab.queries && tab.queries[name];
    if (typeof fn !== "function" || name.startsWith("_")) throw new Error(`Unknown query ${method}`);
    if (tab.needs) d.need(...tab.needs);
    return fn(d, args || {});
  };
}

module.exports = { DATABASES, dataDir, openAll, loadTabs, makeRunner };
