// My Network: your People contacts on Beacon's network map, with you at the
// center and each contact linked to the legislators, committees and State
// House offices they work for or with. Everything is worked out here, on this
// computer, from the contacts (read through People, never written) and the
// database (members, committees and the ma_staff directory).
//
// A contact is linked when one of these fits, each with a confidence and a
// reason the map shows on hover:
//   - one of their emails is a member's official address
//   - their name matches someone in the State House staff directory, and they
//     have a Legislature address (the staff person's office says which member,
//     committee or chamber office they work in)
//   - their name, company, title or a People folder they're in says "Rep. X",
//     "Senator X" or "Office of Representative X"
//   - their company, title or folder names a committee
// Contacts nothing fits are left off the map and only counted.
const { nameScore, committeeScore, NICK } = require("./staff");
const { contactName, standardEmail, LEG_DOMAIN } = require("./emails");

const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");
const branchOf = (b) => (/^sen/i.test(b || "") ? "Senate" : "House");
const chamberOfEmail = (e) => (/@masenate\.gov$/i.test(e) ? "Senate" : /@mahouse\.gov$/i.test(e) ? "House" : null);
// Federal offices ("Sen. Markey", someone@markey.senate.gov) aren't state legislators
const FEDERAL = /@([a-z-]+\.)?(senate|house)\.gov$|@mail\.house\.gov$/i;

const LEVELS = [[0.85, "high"], [0.6, "medium"], [0, "low"]];
const level = (c) => LEVELS.find(([min]) => c >= min)[1];

// Every folded first name that means the same person (Tim and Timothy)
function firstForms(first) {
  const f = fold(first);
  const out = new Set([f]);
  for (const w of (NICK[f] || "").split(" ")) if (w) out.add(w);
  for (const [nick, full] of Object.entries(NICK)) if (full.split(" ").includes(f)) out.add(nick);
  return out;
}

// "Rep. Higgins", "Representative Natalie Higgins", "Office of Senator Jo Comerford",
// "State Sen. Cindy Friedman": the chamber and the one or two words after it
const TITLE_RE = /\b(state\s+)?(rep|reps|representative|sen|senator)\b\.?\s+([A-Za-z][A-Za-z'’.-]*)(?:\s+([A-Za-z][A-Za-z'’-]*))?/gi;
const STOP = new Set(["office", "of", "the", "and", "for", "at", "staff", "district", "aide", "team"]);
function titleMentions(text) {
  const out = [];
  for (const m of String(text || "").matchAll(TITLE_RE)) {
    const chamber = /^rep/i.test(m[2]) ? "House" : "Senate";
    const words = [m[3], m[4]].filter(Boolean).map((w) => w.replace(/[.’']+$/g, "").replace(/['’]s$/i, "")).filter((w) => w && !STOP.has(w.toLowerCase()));
    if (words.length) out.push({ chamber, words, text: m[0].trim() });
  }
  return out;
}

// The member a "Rep. X" mention means: the best name fit in that chamber, if
// only one member fits that well. "Rep. Higgins" (last name only) is one step
// less sure than "Rep. Natalie Higgins".
function memberFromMention(mention, members) {
  const peers = members.filter((m) => branchOf(m.branch) === mention.chamber);
  const tries = mention.words.length > 1 ? [mention.words.join(" "), mention.words[mention.words.length - 1], mention.words[0]] : [mention.words[0]];
  for (const name of tries) {
    const scored = peers.map((m) => ({ m, s: nameScore(m.name, name) })).filter((x) => x.s > 0);
    if (!scored.length) continue;
    const best = Math.max(...scored.map((x) => x.s));
    const top = scored.filter((x) => x.s === best);
    if (top.length !== 1) return null; // two members fit as well: don't guess
    const full = name.includes(" ") && best >= 3;
    return { member: top[0].m, confidence: full ? 0.8 : 0.65 };
  }
  return null;
}

