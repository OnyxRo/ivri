// The Gmail inbox as a to-do list. Every thread in the Primary inbox is an
// open task; ticking it off archives the thread. Gmail itself puts a thread
// back in the inbox when someone replies, so it comes back as a task on its
// own. Pure helpers here (no network); the google service does the calls.

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const INBOX_Q = "category:primary";
const MODIFY = "https://www.googleapis.com/auth/gmail.modify";
const SETTINGS = "https://www.googleapis.com/auth/gmail.settings.basic";

// The scopes the sign-in was granted, as a list
const granted = (scope) => String(scope || "").split(/\s+/).filter(Boolean);
// Archive and block need the newer scopes; an older sign-in only had read access
const canModify = (scope) => granted(scope).includes(MODIFY);
const canBlock = (scope) => granted(scope).includes(SETTINGS);

function headers(msg) {
  return Object.fromEntries(((msg && msg.payload && msg.payload.headers) || []).map((x) => [String(x.name).toLowerCase(), x.value]));
}

// "Ann Lee <ann@x.org>" -> { name: "Ann Lee", addr: "ann@x.org" }
function sender(from) {
  const raw = String(from || "").trim();
  const m = raw.match(/<([^<>\s]+@[^<>\s]+)>\s*$/);
  const addr = (m ? m[1] : (raw.match(/[^\s<>"]+@[^\s<>"]+/) || [""])[0]).toLowerCase();
  let name = m ? raw.slice(0, m.index).trim() : "";
  name = name.replace(/^"(.*)"$/, "$1").trim();
  return { name: name || addr || raw, addr };
}

const threadLink = (id) => `https://mail.google.com/mail/u/0/#inbox/${id}`;

// A thread (format=metadata) to one task row. The subject comes from the
// first message, the sender and time from the newest one that isn't yours.
function threadRow(t, me = "") {
  const msgs = (t && t.messages) || [];
  if (!msgs.length) return null;
  const first = headers(msgs[0]);
  const mine = String(me || "").toLowerCase();
  const theirs = msgs.filter((m) => !mine || sender(headers(m).from).addr !== mine);
  const last = theirs.length ? theirs[theirs.length - 1] : msgs[msgs.length - 1];
  const s = sender(headers(last).from);
  const newest = msgs[msgs.length - 1];
  return {
    id: t.id,
    title: String(first.subject || "").trim() || "(no subject)",
    from: s.name, addr: s.addr,
    summary: newest.snippet || t.snippet || "",
    at: newest.internalDate ? new Date(Number(newest.internalDate)).toISOString() : "",
    unread: msgs.some((m) => (m.labelIds || []).includes("UNREAD")),
    count: msgs.length,
    link: threadLink(t.id),
  };
}

// The Gmail filter that "Block sender" creates: future mail from them skips
// the inbox and goes to the trash (what Gmail's own Block does with spam)
function blockFilter(addr) {
  const a = String(addr || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)) throw new Error("No email address to block");
  return { criteria: { from: a }, action: { addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] } };
}

// Addresses Ivri blocked, from the filter list (only filters shaped like ours)
function blockedFrom(filters) {
  return ((filters && filters.filter) || [])
    .filter((f) => f.criteria && f.criteria.from && !f.criteria.query && f.action && (f.action.addLabelIds || []).includes("TRASH"))
    .map((f) => ({ id: f.id, addr: String(f.criteria.from).toLowerCase() }));
}

module.exports = { API, INBOX_Q, MODIFY, SETTINGS, canModify, canBlock, headers, sender, threadLink, threadRow, blockFilter, blockedFrom };
