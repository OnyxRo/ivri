// Email addresses for State House staff and members.
//
// A staff person's address comes from the user's People contacts when one of
// them has a Legislature address under the same name (read only). Otherwise
// it's built from the Legislature's standard format, first.last@mahouse.gov or
// first.last@masenate.gov, and marked as not checked. Members use
// legislators.email from malegislature.gov.
const { NICK } = require("./staff");

const LEG_DOMAIN = /@(mahouse|masenate|malegislature)\.gov$/i;
const SUFFIX = /^(jr|sr|ii|iii|iv|v|esq)$/i;
const strip = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "");
// Comparable form of one name part: letters only, lowercase
const fold = (s) => strip(s).toLowerCase().replace(/[^a-z]/g, "");

// The first given name: initials and suffixes dropped ("J. Michael" -> Michael,
// "Donald III" -> Donald, "Matthew Reese Mobley" -> Matthew)
function firstName(first) {
  const parts = strip(first).replace(/[.,]/g, " ").split(/\s+/).filter((w) => w && !SUFFIX.test(w));
  const full = parts.filter((w) => w.replace(/-/g, "").length > 1);
  return (full[0] || parts[0] || "").replace(/[^A-Za-z-]/g, "");
}
// The family name as one email part: suffixes, apostrophes, periods and spaces
// dropped, hyphens kept ("O'Connor" -> OConnor, "Donovan Noonan" -> DonovanNoonan,
// "Farley-Bouvier" stays)
function lastName(last) {
  const parts = strip(last).replace(/[,]/g, " ").split(/\s+/).filter((w) => w && !SUFFIX.test(w.replace(/\./g, "")));
  return parts.join("").replace(/[^A-Za-z-]/g, "").replace(/^-+|-+$/g, "");
}

const domainOf = (chamber) => (/^sen/i.test(chamber || "") ? "masenate.gov" : "mahouse.gov");

function standardEmail(first, last, chamber) {
  const f = firstName(first), l = lastName(last);
  if (!f || !l) return null;
  return `${f}.${l}@${domainOf(chamber)}`;
}

// Which chamber's mail system a directory row's person is on. Member office
// staff work for the member's chamber. Committee staff: the directory's chamber
// when it names one, then their latest payroll chamber, then the office they
// also work in ("State Sen. ..."), then the House (most joint committee staff
// in the directory are on the House side).
function staffChamber(row) {
  const ch = row.chamber;
  if (/^(House|Senate)$/.test(ch || "")) return ch;
  if (/^(House|Senate)$/.test(row.payroll_chamber || "")) return row.payroll_chamber;
  if (/\bSen\./.test(row.also_office || "")) return "Senate";
  return "House";
}

// Split a contact name ("Natalie - Rep. Higgins", "Kaitlin McKenzie") or an
// email local part ("kate.lipper-garabedian") into folded first and last
function contactName(c) {
  let name = String(c.name || "");
  if (!name || name.includes("@")) name = String(c.email || "").split("@")[0].replace(/[._]+/g, " ");
  const words = strip(name).replace(/\b(rep|sen|senator|representative)\b\.?/gi, " ")
    .split(/[\s,]+/).map((w) => w.replace(/[^A-Za-z'-]/g, "")).filter((w) => w && !SUFFIX.test(w));
  if (words.length < 2) return null;
  return { first: fold(words[0]), last: fold(words[words.length - 1]) };
}

// contacts: [{ name, email }] (People search rows). Only Legislature addresses count.
function contactIndex(contacts) {
  const byName = new Map(), byEmail = new Map();
  for (const c of contacts || []) {
    const email = String(c.email || "").trim();
    if (!LEG_DOMAIN.test(email)) continue;
    byEmail.set(email.toLowerCase(), email);
    const n = contactName({ name: c.name, email });
    if (!n) continue;
    const key = `${n.first}|${n.last}`;
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(email);
  }
  return { byName, byEmail };
}

// Every folded first name that means the same person (Tim and Timothy)
function firstForms(first) {
  const f = fold(firstName(first));
  const out = new Set([f]);
  for (const w of (NICK[f] || "").split(" ")) if (w) out.add(w);
  for (const [nick, full] of Object.entries(NICK)) if (full.split(" ").includes(f)) out.add(nick);
  return out;
}

// { email, source } for one person ({ first, last, chamber }). source is
// "contacts" (a People contact has it) or "standard" (built, not checked).
function emailFor(person, index) {
  const std = standardEmail(person.first, person.last, person.chamber);
  if (index) {
    if (std && index.byEmail.has(std.toLowerCase())) return { email: index.byEmail.get(std.toLowerCase()), source: "contacts" };
    const last = fold(lastName(person.last));
    const want = domainOf(person.chamber);
    for (const f of firstForms(person.first)) {
      const hits = index.byName.get(`${f}|${last}`);
      if (!hits) continue;
      return { email: hits.find((e) => e.toLowerCase().endsWith(want)) || hits[0], source: "contacts" };
    }
  }
  return std ? { email: std, source: "standard" } : { email: null, source: null };
}

// Split "Abreu, Irondina Reis" when the directory has no first and last columns
function splitName(name) {
  const s = String(name || "");
  if (s.includes(",")) { const [last, ...rest] = s.split(","); return { first: rest.join(" ").trim(), last: last.trim() }; }
  const w = s.trim().split(/\s+/);
  return { first: w[0] || "", last: w.slice(1).join(" ") };
}

// Fill in emails on a Beacon result in place: legislator().office.staff,
// committee().staff and committee().members. Staff rows carry first, last and
// chamber from the worker.
function addEmails(result, index) {
  const staffList = [...(result?.office?.staff || []), ...(result?.staff || [])];
  for (const p of staffList) {
    const r = emailFor(p, index);
    p.email = r.email; p.emailSource = r.source;
  }
  return result;
}

// One mailto: for a list of addresses (blank ones dropped)
const mailtoAll = (emails, subject) => {
  const list = [...new Set((emails || []).filter(Boolean))];
  if (!list.length) return null;
  return `mailto:${list.join(",")}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;
};

module.exports = { standardEmail, firstName, lastName, staffChamber, contactIndex, contactName, emailFor, addEmails, splitName, mailtoAll, LEG_DOMAIN };
