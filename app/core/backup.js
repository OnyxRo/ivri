// Nightly backups: the Actual data folder and the Ivri store (every app's
// JSON documents) copied to userData\backups\<YYYY-MM-DD>\. A day's copy is
// built in a temp folder and renamed into place, so a half-finished copy
// never looks like a backup. Folders older than `keep` days are removed.
// Vaultwarden backs itself up on every start and isn't touched here.
const fs = require("fs");
const path = require("path");

const DAY_DIR = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, "0");
const ymd = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// What gets copied, as [name in the backup, source folder]
function sources(userData) {
  return [["actual", path.join(userData, "actual")], ["data", path.join(userData, "data")]];
}

// Day folders that fall outside the last `keep` days (today counts as one)
function expired(names, today, keep) {
  const [y, m, d] = today.split("-").map(Number);
  const cutoff = ymd(new Date(y, m - 1, d - (keep - 1)).getTime());
  return names.filter((n) => DAY_DIR.test(n) && n < cutoff).sort();
}

function rotate(root, today, keep, log) {
  let names = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  const gone = expired(names, today, keep);
  for (const n of gone) {
    try { fs.rmSync(path.join(root, n), { recursive: true, force: true }); }
    catch (err) { log?.warn("old backup not removed", { folder: n, error: err.message }); }
  }
  // Leftovers from a copy that was cut short
  for (const n of names) if (n.startsWith(".tmp-")) { try { fs.rmSync(path.join(root, n), { recursive: true, force: true }); } catch {} }
  return gone;
}

function sizeOf(dir) {
  let total = 0, files = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const s = sizeOf(p); total += s.total; files += s.files; }
    else if (e.isFile()) { total += fs.statSync(p).size; files++; }
  }
  return { total, files };
}

function run({ userData, root = path.join(userData, "backups"), keep = 14, now = Date.now(), log } = {}) {
  if (!userData) throw new Error("backup: userData is required");
  const today = ymd(now);
  fs.mkdirSync(root, { recursive: true });
  const tmp = path.join(root, `.tmp-${today}-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp);
  const copied = [];
  try {
    for (const [name, src] of sources(userData)) {
      if (!fs.existsSync(src)) { copied.push(`${name} (not there)`); continue; }
      fs.cpSync(src, path.join(tmp, name), { recursive: true });
      copied.push(name);
    }
    const dest = path.join(root, today);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
    const { total, files } = sizeOf(dest);
    const removed = rotate(root, today, keep, log);
    const mb = (total / 1048576).toFixed(1);
    log?.info("backup written", { dest, files, mb, removed });
    return { message: `${files} files, ${mb} MB in backups\\${today}${removed.length ? `, removed ${removed.length} old` : ""}`, dest, removed };
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

module.exports = { run, rotate, expired, ymd };
