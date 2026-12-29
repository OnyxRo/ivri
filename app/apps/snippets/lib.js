// The parts of Snippets that need no Electron: checking triggers, making
// snippets, and writing them as an Espanso match file.
const crypto = require("crypto");

const TRIGGER_RE = /^[A-Za-z0-9_-]+$/;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_TRIGGER = 40;
const MAX_TEXT = 20000;

// "/sig", "sig" or " /sig " all become "sig"
function cleanTrigger(t) {
  const s = String(t == null ? "" : t).trim().replace(/^\/+/, "");
  if (!s) throw new Error("Type a trigger word first");
  if (s.length > MAX_TRIGGER) throw new Error(`Keep the trigger under ${MAX_TRIGGER} characters`);
  if (!TRIGGER_RE.test(s)) throw new Error("Use only letters, numbers, dashes and underscores in the trigger");
  return s;
}

// Text is kept as typed, apart from Windows line endings
function cleanText(t) {
  const s = String(t == null ? "" : t).replace(/\r\n?/g, "\n");
  if (!s.trim()) throw new Error("Type the text the snippet should paste");
  if (s.length > MAX_TEXT) throw new Error("That snippet is too long");
  return s;
}

// Throws when another snippet (not `id`) already uses the trigger
function checkUnique(items, trigger, id) {
  const lower = trigger.toLowerCase();
  const other = items.find((s) => s.id !== id && String(s.trigger).toLowerCase() === lower);
  if (other) throw new Error(`/${trigger} is already a snippet`);
}

function newSnippet(trigger, text, vars) {
  const s = { id: crypto.randomUUID(), trigger: cleanTrigger(trigger), text: cleanText(text), at: new Date().toISOString() };
  if (vars && vars.length) s.vars = vars;
  return s;
}

// Shown only when the store is empty
function seeds() {
  return [
    newSnippet("sig", "Best,\nYour Name\nYour title\n(555) 555-0100"),
    newSnippet("date", "{{today}}", [{ name: "today", type: "date", params: { format: "%B %-d, %Y" } }]),
    newSnippet("shrug", "¯\\_(ツ)_/¯"),
  ];
}

function preview(text) {
  return String(text || "").replace(/\s+/g, " ").trim().slice(0, 120);
}

function search(items, q) {
  const s = String(q || "").trim().toLowerCase().replace(/^\//, "");
  if (!s) return items;
  return items.filter((x) => String(x.trigger).toLowerCase().includes(s) || String(x.text).toLowerCase().includes(s));
}

// ---------- YAML ----------

// Characters a block scalar can't hold (control characters, the Unicode
// line and paragraph separators, byte order marks); these get escaped in a
// double-quoted string. Written as code points to keep this file plain ASCII.
const unprintable = (c) => (c < 0x20 && c !== 0x09 && c !== 0x0a) || (c >= 0x7f && c <= 0x9f) ||
  c === 0x2028 || c === 0x2029 || c === 0xfeff || c === 0xfffe || c === 0xffff;
const hasUnprintable = (s) => { for (const ch of s) if (unprintable(ch.codePointAt(0))) return true; return false; };

function quote(s) {
  let out = '"';
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\t") out += "\\t";
    else if (c === 0x85) out += "\\N";
    else if (c === 0x2028) out += "\\L";
    else if (c === 0x2029) out += "\\P";
    else if (unprintable(c)) out += "\\u" + c.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}

// A value whose key sits at `parent` spaces, with block lines at `indent`.
// Multi-line text becomes a literal block scalar so it reads naturally in
// the file; everything else is quoted.
function scalar(s, indent, parent = indent - 2) {
  s = String(s);
  if (!s.includes("\n") || hasUnprintable(s) || !s.trim()) return quote(s);
  const pad = " ".repeat(indent);
  const keep = s.endsWith("\n");
  const body = keep ? s.slice(0, -1) : s;
  const lines = body.split("\n");
  // Leading spaces on the first real line would be read as indentation, so
  // say the indentation outright (YAML counts it from the key's column)
  const first = lines.find((l) => l.length > 0) || "";
  const indicator = /^\s/.test(first) ? String(indent - parent) : "";
  const head = "|" + indicator + (keep ? "+" : "-");
  return head + "\n" + lines.map((l) => (l.length ? pad + l : "")).join("\n");
}

function varYaml(v) {
  if (!v || !NAME_RE.test(v.name || "") || !NAME_RE.test(v.type || "")) throw new Error("A snippet variable needs a name and a type");
  let y = `      - name: ${v.name}\n        type: ${v.type}`;
  const params = v.params && typeof v.params === "object" ? Object.entries(v.params) : [];
  if (params.length) {
    y += "\n        params:";
    for (const [k, val] of params) {
      if (!NAME_RE.test(k)) throw new Error("A snippet variable has a bad setting name");
      y += `\n          ${k}: ${quote(val)}`;
    }
  }
  return y;
}

const HEADER = [
  "# Written by Ivri Snippets. Ivri rewrites this file whenever a snippet changes,",
  "# so add and edit these snippets in Ivri. Your other Espanso files are left alone.",
];

// The whole ivri.yml. Checks every trigger again, so a bad store can't
// produce a file Espanso would reject.
function toYaml(items) {
  const seen = new Set();
  const out = [...HEADER];
  if (!items.length) return out.concat("matches: []", "").join("\n");
  out.push("matches:");
  for (const s of items) {
    const trigger = cleanTrigger(s.trigger);
    const lower = trigger.toLowerCase();
    if (seen.has(lower)) throw new Error(`/${trigger} is used twice`);
    seen.add(lower);
    out.push(`  - trigger: ${quote("/" + trigger)}`, "    word: true", "    force_mode: clipboard", `    replace: ${scalar(cleanText(s.text), 6)}`);
    if (s.vars && s.vars.length) out.push("    vars:", ...s.vars.map(varYaml));
  }
  return out.join("\n") + "\n";
}

module.exports = { cleanTrigger, cleanText, checkUnique, newSnippet, seeds, preview, search, quote, scalar, toYaml, HEADER };
