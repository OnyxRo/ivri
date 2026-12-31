// Office staff for a member page, from ma_staff.db next to ma_politics.db
// (servers/datasette/ma-staff). Its directory names each member office the way
// the source writes it ("Rep. Tony Cabral"), so a member is matched by chamber
// and last name, then by first name, nickname or initial when two share one.
const NICK = {
  tony: "antonio anthony", jim: "james", jimmy: "james", bill: "william", will: "william", billy: "william", bob: "robert", rob: "robert",
  bobby: "robert", mike: "michael", dan: "daniel", danny: "daniel", dave: "david", joe: "joseph", tom: "thomas", tommy: "thomas",
  chris: "christopher christine christina", kate: "katherine kathleen", kathy: "katherine kathleen", liz: "elizabeth", beth: "elizabeth",
  sue: "susan", sal: "salvatore", steve: "stephen steven", ted: "edward theodore", ed: "edward", ned: "edward", rick: "richard",
  dick: "richard", rich: "richard", pat: "patrick patricia", jack: "john", jon: "jonathan john", ken: "kenneth", ron: "ronald",
  matt: "matthew", nick: "nicholas", greg: "gregory", jeff: "jeffrey", jen: "jennifer", jenny: "jennifer", meg: "margaret",
  peggy: "margaret", maggie: "margaret", mo: "maureen", sam: "samuel samantha", alex: "alexander alexandra", andy: "andrew",
  tim: "timothy", ben: "benjamin", fred: "frederick", hank: "henry", josh: "joshua", larry: "lawrence", mark: "marc", vinny: "vincent",
  manny: "manuel", paddy: "patrick", doug: "douglas", don: "donald", gabe: "gabriel", nate: "nathan nathaniel", zach: "zachary", becca: "rebecca", becky: "rebecca", cindy: "cynthia", sandy: "sandra", bud: "", buddy: "",
};
const SUFFIX = /^(jr|sr|ii|iii|iv)$/;
const words = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z' -]/g, " ")
  .split(/[\s-]+/).map((w) => w.replace(/'/g, "")).filter((w) => w && !SUFFIX.test(w));
// "William J. Driscoll, Jr." -> { first: "william", last: "driscoll" }
function nameParts(name) {
  const w = words(name).filter((x) => x.length > 1);
  return { first: w[0] || "", last: w[w.length - 1] || "", all: new Set(w) };
}
const branchOf = (b) => (/^sen/i.test(b || "") ? "Senate" : "House");

// How well a directory legislator name fits a member: 0 none, higher better
function nameScore(member, dirName) {
  const m = nameParts(member), d = nameParts(dirName);
  if (!m.last || !d.last) return 0;
  const first = () => {
    if (!d.first || d.first === d.last) return 1;
    if (m.first === d.first) return 4;
    if ((NICK[d.first] || "").split(" ").includes(m.first)) return 3;
    if ((NICK[m.first] || "").split(" ").includes(d.first)) return 3;
    if (m.all.has(d.first)) return 3; // goes by a middle name
    if (m.first[0] === d.first[0]) return 2;
    return 1;
  };
  if (m.last === d.last) return first();
  // A two-part last name written as one part ("Lewis-Smith" as "Smith") only
  // counts when the first name fits too
  return m.all.has(d.last) && first() >= 3 ? first() : 0;
}

// Staff rows for one member: rows are directory entries ({ name, title,
// office, office_kind, chamber, legislator, ... }); members is every sitting
// member ({ member_code, name, branch }) so a shared last name goes to the
// member it fits best.
function officeStaff(member, rows, members = [member]) {
  const branch = branchOf(member.branch);
  const offices = new Map();
  for (const r of rows) {
    if (r.office_kind !== "member office" || !r.legislator || (r.chamber && r.chamber !== branch)) continue;
    if (!offices.has(r.legislator)) offices.set(r.legislator, []);
    offices.get(r.legislator).push(r);
  }
  const peers = members.filter((m) => branchOf(m.branch) === branch);
  let best = null, bestScore = 0;
  for (const name of offices.keys()) {
    const s = nameScore(member.name, name);
    if (!s || s < bestScore) continue;
    // Another member fits this office better: it's theirs
    if (peers.some((p) => p.member_code !== member.member_code && nameScore(p.name, name) > s)) continue;
    if (s > bestScore) { best = name; bestScore = s; }
  }
  if (!best) return null;
  return {
    office: offices.get(best)[0].office,
    staff: offices.get(best).map((r) => staffPerson(r, branch)).sort(byRole),
  };
}
const order = (t) => (/chief of staff|staff director/i.test(t) ? 0 : /director/i.test(t) ? 1 : /counsel/i.test(t) ? 2 : /legislative|research/i.test(t) ? 3 : 4);
const byRole = (a, b) => order(a.title) - order(b.title) || a.name.localeCompare(b.name);

// One staff row for the window: the name as people write it, plus the first
// and last name and mail system that emails.js builds an address from
function staffPerson(r, chamber) {
  const { splitName, staffChamber } = require("./emails");
  const parts = r.first_name && r.last_name ? { first: r.first_name, last: r.last_name } : splitName(r.name);
  return {
    name: r.first_name && r.last_name ? `${r.first_name} ${r.last_name}` : r.name, title: r.title || "", since: r.start_year || null,
    first: parts.first, last: parts.last, chamber: chamber || staffChamber(r),
  };
}

// Committee names the way each source writes them, cut down to their subject
// words: "Joint Committee on Racial Equity, Civil Rights, and Inclusion" and
// "Joint Racial Equity, Civil Rights and Inclusion Committee" both give
// racial equity civil rights inclusion
const FILLER = new Set(["joint", "house", "senate", "special", "committee", "on", "the", "and", "of", "for", "h", "s", "j"]);
const committeeWords = (name) => String(name || "").toLowerCase().replace(/\((h|s|j)\)/g, " ").replace(/[^a-z ]/g, " ")
  .split(/\s+/).filter((w) => w && !FILLER.has(w));
const branchWord = (s) => (/^(special )?joint/i.test(s || "") ? "Joint" : /^house/i.test(s || "") ? "House" : /^senate/i.test(s || "") ? "Senate" : null);
// How well a directory office fits a committee ({ full_name, branch }): 1 is
// the same subject words in the same chamber, 0 a different chamber
function committeeScore(committee, office) {
  const cb = branchWord(committee.branch) || branchWord(committee.full_name);
  if (cb && branchWord(office) && cb !== branchWord(office)) return 0;
  const a = new Set(committeeWords(committee.full_name)), b = new Set(committeeWords(office));
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

// Staff for one committee, from the directory's committee offices. The
// best-fitting office wins, and it has to share most of its subject words.
function committeeStaff(committee, rows) {
  const offices = new Map();
  for (const r of rows) {
    if (r.office_kind !== "committee" || !r.office) continue;
    if (!offices.has(r.office)) offices.set(r.office, []);
    offices.get(r.office).push(r);
  }
  let best = null, bestScore = 0;
  for (const name of offices.keys()) {
    const s = committeeScore(committee, name);
    if (s > bestScore) { best = name; bestScore = s; }
  }
  if (!best || bestScore < 0.75) return null;
  return { office: best, staff: offices.get(best).map((r) => staffPerson(r)).sort(byRole) };
}

// ma_staff.db opened read-only on first use; missing or unreadable gives no rows
function staffDb(file) {
  const fs = require("fs"), path = require("path");
  const target = file ? path.join(path.dirname(file), "ma_staff.db") : null;
  let db = null, at = 0;
  return {
    directory() {
      if (!db) {
        if (!target || Date.now() - at < 5000) return [];
        at = Date.now();
        try {
          if (!fs.existsSync(target)) return [];
          const { DatabaseSync } = require("node:sqlite");
          db = new DatabaseSync(target, { readOnly: true });
        } catch { db = null; return []; }
      }
      // Each person's latest payroll chamber tells which mail system a joint committee's staff are on
      try {
        return db.prepare(`select d.name, d.first_name, d.last_name, d.title, d.office, d.office_kind, d.chamber, d.legislator, d.start_year, d.also_office,
          (select p.chamber from payroll p where p.person_id = d.person_id order by p.year desc limit 1) payroll_chamber from directory d`).all();
      } catch {
        try { return db.prepare("select name, first_name, last_name, title, office, office_kind, chamber, legislator, start_year from directory").all(); }
        catch { return []; }
      }
    },
  };
}

module.exports = { officeStaff, committeeStaff, committeeScore, staffDb, nameScore, NICK };
