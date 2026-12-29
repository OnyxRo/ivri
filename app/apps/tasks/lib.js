// The parts of Tasks that need no Electron: making tasks, turning inbox
// threads into tasks, and merging the two into one list.
const crypto = require("crypto");

const MAIL = "mail:";
const isMail = (id) => String(id).startsWith(MAIL);
const threadId = (id) => String(id).slice(MAIL.length);

function cleanTitle(t) {
  const s = String(t == null ? "" : t).replace(/\s+/g, " ").trim().slice(0, 300);
  if (!s) throw new Error("Type something first");
  return s;
}

// highlight: shown with a yellow background, for the ones that matter now
function newTask(title, now = Date.now(), highlight = false) {
  const t = { id: crypto.randomUUID(), title: cleanTitle(title), at: new Date(now).toISOString() };
  if (highlight) t.highlight = true;
  return t;
}

// An inbox thread (google app's threadRow) as a task
function fromMail(m) {
  return {
    id: MAIL + m.id, mail: true, title: m.title || "(no subject)", from: m.from || m.addr || "",
    addr: m.addr || "", unread: !!m.unread, count: m.count || 1, at: m.at || "",
  };
}

// Your own tasks first (newest on top), then the inbox, newest first
function merge(tasks, mails) {
  const byTime = (a, b) => String(b.at).localeCompare(String(a.at));
  return [...tasks, ...[...mails].sort(byTime)];
}

// The old Everdo-style store: keep the actions that were still open
function migrate(old) {
  const items = (old && old.items) || [];
  return items
    .filter((i) => !i.completedAt && !["trash", "archived"].includes(i.list) && (!i.type || i.type === "action") && String(i.title || "").trim())
    .map((i) => ({ id: i.id || crypto.randomUUID(), title: cleanTitle(i.title), at: i.createdAt ? new Date(i.createdAt).toISOString() : new Date().toISOString() }));
}

module.exports = { isMail, threadId, cleanTitle, newTask, fromMail, merge, migrate };
