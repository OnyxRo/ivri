// Lobbying data (ma_lobbying.db, built by servers/datasette/ma-lobbying/load.py)
// matched to ma_politics.db: contribution recipients to legislators, lobbied
// bill numbers to bills, and the lobbyist and client nodes for the network map.
// Pure functions only, so they can be tested without either database.

const SUFFIX = /\b(jr|sr|ii|iii|iv|esq|phd|md)\b\.?/gi;
const HONORIFIC = /^(rep|representative|sen|senator|hon|honorable|the honorable|mr|mrs|ms|dr|speaker|president)\.?\s+/i;

// Lowercase letters, digits and single spaces; "&" reads as "and"
function normName(s) {
  return String(s || "").toLowerCase().replace(/&/g, " and ").replace(SUFFIX, " ")
    .replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
}

// Committee wrappers around a candidate's name
const WRAPPERS = [
  /^(the\s+)?(committee|cmte|comm)\.?\s+(to\s+(re-?elect|elect)|for)\s+/i,
  /^(friends\s+of|citizens\s+for|people\s+for)\s+/i,
  /\s+(committee|cmte|for\s+(state\s+)?(senate|representative|state\s+rep|house))\.?$/i,
];

// "Comerford, Joanne M." / "Sen. Joanne M. Comerford" / "Committee to Elect Karen Spilka" -> { first, last }
function personParts(raw) {
  let s = String(raw || "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3; i++) for (const w of WRAPPERS) s = s.replace(w, "").trim();
  while (HONORIFIC.test(s)) s = s.replace(HONORIFIC, "");
  s = s.replace(SUFFIX, " ").replace(/\s+/g, " ").trim().replace(/[,\s]+$/, "");
  let first, last;
  if (s.includes(",")) {
    const [a, b] = s.split(",", 2);
    last = normName(a); first = normName(b);
  } else {
    const t = normName(s).split(" ").filter(Boolean);
    last = t.pop() || ""; first = t.join(" ");
  }
  return { first: (first || "").split(" ")[0] || "", last };
}

// Matcher from a recipient name to a legislator id. Needs the same last name
// and, when the record gives one, a first name or initial that fits. Ambiguous
// names (two members share a last name and nothing tells them apart) stay unmatched.
function legislatorMatcher(legislators) {
  const byLast = new Map();
  for (const l of legislators || []) {
    const p = personParts(l.name || l.label);
    // Last names with two words ("Di Zoglio") are indexed under both the full and final word
    const full = normName(l.name || l.label).split(" ");
    const keys = new Set([p.last, full.slice(-2).join(" ")]);
    for (const k of keys) {
      if (!k) continue;
      if (!byLast.has(k)) byLast.set(k, []);
      byLast.get(k).push({ id: l.id ?? l.member_code, first: p.first, all: full });
    }
  }
  const cache = new Map();
  return (name) => {
    if (!name) return null;
    if (cache.has(name)) return cache.get(name);
    const p = personParts(name);
    let cands = byLast.get(p.last) || [];
    if (p.first) {
      const exact = cands.filter((c) => c.first === p.first || c.all.includes(p.first));
      const initial = cands.filter((c) => c.first && c.first[0] === p.first[0] && (p.first.length === 1 || c.first.length === 1 || c.first.startsWith(p.first) || p.first.startsWith(c.first)));
      cands = exact.length ? exact : initial;
    }
    const ids = [...new Set(cands.map((c) => c.id))];
    const hit = ids.length === 1 ? ids[0] : null;
    cache.set(name, hit);
    return hit;
  };
}

// Bill references in free text: "H.1234", "S 56", "House Bill 4200", "HD.789" -> ["H1234", "S56", "H4200", "HD789"]
const BILL_RE = /\b(HD|SD|H|S|House|Senate)\s*(?:Bill|Docket|Doc|No)?\.?\s*(?:No\.?|#)?\s*(\d{1,5})\b/gi;
function billKeys(text) {
  const out = [];
  for (const m of String(text || "").matchAll(BILL_RE)) {
    const p = m[1].toUpperCase();
    const k = ({ HOUSE: "H", SENATE: "S" }[p] || p) + Number(m[2]);
    if (!out.includes(k)) out.push(k);
  }
  return out;
}
const billKey = (s) => billKeys(s)[0] || null;

// key ("H1234" or "HD1358") -> bill id, from bills with bill_number and docket_number
function billMatcher(bills) {
  const map = new Map();
  for (const b of bills || []) {
    for (const v of [b.bill_number, b.docket_number, b.id]) {
      const k = billKey(v);
      if (k && !map.has(k)) map.set(k, b.id);
    }
  }
  return (key) => map.get(billKey(key) || "") || null;
}

// Organisation key so "Kearney, Donovan & McGee, P.C." and "Kearney Donovan and McGee" meet
function orgKey(s) {
  return normName(s).replace(/\b(inc|incorporated|llc|llp|pc|p c|corp|corporation|co|company|ltd|the)\b/g, " ").replace(/\s+/g, " ").trim();
}

/*
Build lobbyist and client nodes around the members on screen.
  members        [{ id, label }]                    members already on the map
  legislators    [{ id, name }]                     everyone, for name matching
  contributions  [{ lobbyist_id, lobbyist_name, employer, recipient_name, member_code, amount }]
  ties           [{ lobbyist_id, client_id, client_name, entity_name }]  registrations, compensation and issues rows
  issues         [{ client_id, client_name, lobbyist_id, bill_key, bill_ref }]
  bills          [{ id, bill_number, docket_number }]
  sponsorsOf     (billId) => [{ sponsor_id, role }]
  opts           { minRecipients = 3, maxLobbyists = 60, showClients = true, maxClients = 60 }
Returns { nodes, links, stats }.
*/
function lobbyGraph({ members = [], legislators = [], contributions = [], ties = [], issues = [], bills = [], sponsorsOf = () => [], opts = {} } = {}) {
  const minR = Math.max(1, opts.minRecipients ?? 3);
  const maxL = Math.max(1, opts.maxLobbyists ?? 60);
  const maxC = Math.max(1, opts.maxClients ?? 60);
  const onScreen = new Set(members.map((m) => m.id));
  const match = legislatorMatcher(legislators.length ? legislators : members);
  const stats = { contributions: contributions.length, matched: 0, unmatched: 0, lobbyists: 0, clients: 0, billLinks: 0 };

  // Lobbyist -> members they gave to
  const lob = new Map();
  for (const c of contributions) {
    const mid = c.member_code || match(c.recipient_name);
    if (!mid) { stats.unmatched++; continue; }
    stats.matched++;
    if (!onScreen.has(mid)) continue;
    const id = c.lobbyist_id || "l:" + normName(c.lobbyist_name);
    if (!lob.has(id)) lob.set(id, { id, name: c.lobbyist_name, employer: c.employer || null, to: new Map(), total: 0 });
    const l = lob.get(id);
    if (!l.employer && c.employer) l.employer = c.employer;
    l.to.set(mid, (l.to.get(mid) || 0) + (+c.amount || 0));
    l.total += +c.amount || 0;
  }
  const kept = [...lob.values()].filter((l) => l.to.size >= minR)
    .sort((a, b) => b.to.size - a.to.size || b.total - a.total).slice(0, maxL);
  const nodes = [], links = [];
  for (const l of kept) {
    const nid = "lobbyist:" + l.id;
    nodes.push({ id: nid, label: l.name, kind: "lobbyist", employer: l.employer, recipients: l.to.size, total: l.total });
    for (const [mid, amount] of l.to) links.push({ source: nid, target: mid, weight: 0.15, amount, lobbyLink: true });
  }
  stats.lobbyists = kept.length;

  if (opts.showClients !== false) {
    const keptIds = new Set(kept.map((l) => l.id));
    const clients = new Map();
    const client = (id, name, kind) => {
      const key = id || "c:" + orgKey(name);
      if (!name && !id) return null;
      if (!clients.has(key)) clients.set(key, { id: key, name: name || key, kind, lobbyists: new Set(), members: new Map() });
      return clients.get(key);
    };
    // Lobbyist -> client from the Secretary's registrations, compensation and activity rows
    let anyTies = false;
    for (const t of ties) {
      if (!t.client_id && !t.client_name) continue;
      anyTies = true;
      if (!t.lobbyist_id || !keptIds.has(t.lobbyist_id)) continue;
      client(t.client_id, t.client_name, "client").lobbyists.add(t.lobbyist_id);
    }
    // Without registrations (OCPF only), the employer a lobbyist names stands in
    if (!anyTies) {
      for (const l of kept) {
        if (!l.employer || /^(self|self[- ]employed|none|n\/?a|retired)$/i.test(l.employer.trim())) continue;
        const c = client(null, l.employer, "employer");
        if (c) c.lobbyists.add(l.id);
      }
    }
    // Client -> lead sponsors of the bills it lobbied on
    const billOf = billMatcher(bills);
    for (const i of issues) {
      const keys = i.bill_key ? [i.bill_key] : billKeys(i.bill_ref);
      for (const k of keys) {
        const bid = billOf(k);
        if (!bid) continue;
        for (const s of sponsorsOf(bid) || []) {
          if (s.role === "cosponsor" || !onScreen.has(s.sponsor_id)) continue;
          const c = client(i.client_id, i.client_name, "client");
          if (!c) continue;
          if (!c.members.has(s.sponsor_id)) c.members.set(s.sponsor_id, new Set());
          c.members.get(s.sponsor_id).add(k);
        }
      }
    }
    const shown = [...clients.values()].filter((c) => c.lobbyists.size || c.members.size)
      .sort((a, b) => (b.lobbyists.size + b.members.size) - (a.lobbyists.size + a.members.size)).slice(0, maxC);
    for (const c of shown) {
      const nid = "client:" + c.id;
      nodes.push({ id: nid, label: c.name, kind: "client", clientKind: c.kind, lobbyists: c.lobbyists.size, members: c.members.size });
      for (const lid of c.lobbyists) links.push({ source: nid, target: "lobbyist:" + lid, weight: 0.3, clientLink: true });
      for (const [mid, ks] of c.members) { links.push({ source: nid, target: mid, weight: 0.25, bills: [...ks], billLink: true }); stats.billLinks++; }
    }
    stats.clients = shown.length;
  }
  return { nodes, links, stats };
}

module.exports = { normName, personParts, legislatorMatcher, billKeys, billKey, billMatcher, orgKey, lobbyGraph };
