// Contacts: parse Google Contacts exports (CSV, both the current and the
// older "Google CSV" header sets) and vCard (.vcf, 2.1 / 3.0 / 4.0), merge
// them into one list, and search it. Pure functions, no Electron.

// ---------- CSV ----------
// RFC 4180: quoted fields, doubled quotes, newlines inside quotes, CRLF or LF.
function parseCSV(text) {
  text = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === "") quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); if (row.length > 1 || row[0] !== "") rows.push(row); }
  return rows;
}

// Google joins several values in one cell with " ::: "
const splitMulti = (v) => String(v || "").split(/\s*:::\s*/).map((s) => s.trim()).filter(Boolean);

function fromGoogleCSV(text) {
  const rows = parseCSV(text);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  const col = (name) => head.indexOf(name);
  const pick = (r, ...names) => {
    for (const n of names) { const i = col(n); if (i >= 0 && r[i] && r[i].trim()) return r[i].trim(); }
    return "";
  };
  // Numbered columns: "E-mail 1 - Value", "Phone 2 - Value", "Organization 1 - Name"
  const numbered = (re) => head.map((h, i) => (re.test(h) ? i : -1)).filter((i) => i >= 0);
  // Plain spreadsheets (and Ivri's own export) use Email, Email 2, Phone, Phone 2
  const emailCols = numbered(/^(E-mail \d+ - Value|E-?mail( \d+)?)$/i);
  const phoneCols = numbered(/^(Phone \d+ - Value|Phone( \d+)?)$/i);
  const labelFor = (i) => (/ - Value$/.test(head[i]) ? head[i].replace(/ - Value$/, " - Label") : "");
  const typeFor = (i) => (/ - Value$/.test(head[i]) ? head[i].replace(/ - Value$/, " - Type") : "");

  const out = [];
  for (const r of rows.slice(1)) {
    const given = pick(r, "First Name", "Given Name");
    const middle = pick(r, "Middle Name", "Additional Name");
    const family = pick(r, "Last Name", "Family Name");
    let name = pick(r, "Name") || [given, middle, family].filter(Boolean).join(" ");
    const emails = [], phones = [];
    for (const i of emailCols) for (const v of splitMulti(r[i])) emails.push({ value: v, label: cleanLabel(r[col(labelFor(i))] || r[col(typeFor(i))]) });
    for (const i of phoneCols) for (const v of splitMulti(r[i])) phones.push({ value: v, label: cleanLabel(r[col(labelFor(i))] || r[col(typeFor(i))]) });
    const org = pick(r, "Organization Name", "Organization 1 - Name", "Company");
    const title = pick(r, "Organization Title", "Organization 1 - Title", "Title");
    const nickname = pick(r, "Nickname");
    if (!name) name = nickname || org || (emails[0] && emails[0].value) || (phones[0] && phones[0].value) || "";
    if (!name) continue;
    out.push(makeContact({ name, given, family, emails, phones, org, title, source: "google-csv" }));
  }
  return out;
}

// "* myContacts" and "* Other" are Google's group markers, not labels
function cleanLabel(l) {
  return String(l || "").replace(/^\*\s*/, "").split(/\s*:::\s*/)[0].trim().toLowerCase();
}

// ---------- vCard ----------
function unfold(text) {
  // Lines that start with a space or tab continue the previous line.
  // vCard 2.1 quoted-printable uses "=" at the end of a line instead.
  const lines = String(text).replace(/^﻿/, "").split(/\r\n|\r|\n/);
  const out = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1] += line.slice(1);
    else if (out.length && /;ENCODING=QUOTED-PRINTABLE/i.test(out[out.length - 1]) && /=$/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].slice(0, -1) + line;
    else out.push(line);
  }
  return out;
}

function decodeQP(s, charset) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "=" && /^[0-9A-F]{2}$/i.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else bytes.push(...Buffer.from(s[i], "utf8"));
  }
  const buf = Buffer.from(bytes);
  return /utf-?8/i.test(charset || "utf-8") ? buf.toString("utf8") : buf.toString("latin1");
}

