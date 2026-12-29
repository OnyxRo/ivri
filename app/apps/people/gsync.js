// Google Contacts sync: turn People API persons into People contacts and
// merge them into the list. Pure functions, no network or Electron (the
// google service fetches the pages, the people service stores the result).
//
// A synced contact carries google: { rn, etag, groups, seen }. `rn` is
// Google's resourceName ("people/c123"). `seen` is what Google said last
// time, so a field you changed in Ivri (it no longer matches `seen`) is kept,
// and a field you didn't touch follows Google. Read only: nothing here is
// ever sent back to Google.
const contacts = require("./contacts");

const PERSON_FIELDS = "names,emailAddresses,phoneNumbers,organizations,addresses,birthdays,photos,memberships";

const lc = (s) => String(s || "").trim().toLowerCase();
const phoneKey = (v) => { const d = contacts.digits(v); return d.length >= 7 ? d.slice(-10) : ""; };
const addrKey = (v) => lc(v).replace(/\s+/g, " ");
const label = (x) => lc(x.formattedType || x.type);
// Google marks one value of each kind as primary; put it first
const primaryFirst = (arr) => [...(arr || [])].sort((a, b) => Number(!!(b.metadata && b.metadata.primary)) - Number(!!(a.metadata && a.metadata.primary)));

