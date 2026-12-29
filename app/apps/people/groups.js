// People folders: a named group of contacts. Someone is in a folder when
// they were added by hand or match one of its rules, unless they were taken
// out by hand. Membership is worked out on the fly, so contacts imported
// later join any folder whose rules they match. Pure functions, no Electron.

const RULE_KINDS = {
  emailEnds: "Email ends with",
  orgHas: "Company has",
};

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const fold = (s) => clean(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function newId(existing) {
  const ids = new Set(existing.map((g) => g.id));
  let id;
  do id = "g" + Math.random().toString(36).slice(2, 9); while (ids.has(id));
  return id;
}

function makeGroup(name, existing = []) {
  const n = clean(name).slice(0, 60);
  if (!n) throw new Error("A folder needs a name");
  if (existing.some((g) => fold(g.name) === fold(n))) throw new Error(`There's already a folder called ${n}`);
  return { id: newId(existing), name: n, rules: [], include: [], exclude: [] };
}

// "example.com", "@example.com" and "example.com " all mean the same rule
function makeRule(kind, value) {
  if (!(kind in RULE_KINDS)) throw new Error("Unknown kind of rule");
  let v = fold(value);
  if (kind === "emailEnds") v = v.replace(/\s/g, "");
  if (!v || v === "@") throw new Error("A rule needs something to match");
  return { kind, value: v };
}

function matchesRule(c, rule) {
  if (rule.kind === "emailEnds") {
    const v = rule.value;
    return c.emails.some((e) => {
      const em = fold(e.value);
      // A bare domain also covers its subdomains: senate.gov matches @mail.senate.gov, not @notsenate.gov
      if (v.startsWith("@") || v.includes("@")) return em.endsWith(v);
      return em.endsWith("@" + v) || em.endsWith("." + v);
    });
  }
  if (rule.kind === "orgHas") return fold(c.org).includes(rule.value) || fold(c.title).includes(rule.value);
  return false;
}

const byRule = (g, c) => g.rules.some((r) => matchesRule(c, r));

function isMember(g, c) {
  if (g.exclude.includes(c.id)) return false;
  return g.include.includes(c.id) || byRule(g, c);
}

const members = (g, list) => list.filter((c) => isMember(g, c));

// Put someone in. Clears an earlier "taken out", and only remembers them by
// hand when no rule already covers them.
function add(g, c) {
  const exclude = g.exclude.filter((id) => id !== c.id);
  const include = byRule(g, c) || g.include.includes(c.id) ? g.include : [...g.include, c.id];
  return { ...g, include, exclude };
}

// Take someone out. A rule would pull them back in, so they're also marked excluded.
function remove(g, c) {
  const include = g.include.filter((id) => id !== c.id);
  const exclude = byRule(g, c) && !g.exclude.includes(c.id) ? [...g.exclude, c.id] : g.exclude;
  return { ...g, include, exclude };
}

// Drop ids of contacts that no longer exist
function prune(g, list) {
  const ids = new Set(list.map((c) => c.id));
  return { ...g, include: g.include.filter((id) => ids.has(id)), exclude: g.exclude.filter((id) => ids.has(id)) };
}

const describeRule = (r) => `${RULE_KINDS[r.kind] || r.kind} ${r.value}`;

module.exports = { RULE_KINDS, makeGroup, makeRule, matchesRule, isMember, members, add, remove, prune, describeRule };