const unescapeV = (s) => s.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
// Split on a separator that isn't escaped with a backslash
function splitUnescaped(s, sep) {
  const out = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && i + 1 < s.length) { cur += s[i] + s[i + 1]; i++; }
    else if (s[i] === sep) { out.push(cur); cur = ""; }
    else cur += s[i];
  }
  out.push(cur);
  return out;
}

function parseLine(line) {
  const colon = (() => {
    let q = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') q = !q;
      else if (line[i] === ":" && !q) return i;
    }
    return -1;
  })();
  if (colon < 0) return null;
  const left = line.slice(0, colon), value = line.slice(colon + 1);
  const [rawName, ...rawParams] = splitUnescaped(left, ";");
  const name = rawName.replace(/^item\d+\./i, "").toUpperCase();
  const params = {};
  const types = [];
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq < 0) { types.push(p.toLowerCase()); continue; } // vCard 2.1: TEL;CELL:...
    const k = p.slice(0, eq).toUpperCase(), v = p.slice(eq + 1).replace(/^"|"$/g, "");
    if (k === "TYPE") types.push(...v.toLowerCase().split(","));
    else params[k] = v;
  }
  let val = value;
  if (/quoted-printable/i.test(params.ENCODING || "")) val = decodeQP(val, params.CHARSET);
  return { name, params, types, value: val };
}

const LABEL_SKIP = new Set(["internet", "pref", "voice", "x400"]);
const labelOf = (types) => types.filter((t) => !LABEL_SKIP.has(t))[0] || "";

