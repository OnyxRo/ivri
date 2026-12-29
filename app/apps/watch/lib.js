// Page watching, the parts that don't need Electron or the network: reading a
// page's text (optionally only the part a CSS selector picks), comparing it
// with the last snapshot while ignoring changes that don't matter (spacing,
// clocks, "updated 5 minutes ago", view counters, lines that only moved), the
// keyword filter, when each watch is due (with backoff after errors), and the
// note that goes to Notifications and ntfy.
const { decodeEntities } = require("../../core/page-text");

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const INTERVALS = [30, 60, 180, 720, 1440];   // minutes a watch can wait between checks
const DEFAULT_INTERVAL = 60;
const FAIL_NOTICE_AT = 3;                     // failures in a row before one quiet notice
const MAX_LINES = 3000;
const MAX_LINE = 500;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

// Shown when the list is empty; { label, url, selector, keyword, interval, why }
const SUGGESTIONS = [];

// ---------- A tiny CSS selector ----------
// Enough for picking a page's main list: tag, #id, .class, [attr], [attr=value],
// descendants ("main .agenda li") and lists ("#news, .alerts"). ">" counts as
// a plain descendant. Returns the inner HTML of each match, outermost only.
function parseSelector(sel) {
  return String(sel || "").split(",").map((part) => part.trim()).filter(Boolean).map((part) =>
    part.replace(/\s*>\s*/g, " ").split(/\s+/).filter(Boolean).map(parseCompound));
}

function parseCompound(s) {
  const c = { tag: "", id: "", classes: [], attrs: [] };
  const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w:-]+)\s*(?:([~*^$|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\s*\]|(\*)/g;
  let pos = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index !== pos) break;
    pos = re.lastIndex;
    if (m[1]) c.tag = m[1].toLowerCase();
    else if (m[2]) c.id = m[2];
    else if (m[3]) c.classes.push(m[3]);
    else if (m[4]) c.attrs.push({ name: m[4].toLowerCase(), op: m[5] || "", value: m[6] ?? m[7] ?? m[8] ?? "" });
  }
  if (pos !== s.length) throw new Error(`Can't read the selector near "${s.slice(pos)}"`);
  return c;
}

function readAttrs(s) {
  const out = {};
  const re = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (let m = re.exec(s || ""); m; m = re.exec(s || "")) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

function matchesCompound(tag, attrs, c) {
  if (c.tag && c.tag !== tag) return false;
  if (c.id && attrs.id !== c.id) return false;
  if (c.classes.length) {
    const have = new Set(String(attrs.class || "").split(/\s+/));
    if (!c.classes.every((k) => have.has(k))) return false;
  }
  for (const a of c.attrs) {
    const v = attrs[a.name];
    if (v === undefined) return false;
    if (a.op === "=" && v !== a.value) return false;
    if (a.op === "~=" && !v.split(/\s+/).includes(a.value)) return false;
    if (a.op === "*=" && !v.includes(a.value)) return false;
    if (a.op === "^=" && !v.startsWith(a.value)) return false;
    if (a.op === "$=" && !v.endsWith(a.value)) return false;
    if (a.op === "|=" && v !== a.value && !v.startsWith(a.value + "-")) return false;
  }
  return true;
}

// Where an element opened at `from` (just past its open tag) closes
function closeOf(html, tag, from) {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "gi");
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[1]) depth--;
    else if (!m[2]) depth++;
    if (!depth) return m.index;
  }
  return html.length;
}

function findAll(html, c) {
  const out = [];
  const re = /<([a-zA-Z][\w-]*)(\s[^>]*)?>/g;
  let skipTo = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m.index < skipTo) continue;
    const tag = m[1].toLowerCase();
    if (VOID.has(tag) || /\/\s*$/.test(m[2] || "")) continue;
    if (!matchesCompound(tag, readAttrs(m[2]), c)) continue;
    const start = re.lastIndex;
    const end = closeOf(html, tag, start);
    out.push(html.slice(start, end));
    skipTo = end;
  }
  return out;
}

// Inner HTML of everything the selector picks
function selectAll(html, selector) {
  const out = [];
  for (const chain of parseSelector(selector)) {
    let parts = [String(html || "")];
    for (const c of chain) parts = parts.flatMap((p) => findAll(p, c));
    out.push(...parts);
  }
  return out;
}

// ---------- Page text ----------
// The text worth comparing, as lines. Scripts, styles, menus, headers,
// footers and sidebars go; forms stay (ASP.NET pages wrap everything in one).
function toText(html) {
  return decodeEntities(String(html || "")
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|select|button)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|header|footer|aside|dialog)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|section|article|main|h[1-6]|ul|ol|li|tr|table|thead|tbody|blockquote|pre|figure|figcaption|dd|dt|dl|form|fieldset|label|option)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<[^>]+>/g, ""));
}