function birthdayOf(list) {
  for (const b of primaryFirst(list)) {
    const d = b.date;
    if (d && d.month && d.day) {
      const md = `${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
      return d.year ? `${String(d.year).padStart(4, "0")}-${md}` : `--${md}`;
    }
    if (b.text) return String(b.text).trim();
  }
  return "";
}

function addressText(a) {
  if (a.formattedValue) return String(a.formattedValue).replace(/\s*\n\s*/g, ", ").trim();
  return [a.streetAddress, a.extendedAddress, a.city, [a.region, a.postalCode].filter(Boolean).join(" "), a.country].map((s) => String(s || "").trim()).filter(Boolean).join(", ");
}

// One People API person to plain fields, or null when there's nothing to
// show. A person Google reports as deleted comes back as { rn, deleted }.
function fromPerson(p) {
  if (!p || !p.resourceName) return null;
  const rn = String(p.resourceName);
  if (p.metadata && p.metadata.deleted) return { rn, deleted: true };
  const n = primaryFirst(p.names)[0] || {};
  const emails = primaryFirst(p.emailAddresses).filter((e) => e.value).map((e) => ({ value: String(e.value).trim(), label: label(e) }));
  const phones = primaryFirst(p.phoneNumbers).filter((x) => x.value || x.canonicalForm).map((x) => ({ value: String(x.value || x.canonicalForm).trim(), label: label(x) }));
  const o = primaryFirst(p.organizations)[0] || {};
  const addresses = primaryFirst(p.addresses).map((a) => ({ value: addressText(a), label: label(a) })).filter((a) => a.value);
  const photo = (primaryFirst(p.photos).find((x) => x.url && !x.default) || {}).url || "";
  const groups = (p.memberships || []).map((m) => m.contactGroupMembership && m.contactGroupMembership.contactGroupResourceName).filter(Boolean);
  const given = String(n.givenName || "").trim(), family = String(n.familyName || "").trim();
  const org = String(o.name || "").trim(), title = String(o.title || "").trim();
  const name = String(n.displayName || "").trim() || [n.honorificPrefix, given, n.middleName, family, n.honorificSuffix].map((s) => String(s || "").trim()).filter(Boolean).join(" ")
    || org || (emails[0] && emails[0].value) || (phones[0] && phones[0].value) || "";
  if (!name) return null;
  return { rn, etag: p.etag || "", name, given, family, emails, phones, org, title, addresses, birthday: birthdayOf(p.birthdays), photo, groups };
}

// What Google said, kept on the contact to tell your edits from Google's
const snapshot = (g) => ({
  name: g.name, org: g.org, title: g.title, birthday: g.birthday, photo: g.photo,
  emails: g.emails.map((e) => e.value), phones: g.phones.map((p) => p.value), addresses: g.addresses.map((a) => a.value),
});

// Three-way merge of a list of { value, label }: values Google dropped since
// last time go, values Google added come in, anything you added stays.
function mergeList(local, before, now, key) {
  const gone = new Set(before.map(key).filter((k) => !now.some((x) => key(x.value) === k)));
  const kept = (local || []).filter((x) => !gone.has(key(x.value)));
  const have = new Set(kept.map((x) => key(x.value)));
  return [...kept, ...now.filter((x) => !have.has(key(x.value)))];
}
// One field: Google's value unless you changed it in Ivri
const pick = (local, before, now, linked) => (!local ? now : linked && local === before ? now : local);

function mergeInto(c, g) {
  const s = c.google && c.google.seen;
  const linked = !!s;
  const was = s || { emails: [], phones: [], addresses: [] };
  const name = pick(c.name, was.name, g.name, linked) || c.name;
  const fromGoogle = name === g.name && name !== c.name;
  const next = contacts.makeContact({
    name,
    given: fromGoogle ? g.given : c.given || g.given,
    family: fromGoogle ? g.family : c.family || g.family,
    emails: mergeList(c.emails, was.emails, g.emails, lc),
    phones: mergeList(c.phones, was.phones, g.phones, phoneKey),
    org: pick(c.org, was.org, g.org, linked),
    title: pick(c.title, was.title, g.title, linked),
    source: c.source,
    addresses: mergeList(c.addresses || [], was.addresses || [], g.addresses, addrKey),
    birthday: pick(c.birthday || "", was.birthday, g.birthday, linked),
    photo: pick(c.photo || "", was.photo, g.photo, linked),
    google: { rn: g.rn, etag: g.etag, groups: g.groups, seen: snapshot(g) },
  });
  next.id = c.id;
  return next;
}

// Did you change this contact in Ivri since Google last sent it?
function editedHere(c) {
  const s = c.google && c.google.seen;
  if (!s) return true;
  const same = (a, b, key) => a.length === b.length && a.every((x, i) => key(x) === key(b[i]));
  return c.name !== s.name || (c.org || "") !== (s.org || "") || (c.title || "") !== (s.title || "")
    || !same(c.emails.map((e) => e.value), s.emails || [], lc) || !same(c.phones.map((p) => p.value), s.phones || [], phoneKey);
}

// Merge one sync's worth of persons into the list.
//   full: this was a complete pull (no sync token), so a linked contact that
//         wasn't in it was deleted in Google
//   hidden: resourceNames you deleted in Ivri; they aren't brought back
// A contact gone from Google is deleted here too when it came from Google
// and you never changed it; otherwise it stays, unlinked.
function apply(list, persons, { full = false, hidden = [] } = {}) {
  const skip = new Set(hidden);
  let out = list.slice();
  const pos = new Map(out.map((c, i) => [c.id, i]));
  const byRn = new Map(out.filter((c) => c.google && c.google.rn).map((c) => [c.google.rn, c.id]));
  // Contacts not linked to Google yet, by email, phone and exact name
  const byEmail = new Map(), byPhone = new Map(), byName = new Map();
  for (const c of out) {
    if (c.google && c.google.rn) continue;
    for (const e of c.emails) if (!byEmail.has(lc(e.value))) byEmail.set(lc(e.value), c.id);
    for (const p of c.phones) { const k = phoneKey(p.value); if (k && !byPhone.has(k)) byPhone.set(k, c.id); }
    const n = lc(c.name);
    byName.set(n, byName.has(n) ? null : c.id); // two people with one name: don't guess
  }
  const claimed = new Set();
  const free = (id) => (id && !claimed.has(id) && pos.has(id) ? id : null);
  const ids = new Set(out.map((c) => c.id));
  const seenRn = new Set();
  const gone = [];
  let added = 0, updated = 0, linked = 0;

  for (const p of persons) {
    const g = fromPerson(p);
    if (!g) continue;
    if (g.deleted) { gone.push(g.rn); continue; }
    seenRn.add(g.rn);
    if (skip.has(g.rn)) continue;
    let id = byRn.get(g.rn);
    if (id && !pos.has(id)) id = null;
    let isNew = false;
    if (!id) {
      id = g.emails.map((e) => free(byEmail.get(lc(e.value)))).find(Boolean)
        || g.phones.map((x) => free(byPhone.get(phoneKey(x.value)))).find(Boolean)
        || free(byName.get(lc(g.name)));
      isNew = !!id;
    }
    if (id) {
      claimed.add(id);
      const i = pos.get(id);
      const next = mergeInto(out[i], g);
      if (isNew) linked++;
      else if (JSON.stringify(next) !== JSON.stringify(out[i])) updated++;
      out[i] = next;
      byRn.set(g.rn, id);
      continue;
    }
    const c = contacts.makeContact({ ...g, source: "google", google: { rn: g.rn, etag: g.etag, groups: g.groups, seen: snapshot(g) } });
    if (ids.has(c.id)) c.id = "g:" + g.rn;
    ids.add(c.id);
    pos.set(c.id, out.length);
    out.push(c);
    byRn.set(g.rn, c.id);
    claimed.add(c.id);
    added++;
  }

  // An empty full pull is more likely a hiccup than everyone deleted
  if (full && seenRn.size) for (const [rn] of byRn) if (!seenRn.has(rn)) gone.push(rn);
  let removed = 0, unlinked = 0;
  const drop = new Set();
  for (const rn of gone) {
    const id = byRn.get(rn);
    const i = id != null ? pos.get(id) : undefined;
    if (i === undefined || drop.has(id)) continue;
    const c = out[i];
    if (!c.google || c.google.rn !== rn) continue;
    if (c.source === "google" && !editedHere(c)) { drop.add(id); removed++; }
    else { const { google, ...rest } = c; out[i] = rest; unlinked++; }
  }
  out = out.filter((c) => !drop.has(c.id));
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  return { list: out, added, updated, linked, removed, unlinked, removedIds: [...drop] };
}

module.exports = { PERSON_FIELDS, fromPerson, apply, mergeInto, editedHere };