function fromVCard(text) {
  const out = [];
  let cur = null;
  for (const line of unfold(text)) {
    if (/^BEGIN:VCARD$/i.test(line.trim())) { cur = { fn: "", n: null, emails: [], phones: [], org: "", title: "", nickname: "" }; continue; }
    if (/^END:VCARD$/i.test(line.trim())) {
      if (cur) {
        const given = cur.n ? cur.n[1] : "", family = cur.n ? cur.n[0] : "";
        let name = cur.fn || (cur.n ? [cur.n[3], cur.n[1], cur.n[2], cur.n[0], cur.n[4]].filter(Boolean).join(" ") : "");
        if (!name) name = cur.nickname || cur.org || (cur.emails[0] && cur.emails[0].value) || (cur.phones[0] && cur.phones[0].value) || "";
        if (name) out.push(makeContact({ name, given, family, emails: cur.emails, phones: cur.phones, org: cur.org, title: cur.title, source: "vcard" }));
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const p = parseLine(line);
    if (!p) continue;
    switch (p.name) {
      case "FN": cur.fn = unescapeV(p.value).trim(); break;
      case "N": cur.n = splitUnescaped(p.value, ";").map((s) => unescapeV(s).trim()); break;
      case "NICKNAME": cur.nickname = unescapeV(p.value).trim(); break;
      case "EMAIL": if (p.value.trim()) cur.emails.push({ value: unescapeV(p.value).trim(), label: labelOf(p.types) }); break;
      case "TEL": {
        const v = unescapeV(p.value).trim().replace(/^tel:/i, "");
        if (v) cur.phones.push({ value: v, label: labelOf(p.types) });
        break;
      }
      case "ORG": cur.org = splitUnescaped(p.value, ";").map((s) => unescapeV(s).trim()).filter(Boolean).join(", "); break;
      case "TITLE": cur.title = unescapeV(p.value).trim(); break;
    }
  }
  return out;
}

// ---------- Contacts ----------
function initials(name) {
  const words = String(name).replace(/[^\p{L}\p{N}\s'-]/gu, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const first = [...words[0]][0] || "";
  const last = words.length > 1 ? [...words[words.length - 1]][0] || "" : ([...words[0]][1] || "");
  return (first + last).toUpperCase();
}

const digits = (s) => String(s || "").replace(/\D/g, "");

// Fields only some contacts have (from Google Contacts sync): kept as they
// are through merges and edits, and left out of the stored JSON when empty
const EXTRA = ["addresses", "birthday", "photo", "google"];

function makeContact({ name, given = "", family = "", emails = [], phones = [], org = "", title = "", source = "", ...rest }) {
  const seenE = new Set(), seenP = new Set();
  const em = emails.filter((e) => { const k = e.value.toLowerCase(); if (!k || seenE.has(k)) return false; seenE.add(k); return true; });
  const ph = phones.filter((p) => { const k = digits(p.value); if (!k || seenP.has(k)) return false; seenP.add(k); return true; });
  const c = { name: name.replace(/\s+/g, " ").trim(), given, family, emails: em, phones: ph, org, title, source, initials: initials(name) };
  for (const k of EXTRA) {
    const v = rest[k];
    if (v && (!Array.isArray(v) || v.length)) c[k] = v;
  }
  c.id = contactKey(c);
  return c;
}
const extras = (...from) => Object.fromEntries(EXTRA.map((k) => [k, from.map((c) => c && c[k]).find((v) => v && (!Array.isArray(v) || v.length))]));

// Same person if the first email matches, otherwise same name and first phone
function contactKey(c) {
  if (c.emails[0]) return "e:" + c.emails[0].value.toLowerCase();
  if (c.phones[0]) return "p:" + c.name.toLowerCase() + ":" + digits(c.phones[0].value).slice(-10);
  return "n:" + c.name.toLowerCase();
}

// Merge new contacts into existing ones. Fields from `incoming` fill gaps;
// emails and phones are combined.
function merge(existing, incoming) {
  const byKey = new Map(existing.map((c) => [c.id, c]));
  let added = 0, updated = 0;
  for (const c of incoming) {
    const old = byKey.get(c.id);
    if (!old) { byKey.set(c.id, c); added++; continue; }
    const next = makeContact({
      name: old.name || c.name, given: old.given || c.given, family: old.family || c.family,
      emails: [...old.emails, ...c.emails], phones: [...old.phones, ...c.phones],
      org: old.org || c.org, title: old.title || c.title, source: old.source,
      ...extras(old, c),
    });
    next.id = old.id;
    if (JSON.stringify(next) !== JSON.stringify(old)) updated++;
    byKey.set(old.id, next);
  }
  const list = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  return { list, added, updated };
}

// Guess the format from the file name, then from the content
// An edit from the People panel. Returns the new list, the edited contact
// (it keeps its id, so folders still find it) and the ids of other contacts
// merged into it because they shared one of its new emails.
const EMAIL_RX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function edit(c, list, { name, emails, phones, org, title } = {}) {
  const n = String(name ?? c.name).replace(/\s+/g, " ").trim();
  if (!n) throw new Error("A name is needed");
  const clean = (a) => [].concat(a || []).map((x) => String(x || "").trim()).filter(Boolean);
  const em = emails === undefined ? c.emails.map((e) => e.value) : clean(emails);
  const ph = phones === undefined ? c.phones.map((p) => p.value) : clean(phones);
  const bad = em.find((e) => !EMAIL_RX.test(e));
  if (bad) throw new Error(`"${bad}" isn't an email address`);
  if (ph.find((p) => digits(p).length < 3)) throw new Error("A phone number needs some digits");
  const lower = (v) => v.toLowerCase();
  const want = new Set(em.map(lower));
  const others = list.filter((o) => o.id !== c.id && o.emails.some((e) => want.has(lower(e.value))));
  const allE = [...c.emails, ...others.flatMap((o) => o.emails)], allP = [...c.phones, ...others.flatMap((o) => o.phones)];
  const label = (arr, v, key) => { const x = arr.find((y) => key(y.value) === key(v)); return x ? x.label || x.type || "" : ""; };
  const emails2 = [...em.map((v) => ({ value: v, label: label(allE, v, lower) })), ...others.flatMap((o) => o.emails).filter((e) => !want.has(lower(e.value)))];
  const phones2 = [...ph.map((v) => ({ value: v, label: label(allP, v, digits) })), ...others.flatMap((o) => o.phones)];
  const renamed = n !== c.name;
  const next = makeContact({
    name: n, given: renamed ? "" : c.given, family: renamed ? "" : c.family,
    emails: emails2, phones: phones2,
    org: String(org ?? c.org ?? "").trim() || others.map((o) => o.org).find(Boolean) || "",
    title: String(title ?? c.title ?? "").trim() || others.map((o) => o.title).find(Boolean) || "",
    source: c.source,
    ...extras(c, ...others),
  });
  next.id = c.id;
  const gone = new Set(others.map((o) => o.id));
  return { list: list.filter((x) => !gone.has(x.id)).map((x) => (x.id === c.id ? next : x)), contact: next, absorbed: [...gone] };
}

function parseContacts(text, fileName = "") {
  const t = String(text);
  if (/\.vcf$/i.test(fileName) || /^﻿?\s*BEGIN:VCARD/i.test(t)) return fromVCard(t);
  return fromGoogleCSV(t);
}

// One line under the name: organization and title, else email, else phone
function secondary(c) {
  const work = [c.title, c.org].filter(Boolean).join(", ");
  if (work) return work;
  if (c.emails[0]) return c.emails[0].value;
  if (c.phones[0]) return c.phones[0].value;
  return "";
}

const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Every word of the query has to match somewhere (name, email, phone, org,
// title). Name matches rank first, prefix matches before inner ones.
function search(list, query, limit = 50) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return list.slice(0, limit);
  const scored = [];
  for (const c of list) {
    const name = fold(c.name);
    const nameWords = name.split(/[\s-]+/);
    const others = [...c.emails.map((e) => fold(e.value)), fold(c.org), fold(c.title)];
    const phoneDigits = c.phones.map((p) => digits(p.value));
    let score = 0, ok = true;
    for (const w of words) {
      const wd = digits(w);
      let s = 0;
      if (name.startsWith(w)) s = 100;
      else if (nameWords.some((n) => n.startsWith(w))) s = 80;
      else if (name.includes(w)) s = 50;
      else if (others.some((o) => o.startsWith(w))) s = 40;
      else if (others.some((o) => o.includes(w))) s = 25;
      else if (wd.length >= 3 && wd.length === w.replace(/[\s()+.-]/g, "").length && phoneDigits.some((p) => p.includes(wd))) s = 30;
      if (!s) { ok = false; break; }
      score += s;
    }
    if (ok) scored.push({ c, score });
  }
  scored.sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name));
  return scored.slice(0, limit).map((x) => x.c);
}

// tel: links want digits and a leading plus only
const telHref = (phone) => "tel:" + String(phone).replace(/[^\d+]/g, "");
const mailHref = (email) => "mailto:" + encodeURIComponent(email).replace(/%40/g, "@");

// ---------- Export ----------
// A plain spreadsheet (CSV, opens in Excel or Google Sheets): one row per
// person, readable column names. Extra emails and phones get their own
// columns only when someone has them. It imports back into People.
const csvCell = (v) => { const s = String(v == null ? "" : v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

function toSheet(list, folderNames) {
  const nE = Math.max(1, ...list.map((c) => c.emails.length));
  const nP = Math.max(1, ...list.map((c) => c.phones.length));
  const head = ["Name", "Company", "Title"];
  for (let i = 1; i <= nE; i++) head.push(i === 1 ? "Email" : `Email ${i}`);
  for (let i = 1; i <= nP; i++) head.push(i === 1 ? "Phone" : `Phone ${i}`);
  if (folderNames) head.push("Folders");
  const rows = [head];
  for (const c of list) {
    const r = [c.name, c.org, c.title];
    for (let i = 0; i < nE; i++) r.push(c.emails[i] ? c.emails[i].value : "");
    for (let i = 0; i < nP; i++) r.push(c.phones[i] ? c.phones[i].value : "");
    if (folderNames) r.push(folderNames(c).join(", "));
    rows.push(r);
  }
  // The byte order mark tells Excel the file is UTF-8 (names with accents)
  return "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// Default export file name: "Ivri contacts 2026-11-05", plus the search
// term when there is one, cleaned of characters Windows won't allow
function exportName(stamp, query = "") {
  const term = String(query || "").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 60);
  return `Ivri contacts ${stamp}` + (term ? ` ${term}` : "");
}

module.exports = { edit, parseCSV, fromGoogleCSV, fromVCard, parseContacts, merge, search, secondary, initials, makeContact, telHref, mailHref, digits, toSheet, exportName };