// { lines } or { lines: [], missing: true } when a selector picks nothing
function extract(html, selector) {
  let part = String(html || "");
  if (selector && String(selector).trim()) {
    const hits = selectAll(part, selector);
    if (!hits.length) return { lines: [], missing: true };
    part = hits.join("\n");
  } else {
    const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(part);
    part = body ? body[1] : part.replace(/<head\b[\s\S]*?<\/head>/i, "");
  }
  const lines = [];
  for (const raw of toText(part).split("\n")) {
    const line = raw.replace(/[\s ​]+/g, " ").trim();
    if (!line) continue;
    lines.push(line.length > MAX_LINE ? line.slice(0, MAX_LINE) : line);
    if (lines.length >= MAX_LINES) break;
  }
  return { lines };
}

// ---------- What counts as a change ----------
// A run of date and time words: "Dec 14, 2026 at 3:05 PM", "12/14/2026", "Monday"
const DATEISH = String.raw`(?:\s|[,./:()-]|\d+(?:st|nd|rd|th)?|#time|#stamp|#ago|at|on|am|pm|edt|est|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?|(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?)*`;
// Lines that are always noise: stamps of when the page was built ("Last
// updated Dec 14, 2026"), copyright lines, bare numbers and punctuation
const NOISE = [
  new RegExp(String.raw`^(page\s+)?(last\s+)?(updated|modified|reviewed|refreshed|generated|published|built)\b` + DATEISH + "$", "i"),
  new RegExp(String.raw`^(as of|retrieved|current as of)\b` + DATEISH + "$", "i"),
  /^(copyright\b|©|\(c\)\s*\d{4})/i,
  /^[\d\s.,:;/|()#%+\-–—]*$/,
  /^(?:#time|#stamp|#ago|\s|[,.:()-])*$/,   // a line that's only a clock (a lone date stays: it may be a meeting's)
];

// The form of a line used for comparing: lower case, single spaces, with
// clocks, ISO time stamps, "5 minutes ago" and view counters blanked.
// Empty for a line that's noise.
function normLine(line) {
  const s = String(line || "").toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}:?\d{2})?/g, "#stamp")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?(\s*[ap]\.?m\b\.?)?/g, "#time")
    .replace(/\b(\d+|an?|one)\s+(seconds?|secs?|minutes?|mins?|hours?|hrs?)\s+ago\b/g, "#ago")
    .replace(/\b(just now|moments? ago)\b/g, "#ago")
    .replace(/\b\d[\d,.]*\s*k?\s+(views?|visits?|visitors?|reads?|likes?|shares?|comments?|downloads?)\b/g, "#n $1")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || NOISE.some((re) => re.test(s))) return "";
  return s;
}

// Lines added and removed, ignoring noise and order. A line that only moved
// isn't a change; a line said twice that's now said once is.
function diffLines(before, after) {
  const left = (from, against) => {
    const counts = new Map();
    for (const l of against) { const k = normLine(l); if (k) counts.set(k, (counts.get(k) || 0) + 1); }
    const out = [];
    for (const l of from) {
      const k = normLine(l);
      if (!k) continue;
      const n = counts.get(k) || 0;
      if (n > 0) counts.set(k, n - 1);
      else out.push(l);
    }
    return out;
  };
  const added = left(after || [], before || []);
  const removed = left(before || [], after || []);
  return { added, removed, changed: added.length + removed.length > 0 };
}

// "hearing, agenda" -> any of them, case-insensitive. Empty: everything passes.
function keywords(keyword) {
  return String(keyword || "").split(/[,;\n]/).map((k) => k.trim().toLowerCase()).filter(Boolean);
}
// The added lines that hold a keyword (all added lines when there's none)
function keywordHits(added, keyword) {
  const ks = keywords(keyword);
  if (!ks.length) return added.slice();
  return added.filter((l) => { const s = l.toLowerCase(); return ks.some((k) => s.includes(k)); });
}

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "..." : s);
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// A short stable hash for dedupe keys
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

// The page's compared text in one short string, for dedupe keys
const fingerprint = (lines) => hash(lines.map(normLine).filter(Boolean).sort().join("\n"));