// The committee a piece of text names ("Joint Committee on Housing"), when it
// says committee and its subject words match one committee's
function committeeFromText(text, committees) {
  if (!/committee/i.test(text || "")) return null;
  let best = null, bestScore = 0;
  for (const c of committees) {
    const s = committeeScore({ full_name: c.name, branch: c.branch }, text);
    if (s > bestScore) { best = c; bestScore = s; }
  }
  if (!best || bestScore < 0.75) return null;
  return { committee: best, confidence: bestScore >= 0.99 ? 0.8 : 0.7 };
}

// Staff directory people with this contact's name. Ignores middle names and
// takes nicknames (Tim for Timothy).
function staffByName(person, staff) {
  if (!person) return [];
  const firsts = firstForms(person.first);
  return staff.filter((s) => fold(s.last) === person.last && firsts.has(fold(String(s.first || "").split(/\s+/)[0])));
}

// contacts: [{ id, name, org, title, emails: [string], folders: [string] }]
// base: {
//   members: [{ code, name, branch, district, party, email, leader }],
//   committees: [{ code, name, branch }],
//   staff: [{ name, first, last, title, office, kind, chamber, member, committee }]
//     kind is "member office", "committee" or "chamber office"; member and
//     committee are the codes of the office's member or committee, when known
// }
// opts.minConfidence (0 to 1) drops weaker links.
function matchContacts(contacts, base, { minConfidence = 0 } = {}) {
  const members = base.members || [], committees = base.committees || [], staff = base.staff || [];
  const memberByCode = new Map(members.map((m) => [m.code, m]));
  const committeeByCode = new Map(committees.map((c) => [c.code, c]));
  const memberByEmail = new Map(members.filter((m) => m.email).map((m) => [String(m.email).toLowerCase(), m]));

  const nodes = new Map(), links = [], matched = [];
  const counts = { contacts: 0, matched: 0, unmatched: 0, legAddress: 0, legUnmatched: 0, high: 0, medium: 0, low: 0, links: 0 };
  const memberNode = (m) => ({ id: m.code, label: m.name, kind: "member", party: /^Dem/i.test(m.party || "") ? "D" : /^Rep/i.test(m.party || "") ? "R" : "O",
    branch: m.branch, district: m.district, leader: m.leader || null, cluster: -1, contacts: 0 });
  const targetNode = (t) => {
    if (!nodes.has(t.id)) {
      if (t.kind === "member") nodes.set(t.id, memberNode(t.member));
      else if (t.kind === "committee") nodes.set(t.id, { id: t.id, label: t.committee.name.replace(/^(Joint|House|Senate) Committee on (the )?/i, ""), fullName: t.committee.name, kind: "committee", code: t.committee.code, branch: t.committee.branch, cluster: -1, contacts: 0 });
      else nodes.set(t.id, { id: t.id, label: t.office, kind: "office", chamber: t.chamber || null, cluster: -1, contacts: 0 });
    }
    return nodes.get(t.id);
  };

  for (const c of contacts || []) {
    counts.contacts++;
    const emails = (c.emails || []).map((e) => String(e || "").trim()).filter(Boolean);
    const legEmails = emails.filter((e) => LEG_DOMAIN.test(e));
    if (legEmails.length) counts.legAddress++;
    const federal = emails.some((e) => FEDERAL.test(e) && !LEG_DOMAIN.test(e));
    const found = new Map(); // target id -> { target, confidence, reasons }
    const add = (target, confidence, reason) => {
      const hit = found.get(target.id);
      if (!hit) { found.set(target.id, { target, confidence, reasons: [reason] }); return; }
      if (hit.reasons.includes(reason)) return;
      hit.reasons.push(reason);
      // A second, separate reason makes it more likely
      hit.confidence = Math.min(0.99, Math.max(hit.confidence, confidence) + 0.05);
    };
    const asMember = (m) => ({ id: m.code, kind: "member", member: m });

    // 1. A member's official address
    for (const e of emails) {
      const m = memberByEmail.get(e.toLowerCase());
      if (m) add(asMember(m), 0.97, `Uses ${m.name}'s official address (${e})`);
    }

    // 2. The State House staff directory, for contacts with a Legislature address
    if (legEmails.length) {
      const person = contactName({ name: c.name, email: legEmails[0] });
      for (const s of staffByName(person, staff)) {
        const std = standardEmail(s.first, s.last, s.chamber);
        const exact = std && legEmails.some((e) => e.toLowerCase() === std.toLowerCase());
        // Committee and chamber office staff can be on either mail system
        const sameChamber = s.kind !== "member office" || legEmails.some((e) => chamberOfEmail(e) === s.chamber);
        const confidence = exact ? 0.95 : sameChamber ? 0.85 : 0.7;
        const how = exact ? "and their email is that person's address" : sameChamber ? `and they have a ${s.chamber || "Legislature"} address` : "but their address is on the other chamber's mail system";
        const reason = `Same name as ${s.title ? `the ${s.title}` : "staff"} in ${s.office} (State House staff directory), ${how}`;
        if (s.kind === "member office" && memberByCode.has(s.member)) add(asMember(memberByCode.get(s.member)), confidence, reason);
        else if (s.kind === "committee" && committeeByCode.has(s.committee)) add({ id: "committee:" + s.committee, kind: "committee", committee: committeeByCode.get(s.committee) }, confidence, reason);
        else if (s.office) add({ id: "office:" + s.office, kind: "office", office: s.office, chamber: s.chamber }, confidence, reason);
      }
    }

    // 3. "Rep. X" or "Senator X" in their name, company, title or folders
    // 4. A committee in their company, title or folders
    if (!federal) {
      const fields = [["name", c.name], ["company", c.org], ["title", c.title], ...(c.folders || []).map((f) => ["folder", f])];
      for (const [field, text] of fields) {
        if (!text) continue;
        const where = field === "folder" ? `In your People folder "${text}"` : `Their ${field} says`;
        for (const mention of titleMentions(text)) {
          const r = memberFromMention(mention, members);
          if (!r) continue;
          // A Legislature address on the same chamber backs it up
          const backed = legEmails.some((e) => chamberOfEmail(e) === mention.chamber);
          add(asMember(r.member), Math.min(0.95, r.confidence + (backed ? 0.1 : 0) - (field === "folder" ? 0.1 : 0)),
            field === "folder" ? `${where}, which names ${r.member.name}` : `${where} "${mention.text}"${backed ? `, and they have a ${mention.chamber} address` : ""}`);
        }
        const cm = field === "name" ? null : committeeFromText(text, committees);
        if (cm) add({ id: "committee:" + cm.committee.code, kind: "committee", committee: cm.committee }, cm.confidence - (field === "folder" ? 0.1 : 0),
          field === "folder" ? `${where}, which names the ${cm.committee.name}` : `${where} "${text}"`);
      }
    }

    const kept = [...found.values()].filter((f) => f.confidence >= minConfidence).sort((a, b) => b.confidence - a.confidence);
    if (!kept.length) {
      counts.unmatched++;
      if (legEmails.length) counts.legUnmatched++;
      continue;
    }
    counts.matched++;
    const best = kept[0].confidence;
    counts[level(best)]++;
    const cid = "contact:" + c.id;
    nodes.set(cid, { id: cid, label: c.name || legEmails[0] || "Contact", kind: "contact", contactId: c.id, org: c.org || "", title: c.title || "",
      confidence: +best.toFixed(2), level: level(best), cluster: -1 });
    links.push({ source: "me", target: cid, meLink: true, weight: best });
    for (const f of kept) {
      const t = targetNode(f.target);
      t.contacts++;
      links.push({ source: cid, target: t.id, contactLink: true, weight: f.confidence, confidence: +f.confidence.toFixed(2), level: level(f.confidence), reasons: f.reasons });
      counts.links++;
    }
    matched.push({ id: c.id, node: cid, name: c.name, confidence: +best.toFixed(2), level: level(best), targets: kept.map((f) => f.target.id) });
  }

  const me = { id: "me", label: "You", kind: "me", cluster: -1, contacts: counts.matched };
  const all = [me, ...nodes.values()];
  // Contacts and members get a degree so the map's sizing works as it does elsewhere
  const degree = new Map();
  for (const l of links) for (const id of [l.source, l.target]) degree.set(id, (degree.get(id) || 0) + 1);
  for (const n of all) n.degree = degree.get(n.id) || 0;
  matched.sort((a, b) => b.confidence - a.confidence || String(a.name).localeCompare(String(b.name)));
  return {
    nodes: all, links, clusters: [], between: [], matched, counts,
    explain: "Each line from a contact is a reason to think they work for or with that member, committee or office. Hover a line to see the reason.",
  };
}

