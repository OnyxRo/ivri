// Read-only queries over ma_politics.db (built by servers/datasette/ma-politics/load.py).
// Runs inside the worker (db-worker.js) so a slow query never stalls the overlay.
const { timeline, STAGE_LABEL } = require("./stages");
const { reportsSql, reportTotals } = require("./raised");
const indexCache = require("./index-cache");
const { staffDb, officeStaff, committeeStaff } = require("./staff");

const today = () => new Date().toISOString().slice(0, 10);
const SESSION = { court: 194, start: "2025-01-01", formalEnd: "2026-07-31", end: "2027-01-06" };

// FTS5 query from free text: every word must match, as a prefix
function ftsQuery(q) {
  const words = String(q || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return words.length ? words.map((w) => `"${w}"*`).join(" ") : null;
}
const billNo = (q) => {
  const m = /^\s*(h|s|hd|sd)\.?\s*(\d+)\s*$/i.exec(q || "");
  return m ? (m[1] + m[2]).toUpperCase() : null;
};
const clamp = (n, lo, hi, d) => (Number.isFinite(+n) ? Math.min(hi, Math.max(lo, +n)) : d);

// Sponsor party: D, R, O (other legislator), N (not a legislator: governor, committee, petition)
const partyCode = (p) => (/^Dem/i.test(p || "") ? "D" : /^Rep/i.test(p || "") ? "R" : "O");

const ACTIVE = ["filed", "committee", "hearing", "reported", "first", "second", "enacted"];
const STOPPED = ["study", "draft", "unfavorable", "withdrawn", "vetoed"];
// A filter value may be one string or a list; "active" and "stopped" stand for their groups.
function stageSet(stage) {
  const list = (Array.isArray(stage) ? stage : stage ? [stage] : []).flatMap((s) => (s === "active" ? ACTIVE : s === "stopped" ? STOPPED : [s]));
  return list.length ? new Set(list) : null;
}
const listOf = (v) => (Array.isArray(v) ? v.filter(Boolean) : v ? [v] : []);

// ma_lobbying.db next to ma_politics.db (servers/datasette/ma-lobbying/load.py),
// opened read-only on first use. Missing, empty or unreadable gives no rows,
// and a missing file is looked for again on the next call.
function lobbyDb(file) {
  const fs = require("fs"), path = require("path");
  const target = file ? path.join(path.dirname(file), "ma_lobbying.db") : null;
  let db = null, at = 0;
  const open = () => {
    if (db) return db;
    if (!target || Date.now() - at < 5000) return null;
    at = Date.now();
    try {
      if (!fs.existsSync(target) || !fs.statSync(target).size) return null;
      const { DatabaseSync } = require("node:sqlite");
      db = new DatabaseSync(target, { readOnly: true });
    } catch { db = null; }
    return db;
  };
  const has = (d, t) => { try { return !!d.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(t); } catch { return false; } };
  return {
    all(table, sql, ...a) {
      const d = open();
      if (!d || !has(d, table)) return [];
      try { return d.prepare(sql).all(...a); } catch { return []; }
    },
    available() {
      const d = open();
      if (!d) return false;
      for (const t of ["lobbyist_contributions", "registrations"]) {
        if (has(d, t)) { try { if (d.prepare(`select 1 from ${t} limit 1`).get()) return true; } catch {} }
      }
      return false;
    },
  };
}

function create(db, { file } = {}) {
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  const has = (name) => !!get("select 1 from sqlite_master where name = ?", name);
  // House roll calls (house_rollcalls.py) add date, bill_id and present to
  // roll_calls; a database loaded before that has none of them.
  const hasCol = (table, col) => { try { return all(`pragma table_info(${table})`).some((c) => c.name === col); } catch { return false; } };
  const rcBills = () => hasCol("roll_calls", "bill_id");
  // Sitting members only (load.py marks who left this session with current = 0;
  // an older database without the column counts everyone)
  const sitting = (alias = "l") => (hasCol("legislators", "current") ? `${alias}.current = 1` : "1");

  // ---- Bill index: every bill with its stage ----
  // Working out the stages reads every bill and its whole history, so the
  // result is kept next to the database (index-cache.js) and only made again
  // when the database changes. A new day only moves bills whose hearing date
  // has come, so just those are worked out again.
  let index = null;
  function billIndex() {
    if (index) return index;
    const t0 = Date.now();
    const now = today();
    const saved = indexCache.read(file);
    let bills;
    if (saved) {
      bills = saved.bills;
      if (saved.day !== now) {
        for (const b of bills) {
          if (!b.hearingAhead || b.hearingAhead > now) continue;
          place(b, all("select seq, date, branch, action from bill_actions where bill_id = ?", b.id),
            all("select h.event_date from hearing_bills hb join hearings h using(event_id) where hb.bill_id = ?", b.id), now);
        }
        indexCache.write(file, { day: now, bills });
      }
    } else {
      bills = buildBills(now);
      indexCache.write(file, { day: now, bills });
    }
    index = { bills, byId: new Map(bills.map((b) => [b.id, b])), builtIn: Date.now() - t0, cached: !!saved };
    return index;
  }

  // One bill's stage and next step, from its actions and hearings
  function place(b, actions, hearings, now) {
    const tl = timeline(b, actions, hearings, now);
    b.stage = tl.stage;
    b.next = tl.next ? tl.next.title : null;
    b.nextDate = tl.next ? tl.next.date || null : null;
    b.hearingAhead = tl.futureHearing || null;
  }

  function buildBills(now) {
    const bills = all(`select id, bill_number, docket_number, title, primary_sponsor_id, primary_sponsor_name,
      legislation_type, last_action_date, last_action from bills`);
    const group = (sql, pick = (r) => r) => {
      const m = new Map();
      for (const r of all(sql)) { const list = m.get(r.bill_id); if (list) list.push(pick(r)); else m.set(r.bill_id, [pick(r)]); }
      return m;
    };
    const acts = group("select bill_id, seq, date, branch, action from bill_actions");
    const hears = group("select hb.bill_id, h.event_date from hearing_bills hb join hearings h using(event_id)");
    const comms = group("select distinct bill_id, committee_code from bill_committees", (r) => r.committee_code);
    const partyOf = new Map(all("select member_code, party from legislators").map((l) => [l.member_code, partyCode(l.party)]));
    for (const b of bills) {
      const a = acts.get(b.id) || [];
      b.party = partyOf.get(b.primary_sponsor_id) || "N";
      place(b, a, hears.get(b.id) || [], now);
      b.committees = comms.get(b.id) || [];
      b.number = b.bill_number || b.docket_number || b.id;
      b.actionCount = a.length;
    }
    return bills;
  }

  // Bills a member is on. role "lead" is lead or joint lead sponsor,
  // "cosponsor" is signed on as a cosponsor, anything else is either.
  const sponsorsOf = (() => {
    let maps = null;
    return (memberCode, role) => {
      if (!maps) {
        maps = { lead: new Map(), cosponsor: new Map(), any: new Map() };
        const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
        for (const r of all("select bill_id, sponsor_id, lower(role) role from bill_sponsors")) {
          add(maps.any, r.sponsor_id, r.bill_id);
          add(r.role === "cosponsor" ? maps.cosponsor : maps.lead, r.sponsor_id, r.bill_id);
        }
      }
      return (maps[role] || maps.any).get(memberCode) || new Set();
    };
  })();

  const LAWISH = new Set(["Bill", "Resolve", null]);
  const net = require("./network").create({ all, billIndex: () => billIndex(), stageSet, lobby: lobbyDb(file) });
  const stats = require("./money-stats").create(db, file);
  const staff = staffDb(file);

  return {
    // ---------- overview ----------
    overview() {
      const { bills } = billIndex();
      const counts = {};
      for (const b of bills) if (LAWISH.has(b.legislation_type)) counts[b.stage] = (counts[b.stage] || 0) + 1;
      const load = has("_load_log") ? get("select finished_at from _load_log order by finished_at desc limit 1") : null;
      return {
        session: SESSION,
        today: today(),
        loadedAt: load?.finished_at || null,
        stages: counts,
        stageLabels: STAGE_LABEL,
        totals: {
          bills: bills.length,
          legislators: get(`select count(*) n from legislators l where ${sitting()}`).n,
          committees: get("select count(*) n from committees").n,
          upcomingHearings: get("select count(*) n from hearings where event_date >= ?", today()).n,
          rollCalls: get("select count(*) n from roll_calls").n,
          filers: get("select count(*) n from ocpf_filers").n,
        },
      };
    },

    // ---------- search across everything ----------
    search({ q } = {}) {
      const f = ftsQuery(q);
      if (!f) return { bills: [], legislators: [], committees: [], hearings: [], filers: [] };
      const { byId } = billIndex();
      const exact = billNo(q);
      let bills = [];
      if (exact) bills = all("select id from bills where bill_number = ? or docket_number = ? or id = ? limit 3", exact, exact, exact);
      bills = bills.concat(all("select b.id from bills_fts f join bills b on b.rowid = f.rowid where bills_fts match ? order by rank limit 8", f));
      const seen = new Set();
      bills = bills.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => byId.get(r.id)).filter(Boolean)
        .map(({ id, number, title, stage, primary_sponsor_name }) => ({ id, number, title, stage, sponsor: primary_sponsor_name }));
      return {
        bills,
        legislators: all(`select l.member_code, l.name, l.branch, l.district, l.party from legislators_fts f
          join legislators l on l.rowid = f.rowid where legislators_fts match ? and ${sitting()} order by rank limit 6`, f),
        committees: all(`select c.code, c.full_name, c.branch from committees_fts f join committees c on c.rowid = f.rowid
          where committees_fts match ? order by rank limit 5`, f),
        hearings: all(`select h.event_id, h.name, h.event_date, h.description from hearings_fts f join hearings h on h.rowid = f.rowid
          where hearings_fts match ? order by h.event_date desc limit 5`, f),
        filers: all(`select o.cpf_id, o.comm_name, o.candidate_first_name, o.candidate_last_name, o.office_type_held from ocpf_filers_fts f
          join ocpf_filers o on o.rowid = f.rowid where ocpf_filers_fts match ? order by rank limit 5`, f),
      };
    },

    // ---------- bills ----------
    // stage, committee and party each take one value or a list (a bill matches any item in the list)
    bills({ q, branch, stage, committee, sponsor, sponsorRole, party, since, type = "law", ids, sort = "recent", offset = 0, limit = 60 } = {}) {
      const { bills } = billIndex();
      let list = bills;
      if (ids) { const s = new Set(ids); list = list.filter((b) => s.has(b.id)); }
      else if (type === "law") list = list.filter((b) => LAWISH.has(b.legislation_type));
      const exact = billNo(q);
      if (exact) list = list.filter((b) => b.bill_number === exact || b.docket_number === exact || b.id === exact);
      else if (q) {
        const f = ftsQuery(q);
        const hit = new Set(f ? all("select b.id from bills_fts f join bills b on b.rowid = f.rowid where bills_fts match ?", f).map((r) => r.id) : []);
        const ql = q.toLowerCase();
        list = list.filter((b) => hit.has(b.id) || (b.primary_sponsor_name || "").toLowerCase().includes(ql));
      }
      if (branch) list = list.filter((b) => (branch === "Senate") === /^S/.test(b.number));
      const comms = listOf(committee);
      if (comms.length) { const s = new Set(comms); list = list.filter((b) => b.committees.some((c) => s.has(c))); }
      if (sponsor) { const s = sponsorsOf(sponsor, sponsorRole); list = list.filter((b) => s.has(b.id)); }
      const parties = listOf(party);
      if (parties.length) { const s = new Set(parties); list = list.filter((b) => s.has(b.party)); }
      if (since) list = list.filter((b) => String(b.last_action_date || "").slice(0, 10) >= since);
      // Stage counts for the chips reflect every filter except the stage itself
      const stageCounts = {};
      for (const b of list) stageCounts[b.stage] = (stageCounts[b.stage] || 0) + 1;
      const stages = stageSet(stage);
      if (stages) list = list.filter((b) => stages.has(b.stage));
      const key = {
        recent: (a, b) => String(b.last_action_date || "").localeCompare(String(a.last_action_date || "")),
        number: (a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true }),
        upcoming: (a, b) => String(a.nextDate || "9999").localeCompare(String(b.nextDate || "9999")),
        activity: (a, b) => b.actionCount - a.actionCount,
      }[sort] || (() => 0);
      list = [...list].sort(key);
      const off = clamp(offset, 0, 1e6, 0), lim = clamp(limit, 1, 500, 60);
      return {
        total: list.length,
        stageCounts,
        rows: list.slice(off, off + lim).map((b) => ({
          id: b.id, number: b.number, title: b.title, sponsor: b.primary_sponsor_name, sponsorId: b.primary_sponsor_id,
          stage: b.stage, stageLabel: STAGE_LABEL[b.stage], lastDate: (b.last_action_date || "").slice(0, 10),
          lastAction: b.last_action, next: b.next, nextDate: b.nextDate, type: b.legislation_type,
        })),
      };
    },

    bill({ id }) {
      const b = get("select * from bills where id = ?", id);
      if (!b) throw new Error("Bill not found");
      const actions = all("select seq, date, branch, action from bill_actions where bill_id = ? order by seq", id);
      const hearings = all(`select h.event_id, h.name, h.status, h.event_date, h.location, hb.topic from hearing_bills hb
        join hearings h using(event_id) where hb.bill_id = ? order by h.event_date`, id);
      const tl = timeline(b, actions, hearings, today());
      return {
        bill: { ...b, number: b.bill_number || b.docket_number || b.id },
        timeline: tl,
        actions: actions.map((a) => ({ ...a, action: String(a.action || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() })),
        hearings,
        rollCalls: rcBills() ? all(`select id, branch, number, question, motion, date, yeas, nays, absent from roll_calls
          where bill_id = ? order by date, number`, id) : [],
        sponsors: all(`select s.sponsor_id, s.sponsor_name, s.role, s.response_date, l.party, l.branch, l.district
          from bill_sponsors s left join legislators l on l.member_code = s.sponsor_id where s.bill_id = ?
          order by case lower(s.role) when 'primary' then 0 when 'joint' then 1 else 2 end, s.sponsor_name`, id),
        committees: all(`select bc.committee_code, bc.status, c.full_name from bill_committees bc
          left join committees c on c.code = bc.committee_code where bc.bill_id = ?`, id),
        replacedBy: tl.stop?.ref ? get("select id, bill_number, title from bills where bill_number = ?", tl.stop.ref) || null : null,
        folded: all(`select b.id, b.bill_number, b.title from bill_actions a join bills b on b.id = a.bill_id
          where a.action like ? and a.bill_id != ? group by b.id limit 50`, `%new draft, see ${b.bill_number || "~none~"}`, id),
      };
    },

    // ---------- committees and members ----------
    committees() {
      const now = today();
      // How many of each committee's bills sit at each stage, for the stage filters
      const { bills } = billIndex();
      const counts = new Map();
      for (const b of bills) {
        for (const c of b.committees) {
          if (!counts.has(c)) counts.set(c, {});
          const m = counts.get(c);
          m[b.stage] = (m[b.stage] || 0) + 1;
        }
      }
      return all(`select c.code, c.full_name, c.short_name, c.branch, c.senate_chair, c.house_chair,
          sc.name senate_chair_name, hc.name house_chair_name,
          (select count(*) from committee_members m where m.committee_code = c.code) members,
          (select count(distinct bill_id) from bill_committees bc where bc.committee_code = c.code and bc.status = 'before committee') pending,
          (select count(distinct bill_id) from bill_committees bc where bc.committee_code = c.code) referred,
          (select min(event_date) from hearings h where h.committee_code = c.code and h.event_date >= ?) next_hearing
        from committees c left join legislators sc on sc.member_code = c.senate_chair
        left join legislators hc on hc.member_code = c.house_chair order by c.branch, c.full_name`, now)
        // The feed calls it "House of Representatives"; the filters use House
        .map((c) => ({ ...c, branch: /^House/i.test(c.branch || "") ? "House" : c.branch, stageCounts: counts.get(c.code) || {} }));
    },

    committee({ code }) {
      const c = get("select * from committees where code = ?", code);
      if (!c) throw new Error("Committee not found");
      const { byId } = billIndex();
      const billIds = all("select distinct bill_id from bill_committees where committee_code = ?", code).map((r) => r.bill_id);
      const stageCounts = {};
      const bills = billIds.map((id) => byId.get(id)).filter(Boolean);
      for (const b of bills) stageCounts[b.stage] = (stageCounts[b.stage] || 0) + 1;
      return {
        committee: c,
        members: all(`select l.member_code, l.name, l.party, l.branch, l.district, l.email,
            case when l.member_code in (?, ?) then 1 else 0 end is_chair
          from committee_members m join legislators l using(member_code) where m.committee_code = ? and ${sitting()}
          order by is_chair desc, l.branch, l.name`, c.senate_chair || "", c.house_chair || "", code),
        stageCounts,
        bills: bills.sort((a, b) => String(b.last_action_date || "").localeCompare(String(a.last_action_date || "")))
          .map((b) => ({ id: b.id, number: b.number, title: b.title, stage: b.stage, stageLabel: STAGE_LABEL[b.stage], lastDate: (b.last_action_date || "").slice(0, 10) })),
        billTotal: bills.length,
        hearings: all(`select h.event_id, h.name, h.status, h.event_date, h.location, h.description,
          (select count(*) from hearing_bills hb where hb.event_id = h.event_id) bills
          from hearings h where h.committee_code = ? order by h.event_date desc`, code),
        // Committee staff from the ma_staff directory (null when it has none for
        // this committee) and each chamber's committee office (load.py reads
        // them from the committee's malegislature.gov page)
        office: committeeStaff(c, staff.directory()),
        contacts: has("committee_contacts") ? all("select chamber, room, phone, email from committee_contacts where committee_code = ? order by chamber desc", code) : [],
      };
    },

    legislators({ q, branch, party, codes } = {}) {
      let rows = all(`select l.member_code, l.name, l.branch, l.district, l.party, l.leadership_position, l.sponsored_count, l.cosponsored_count,
        (select count(*) from committee_members m where m.member_code = l.member_code) committees
        from legislators l where ${Array.isArray(codes) ? "1" : sitting()} order by l.name`);
      if (q) { const s = q.toLowerCase(); rows = rows.filter((r) => `${r.name} ${r.district}`.toLowerCase().includes(s)); }
      if (branch) rows = rows.filter((r) => r.branch === branch);
      if (Array.isArray(codes)) { const s = new Set(codes.map(String)); rows = rows.filter((r) => s.has(r.member_code)); }
      const parties = listOf(party).map((p) => ({ Democrat: "D", Republican: "R", Other: "O" }[p] || p));
      if (parties.length) { const s = new Set(parties); rows = rows.filter((r) => s.has(partyCode(r.party))); }
      // "Bills filed" counts the same bills as the member page: filed or joint
      // filed this session (the Legislature's own count leaves out joint filings)
      const { byId } = billIndex();
      return rows.map((r) => ({ ...r, sponsored_count: [...sponsorsOf(r.member_code, "lead")].filter((id) => byId.has(id)).length }));
    },

    legislator({ code }) {
      const l = get("select * from legislators where member_code = ?", code);
      if (!l) throw new Error("Member not found");
      const { byId } = billIndex();
      const primary = [...sponsorsOf(code, "lead")].map((id) => byId.get(id)).filter(Boolean);
      const cosponsored = [...sponsorsOf(code, "cosponsor")].map((id) => byId.get(id)).filter(Boolean)
        .sort((a, b) => String(b.last_action_date || "").localeCompare(String(a.last_action_date || "")));
      const stageCounts = {};
      for (const b of primary) stageCounts[b.stage] = (stageCounts[b.stage] || 0) + 1;
      const votes = all("select vote, count(*) n from roll_call_votes where member_code = ? group by vote", code);
      // How often the member voted against most of their own party
      const split = get(`with party_votes as (
          select v.roll_call_id, v.vote, count(*) n from roll_call_votes v join legislators p using(member_code)
          where p.party = ? and v.vote in ('Yeas','Nays') group by v.roll_call_id, v.vote),
        majority as (select roll_call_id, vote from party_votes pv where n = (select max(n) from party_votes x where x.roll_call_id = pv.roll_call_id))
        select count(*) total, sum(case when v.vote != m.vote then 1 else 0 end) against
        from roll_call_votes v join majority m using(roll_call_id) where v.member_code = ?`, l.party || "", code);
      const link = has("legislator_ocpf") ? get("select cpf_id, comm_name from legislator_ocpf where member_code = ?", code) : null;
      const dated = rcBills();
      const recentVotes = all(`select r.id, r.branch, r.number, ${hasCol("roll_calls", "motion") ? "coalesce(r.question, r.motion)" : "r.question"} question, r.yeas, r.nays, v.vote${dated ? ", r.date, r.bill_id" : ""}
        from roll_call_votes v join roll_calls r on r.id = v.roll_call_id where v.member_code = ?
        order by ${dated ? "r.date desc, " : ""}r.number desc limit 30`, code);
      // Hearings coming up that matter to this member: one of their own bills is
      // on the agenda, or it's a committee they sit on
      const upcomingHearings = all(`select h.event_id, h.name, h.status, h.committee_code, h.event_date, h.start_time, h.location,
          (select count(*) from hearing_bills x where x.event_id = h.event_id) bills,
          (select group_concat(coalesce(b.bill_number, b.docket_number, b.id), ', ') from hearing_bills hb join bills b on b.id = hb.bill_id
            join bill_sponsors s on s.bill_id = hb.bill_id and s.sponsor_id = ? and lower(s.role) = 'primary'
            where hb.event_id = h.event_id) own_bills,
          exists(select 1 from committee_members cm where cm.committee_code = h.committee_code and cm.member_code = ?) on_committee
        from hearings h where h.event_date >= ?
          and (exists(select 1 from hearing_bills hb join bill_sponsors s on s.bill_id = hb.bill_id
                 where hb.event_id = h.event_id and s.sponsor_id = ? and lower(s.role) = 'primary')
            or exists(select 1 from committee_members cm where cm.committee_code = h.committee_code and cm.member_code = ?))
        order by h.event_date, h.start_time limit 25`, code, code, today(), code, code);
      // Who files bills with this member most: other legislators on the same
      // bills (lead, joint or cosponsor), counted once per bill
      const partners = all(`select o.sponsor_id member_code, l2.name, l2.party, l2.branch, l2.district, count(distinct o.bill_id) n
        from bill_sponsors me join bill_sponsors o on o.bill_id = me.bill_id and o.sponsor_id != me.sponsor_id
        join legislators l2 on l2.member_code = o.sponsor_id
        where me.sponsor_id = ? group by o.sponsor_id order by n desc limit 10`, code);
      return {
        member: l,
        upcomingHearings,
        partners,
        leadership: all("select position from leadership where member_code = ?", code).map((r) => r.position),
        recentVotes,
        committees: all(`select c.code, c.full_name, case when c.senate_chair = ? or c.house_chair = ? then 1 else 0 end is_chair
          from committee_members m join committees c on c.code = m.committee_code where m.member_code = ? order by is_chair desc, c.full_name`, code, code, code),
        stageCounts,
        bills: primary.sort((a, b) => String(b.last_action_date || "").localeCompare(String(a.last_action_date || "")))
          .map((b) => ({ id: b.id, number: b.number, title: b.title, stage: b.stage, stageLabel: STAGE_LABEL[b.stage], lastDate: (b.last_action_date || "").slice(0, 10) })),
        billTotal: primary.length,
        cosponsored: cosponsored.slice(0, 200).map((b) => ({ id: b.id, number: b.number, title: b.title, stage: b.stage, stageLabel: STAGE_LABEL[b.stage],
          lastDate: (b.last_action_date || "").slice(0, 10), sponsor: b.primary_sponsor_name })),
        cosponsoredTotal: cosponsored.length,
        votes,
        split,
        ocpf: link ? { ...link, money: this.money({ cpfId: link.cpf_id }) } : null,
        // Their office staff, from the ma_staff directory (null when it isn't loaded or has no entry)
        office: officeStaff(l, staff.directory(), all(`select member_code, name, branch from legislators l where ${sitting()}`)),
      };
    },

    // ---------- hearings ----------
    // sponsors: member codes (My reps). With it, only hearings with a bill one
    // of them filed or cosponsored, and which bills those are.
    hearings({ when = "upcoming", committee, q, sponsors } = {}) {
      const now = today();
      let rows = all(`select h.event_id, h.name, h.status, h.committee_code, h.event_date, h.start_time, h.location, h.description, h.rescheduled_to,
        (select count(*) from hearing_bills hb where hb.event_id = h.event_id) bills
        from hearings h where ${when === "past" ? "h.event_date < ?" : "h.event_date >= ?"}
        order by h.event_date ${when === "past" ? "desc" : "asc"}`, now);
      const comms = listOf(committee);
      if (comms.length) { const s = new Set(comms); rows = rows.filter((r) => s.has(r.committee_code)); }
      if (q) { const s = q.toLowerCase(); rows = rows.filter((r) => `${r.name} ${r.description} ${r.location}`.toLowerCase().includes(s)); }
      const codes = listOf(sponsors).map(String).slice(0, 60);
      if (Array.isArray(sponsors)) {
        const mine = this._mineOnAgendas(codes);
        rows = rows.filter((r) => mine.has(r.event_id)).map((r) => ({ ...r, mineBills: mine.get(r.event_id) }));
      }
      return rows;
    },

    // event_id -> [{ id, number, who: [member codes] }] for bills on the agenda
    // that any of codes filed or cosponsored
    _mineOnAgendas(codes) {
      const out = new Map();
      if (!codes.length) return out;
      const { byId } = billIndex();
      const rows = all(`select hb.event_id, hb.bill_id, s.sponsor_id from hearing_bills hb join bill_sponsors s on s.bill_id = hb.bill_id
        where s.sponsor_id in (${codes.map(() => "?").join(",")}) order by hb.event_id, hb.bill_id`, ...codes);
      for (const r of rows) {
        if (!out.has(r.event_id)) out.set(r.event_id, []);
        const list = out.get(r.event_id);
        let b = list.find((x) => x.id === r.bill_id);
        if (!b) list.push(b = { id: r.bill_id, number: byId.get(r.bill_id)?.number || r.bill_id, who: [] });
        if (!b.who.includes(r.sponsor_id)) b.who.push(r.sponsor_id);
      }
      return out;
    },

    hearing({ id }) {
      const h = get("select * from hearings where event_id = ?", id);
      if (!h) throw new Error("Hearing not found");
      const { byId } = billIndex();
      // Every sponsor of every bill on the agenda: lead and joint by name,
      // cosponsors as codes so the window can pick out your reps
      const sp = new Map();
      for (const s of all(`select s.bill_id, s.sponsor_id, s.sponsor_name, lower(s.role) role, l.party from hearing_bills hb
          join bill_sponsors s on s.bill_id = hb.bill_id left join legislators l on l.member_code = s.sponsor_id
          where hb.event_id = ? order by case lower(s.role) when 'primary' then 0 when 'joint' then 1 else 2 end, s.sponsor_name`, id)) {
        if (!sp.has(s.bill_id)) sp.set(s.bill_id, { lead: [], cosponsors: [] });
        const e = sp.get(s.bill_id);
        if (s.role === "cosponsor") e.cosponsors.push(s.sponsor_id);
        else e.lead.push({ id: s.sponsor_id, name: s.sponsor_name, party: s.party || null });
      }
      return {
        hearing: h,
        committee: h.committee_code ? get("select code, full_name from committees where code = ?", h.committee_code) : null,
        bills: all("select bill_id, topic from hearing_bills where event_id = ? order by topic, bill_id", id).map((r) => {
          const b = byId.get(r.bill_id);
          const s = sp.get(r.bill_id) || { lead: [], cosponsors: [] };
          return { id: r.bill_id, topic: r.topic, number: b?.number || r.bill_id, title: b?.title || "", stage: b?.stage, stageLabel: b ? STAGE_LABEL[b.stage] : "",
            sponsor: b?.primary_sponsor_name, lead: s.lead, cosponsors: s.cosponsors };
        }),
      };
    },

    // ---------- roll calls ----------
    rollCalls({ q, branch } = {}) {
      // Newest first across both chambers; roll calls with no date (older Senate
      // loads) go last, newest number first
      let rows = all(`select * from roll_calls order by ${rcBills() ? "date is null, date desc, " : ""}branch, number desc`);
      if (branch) rows = rows.filter((r) => r.branch === branch);
      if (q) { const s = q.toLowerCase(); rows = rows.filter((r) => `${r.question || ""} ${r.motion || ""} ${r.number} ${r.bill_id || ""}`.toLowerCase().includes(s)); }
      return rows;
    },

    rollCall({ id }) {
      const r = get("select * from roll_calls where id = ?", id);
      if (!r) throw new Error("Roll call not found");
      const votes = all(`select v.member_code, v.vote, l.name, l.party, l.district from roll_call_votes v
        left join legislators l using(member_code) where v.roll_call_id = ? order by l.name`, id);
      const bill = r.bill_id ? get("select id, bill_number, title from bills where id = ?", r.bill_id) || null : null;
      const issue = r.branch === "House" && has("house_roll_call_issues")
        ? get("select reason from house_roll_call_issues where roll_call_id = ?", id)?.reason || null : null;
      return { rollCall: r, votes, bill, issue };
    },

    // ---------- OCPF ----------
    ocpfOverview({ year } = {}) {
      const yr = year ? +year : null;
      const rows = all(`select l.member_code, l.name, l.branch, l.party, l.district, lo.cpf_id, lo.comm_name
        from legislator_ocpf lo join legislators l using(member_code)`);
      const totals = this._totalsFor(rows.map((r) => r.cpf_id), yr);
      return {
        years: all("select distinct report_year y from ocpf_reports where report_year is not null order by y desc").map((r) => r.y),
        legislators: rows.map((r) => ({ ...r, ...(totals.get(r.cpf_id) || { raised: 0, spent: 0, balance: null }) }))
          .sort((a, b) => b.raised - a.raised),
        ieTotal: get("select count(*) n, sum(expenditure_total) amt from ocpf_ie_reports").amt || 0,
      };
    },

    // Raised and spent for a set of committees, from their own reports (see
    // raised.js: the one "Raised" every Beacon view uses)
    _totalsFor(cpfIds, year) {
      if (!cpfIds.length) return new Map();
      return reportTotals(all(reportsSql("", { ids: cpfIds.length, year: !!year }), ...cpfIds, ...(year ? [year] : [])));
    },

    money({ cpfId }) {
      // Itemized money by month. Credit card and reimbursement sub-items are
      // left out of spending: the bank report already carries the payment.
      const months = all(`select substr(i.date, 1, 7) month, sum(case when t.direction = 'receipt' then i.amount else 0 end) raised,
          sum(case when t.direction = 'expenditure' and i.record_type_id not in (351, 354) then i.amount else 0 end) spent
        from ocpf_report_items i join ocpf_reports r using(report_id) join ocpf_record_types t on t.id = i.record_type_id
        where r.cpf_id = ? and r.report_id not in (select amendment_to_report_id from ocpf_reports where amendment_to_report_id is not null)
        group by month having month is not null order by month`, cpfId);
      return { months, totals: this._totalsFor([cpfId], null).get(cpfId) || { raised: 0, spent: 0, balance: null } };
    },

    filer({ cpfId }) {
      const f = get("select * from ocpf_filers where cpf_id = ?", cpfId);
      if (!f) throw new Error("Filer not found");
      const member = has("legislator_ocpf") ? get("select l.member_code, l.name from legislator_ocpf lo join legislators l using(member_code) where lo.cpf_id = ?", cpfId) : null;
      const items = `from ocpf_report_items i join ocpf_reports r using(report_id) join ocpf_record_types t on t.id = i.record_type_id where r.cpf_id = ?`;
      return {
        filer: f,
        member,
        money: this.money({ cpfId }),
        donors: all(`select trim(coalesce(i.first_name || ' ', '') || i.name) who, max(i.city) city, max(i.employer) employer, max(i.occupation) occupation,
          count(*) gifts, sum(i.amount) total ${items} and t.direction = 'receipt' and i.record_type_id in (201,202,203)
          group by lower(who) order by total desc limit 40`, cpfId),
        employers: all(`select i.employer, count(*) gifts, sum(i.amount) total ${items} and t.direction = 'receipt'
          and i.employer is not null and trim(i.employer) != '' and lower(i.employer) not in ('retired','none','self','self-employed','n/a','not employed','unemployed','homemaker')
          group by lower(i.employer) order by total desc limit 25`, cpfId),
        payees: all(`select coalesce(i.clarified_name, i.name) payee, count(*) n, sum(i.amount) total, max(coalesce(i.clarified_purpose, i.description)) purpose
          ${items} and t.direction = 'expenditure' group by lower(payee) order by total desc limit 25`, cpfId),
        reports: all(`select report_id, report_type_description, filing_date, start_date, end_date, receipts_total, expenditures_total, end_balance, is_amendment
          from ocpf_reports where cpf_id = ? and report_type_description != 'Deposit Report' order by filing_date desc limit 60`, cpfId),
      };
    },

    filers({ q } = {}) {
      const f = ftsQuery(q);
      if (!f) return [];
      return all(`select o.cpf_id, o.comm_name, o.candidate_first_name, o.candidate_last_name, o.office_type_held, o.district_name_held,
        o.office_type_sought, o.party_affiliation, o.closed_date from ocpf_filers_fts x join ocpf_filers o on o.rowid = x.rowid
        where ocpf_filers_fts match ? order by rank limit 60`, f);
    },

    // Contributions by a donor or employer name (prefix match on the indexes)
    donors({ q } = {}) {
      const s = String(q || "").trim();
      if (s.length < 3) return [];
      const lo = s, hi = s + "￿";
      const cap = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
      const up = s.toUpperCase();
      const ranges = [[lo, hi], [cap, cap + "￿"], [up, up + "￿"]];
      const seen = new Set();
      const rows = [];
      for (const col of ["name", "employer"]) {
        for (const [a, b] of ranges) {
          for (const r of all(`select i.item_id, i.date, i.amount, trim(coalesce(i.first_name || ' ', '') || i.name) who, i.city, i.employer, i.occupation,
              r.cpf_id, f.comm_name from ocpf_report_items i join ocpf_reports r using(report_id) join ocpf_filers f on f.cpf_id = r.cpf_id
              where i.${col} >= ? and i.${col} < ? and i.record_type_id in (201,202,203) limit 400`, a, b)) {
            if (!seen.has(r.item_id)) { seen.add(r.item_id); rows.push(r); }
          }
        }
      }
      return rows.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 400);
    },

    // ---------- network maps (network.js) ----------
    netPeople: (a) => net.people(a),
    netIssues: (a) => net.issues(a),
    netIssueBills: (a) => net.issueBills(a),
    netPair: (a) => net.pair(a),
    // Members, committees and staff offices for My Network (my-network.js)
    myNetBase: () => require("./my-network").readBase({ all, sitting: sitting(), directory: staff.directory() }),

    // ---------- statewide OCPF stats (money-stats.js) ----------
    stats: (a) => stats.stats(a),
    statsMeta: (a) => stats.statsMeta(a),
    statsDonor: (a) => stats.statsDonor(a),
    statsName: (a) => stats.statsName(a),

    _index: () => billIndex(),
  };
}

module.exports = { create, ftsQuery, billNo, stageSet, SESSION };