// New: "Agenda for Dec 16 meeting". Plus 2 more new lines, 1 line gone.
function summarize({ added, removed }, hits) {
  const lead = (hits && hits.length ? hits : added)[0];
  if (lead) {
    const more = added.length - 1;
    const extra = [more > 0 ? plural(more, "more new line") : "", removed.length ? `${plural(removed.length, "line")} gone` : ""].filter(Boolean);
    return `New: "${clip(lead, 140)}".${extra.length ? ` Plus ${extra.join(", ")}.` : ""}`;
  }
  if (removed.length) {
    return `Removed: "${clip(removed[0], 140)}".${removed.length > 1 ? ` Plus ${plural(removed.length - 1, "more line")} gone.` : ""}`;
  }
  return "The page changed.";
}

// What a check found compared with the last snapshot.
// { kind: "first" | "same" | "filtered" | "changed", added, removed, summary }
function compare(watch, beforeLines, afterLines) {
  if (!beforeLines) return { kind: "first", added: [], removed: [] };
  const d = diffLines(beforeLines, afterLines);
  if (!d.changed) return { kind: "same", added: [], removed: [] };
  const ks = keywords(watch.keyword);
  const hits = keywordHits(d.added, watch.keyword);
  if (ks.length && !hits.length) return { kind: "filtered", added: d.added, removed: d.removed, summary: summarize(d) };
  return { kind: "changed", added: d.added, removed: d.removed, summary: summarize(d, ks.length ? hits : null) };
}

// The Notifications item for a change (quiet: it waits in the tab)
function changeNote(watch, result, fp) {
  return {
    kind: "page",
    title: clip(`${watch.label} changed`, 160),
    body: clip(result.summary || "The page changed.", 400),
    url: watch.url,
    key: `watch:${watch.id}:${fp}`,
    group: `watch:${watch.id}`,
  };
}

// The one quiet notice after repeated failures
function failNote(watch, st) {
  return {
    kind: "page",
    title: clip(`Can't read ${watch.label}`, 160),
    body: clip(`${plural(st.fails, "check")} in a row failed: ${st.lastError || "unknown error"}. Ivri keeps trying, less often.`, 400),
    url: watch.url,
    key: `watch-fail:${watch.id}:${st.failSince || 0}`,
    group: `watch-fail:${watch.id}`,
  };
}

// What ntfy gets (the same shape the shopping server sends)
function ntfyMessage(topic, note) {
  return { topic, title: note.title, message: note.body, click: note.url, tags: ["eyes"] };
}

// ---------- When to check ----------
// After n failures in a row the wait doubles each time, up to a day
function waitMs(watch, fails = 0) {
  const base = (Number(watch.interval) || DEFAULT_INTERVAL) * MIN;
  return fails > 0 ? Math.min(base * 2 ** fails, DAY) : base;
}
// Two minutes of slack, so a 30 minute watch checked by a 30 minute job runs each time
function isDue(watch, st, now) {
  if (!watch.enabled) return false;
  const last = (st && st.lastTry) || 0;
  return now - last >= waitMs(watch, (st && st.fails) || 0) - 2 * MIN;
}

// ---------- A watch from the form ----------
function cleanWatch(input, { id, now = Date.now() } = {}) {
  const w = input || {};
  let url = String(w.url || "").trim();
  if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = "https://" + url;
  let u;
  try { u = new URL(url); } catch { throw new Error("Add the page's web address"); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("Only web pages (http or https) can be watched");
  const selector = String(w.selector || "").trim().slice(0, 200);
  if (selector) parseSelector(selector);   // throws on a selector it can't read
  const interval = INTERVALS.includes(Number(w.interval)) ? Number(w.interval) : DEFAULT_INTERVAL;
  return {
    id: id || w.id || `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    url: u.toString(),
    label: String(w.label || "").trim().slice(0, 80) || u.hostname.replace(/^www\./, ""),
    selector,
    keyword: String(w.keyword || "").trim().slice(0, 100),
    interval,
    enabled: w.enabled !== false,
    added: w.added || now,
  };
}

function intervalLabel(min) {
  if (min < 60) return `every ${min} minutes`;
  if (min === 60) return "every hour";
  if (min < 1440) return `every ${min / 60} hours`;
  return "once a day";
}

// A short reason for a failed read
function errorText(err, status) {
  if (status === 403 || status === 401) return `The site refused the request (${status}); it may block automated reads`;
  if (status === 404 || status === 410) return `The page is gone (${status})`;
  if (status) return `The page answered ${status}`;
  if (err && err.name === "AbortError") return "The page took too long";
  return String((err && err.message) || err || "") || "Couldn't read the page";
}

module.exports = {
  MIN, DAY, INTERVALS, DEFAULT_INTERVAL, FAIL_NOTICE_AT, SUGGESTIONS,
  parseSelector, selectAll, extract, normLine, diffLines, keywords, keywordHits, summarize, compare,
  fingerprint, changeNote, failNote, ntfyMessage, waitMs, isDue, cleanWatch, intervalLabel, errorText, hash,
};
