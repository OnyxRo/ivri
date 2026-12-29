// The reminder inbox: a folder other programs drop reminders into, for
// Ivri to pick up. scripts/remind.js (what the Claude Code tab runs) writes
// one small JSON file per reminder; the Notifications service reads and
// deletes them every few seconds, and at start, so a reminder dropped while
// Ivri was closed still arrives (and fires at once if its time has passed).
//
// It lives in userData\inbox\reminders, outside the store, because the store
// expects to be the only writer of its own folder. Nothing listens on the
// network; anyone who can write the folder could already edit the store.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MAX_BYTES = 4096;

const dirFor = (userData) => path.join(userData, "inbox", "reminders");

// Where the running Ivri keeps its data: IVRI_USER_DATA for a test copy,
// otherwise %APPDATA%\ivri
function userDataDir(env = process.env) {
  if (env.IVRI_USER_DATA) return path.resolve(env.IVRI_USER_DATA);
  const appData = env.APPDATA || path.join(require("os").homedir(), "AppData", "Roaming");
  return path.join(appData, "ivri");
}

// { text, at, source }: written to a temp name and renamed, so Ivri never
// reads half a file
function drop(dir, item) {
  fs.mkdirSync(dir, { recursive: true });
  const name = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const tmp = path.join(dir, `${name}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(item));
  const file = path.join(dir, `${name}.json`);
  fs.renameSync(tmp, file);
  return file;
}

// Every waiting reminder, oldest first. Files are deleted as they're read;
// one that isn't valid JSON is deleted too and reported in `bad`.
function drain(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return { items: [], bad: [] }; }
  const items = [], bad = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (st.size > MAX_BYTES) throw new Error("too big");
      const item = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!item || typeof item !== "object") throw new Error("not an object");
      items.push(item);
    } catch (err) {
      bad.push({ name, error: err.message });
    }
    try { fs.rmSync(file, { force: true }); } catch {}
  }
  return { items, bad };
}

module.exports = { dirFor, userDataDir, drop, drain };