// What matchContacts needs from the database, read in the query worker.
// all(sql) runs a query; sitting is the SQL that keeps sitting members;
// directory is the ma_staff directory rows (staff.js staffDb), or [].
// Each directory office is given to the member or committee it fits best,
// the same way member and committee pages pick their staff.
function readBase({ all, sitting = "1", directory = [] }) {
  const { staffChamber, splitName } = require("./emails");
  const members = all(`select l.member_code code, l.name, l.branch, l.district, l.party, l.email,
    (select group_concat(position, ', ') from leadership x where x.member_code = l.member_code) leader
    from legislators l where ${sitting}`).map((m) => ({ ...m, leader: m.leader || null }));
  let committees;
  try { committees = all("select code, full_name name, branch from committees where current = 1"); }
  catch { committees = all("select code, full_name name, branch from committees"); }

  // Member offices: the office name is the legislator as the directory writes it
  const officeMember = new Map();
  const officeNames = new Map();
  for (const r of directory) if (r.office_kind === "member office" && r.legislator) officeNames.set(r.legislator, r.chamber);
  for (const [name, chamber] of officeNames) {
    const peers = members.filter((m) => !chamber || branchOf(m.branch) === chamber);
    const scored = peers.map((m) => ({ m, s: nameScore(m.name, name) })).filter((x) => x.s > 0);
    if (!scored.length) continue;
    const best = Math.max(...scored.map((x) => x.s));
    const top = scored.filter((x) => x.s === best);
    if (top.length === 1) officeMember.set(name, top[0].m.code);
  }
  // Committee offices: the best-fitting committee, if it shares most subject words
  const officeCommittee = new Map();
  for (const r of directory) {
    if (r.office_kind !== "committee" || !r.office || officeCommittee.has(r.office)) continue;
    let best = null, bestScore = 0;
    for (const c of committees) {
      const s = committeeScore({ full_name: c.name, branch: c.branch }, r.office);
      if (s > bestScore) { best = c; bestScore = s; }
    }
    officeCommittee.set(r.office, best && bestScore >= 0.75 ? best.code : null);
  }

  const staff = directory.map((r) => {
    const parts = r.first_name && r.last_name ? { first: r.first_name, last: r.last_name } : splitName(r.name);
    return {
      name: r.name, first: parts.first, last: parts.last, title: r.title || "", office: r.office || "", kind: r.office_kind,
      chamber: r.office_kind === "member office" ? r.chamber : staffChamber(r),
      member: r.office_kind === "member office" ? officeMember.get(r.legislator) || null : null,
      committee: r.office_kind === "committee" ? officeCommittee.get(r.office) || null : null,
    };
  });
  return { members, committees, staff };
}

module.exports = { matchContacts, readBase, titleMentions, memberFromMention, committeeFromText, staffByName, level };
