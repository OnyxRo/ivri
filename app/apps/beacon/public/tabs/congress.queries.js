// Congress tab: congress.db from the Congress.gov API, House Clerk and
// Voteview roll calls, and unitedstates/congress-legislators. Covers the
// 118th and 119th Congresses, with Massachusetts' delegation up front.
const C = "congress";
const MA = "Massachusetts";

// Votes and positions per chamber. House positions carry a party for Clerk
// rows; Voteview rows don't, so fall back to the member's party.
const CH = {
  house: { votes: `${C}.house_votes`, pos: `${C}.house_vote_positions`, chamber: "House of Representatives", party: "coalesce(p.party, case when m.party like 'R%' then 'R' when m.party like 'I%' then 'I' else 'D' end)" },
  senate: { votes: `${C}.senate_votes`, pos: `${C}.senate_vote_positions`, chamber: "Senate", party: "case when m.party like 'R%' then 'R' when m.party like 'I%' then 'I' else 'D' end" },
};
const ch = (c) => CH[c === "senate" ? "senate" : "house"];
const cong = (n) => (Number(n) === 118 ? 118 : 119);
const code = (p) => (/^R/i.test(p || "") ? "R" : /^I/i.test(p || "") ? "I" : "D");
const hasTable = (d, t) => !!d.get(`select 1 x from ${C}.sqlite_master where type = 'table' and name = ?`, t);

// Each Massachusetts member's sponsored and cosponsored bills in one Congress.
// The member endpoints list every bill, so these counts are complete even
// while bill details are still loading. Without that table (an older
// congress.db) the counts fall back to bills with details, marked partial.
function billCounts(d, n, bioguide) {
  const law = `${STATUS_SQL} = 'law'`;
  if (hasTable(d, "member_legislation_totals") && d.get(`select count(*) n from ${C}.member_legislation_totals where bioguide = ?`, bioguide).n) {
    const r = d.get(`select sum(l.role = 'sponsor') sponsored, sum(l.role = 'cosponsor') cosponsored, sum(l.role = 'sponsor' and ${law}) laws
      from ${C}.member_legislation l left join ${C}.bills b on b.id = l.bill_id where l.congress = ? and l.bioguide = ?`, n, bioguide);
    const t = d.all(`select role, complete, fetched_at from ${C}.member_legislation_totals where bioguide = ?`, bioguide);
    return {
      sponsored: r.sponsored || 0, cosponsored: r.cosponsored || 0, laws: r.laws || 0,
      source: "member", complete: t.length === 2 && t.every((x) => x.complete), asOf: t.map((x) => x.fetched_at).sort()[0] || null,
    };
  }
  const sp = d.get(`select count(*) n, sum(${law}) laws from ${C}.bills b where b.congress = ? and b.sponsor_bioguide = ?`, n, bioguide);
  const cos = d.get(`select count(*) n from ${C}.bill_cosponsors s join ${C}.bills b on b.id = s.bill_id where b.congress = ? and s.bioguide = ?`, n, bioguide).n;
  return { sponsored: sp.n, cosponsored: cos, laws: sp.laws || 0, source: "details", complete: false, asOf: null };
}

// Where a bill got to, from its latest action. Congress.gov only gives the
// latest action for every bill, so this is approximate but cheap.
const STATUS_SQL = `case
  when b.law_number is not null or b.latest_action like 'Became Public Law%' or b.latest_action like 'Became Private Law%' then 'law'
  when b.latest_action like 'Presented to President%' or b.latest_action like 'Signed by President%' or b.latest_action like '%Vetoed%' or b.latest_action like 'Pocket Veto%' then 'president'
  when b.latest_action like 'Passed%' or b.latest_action like 'Received in the%' or b.latest_action like 'Held at the desk%'
    or b.latest_action like 'Message on%' or b.latest_action like 'Motion to reconsider laid on the table%' or b.latest_action like 'On passage%Passed%'
    or b.latest_action like '%agreed to in%' or b.latest_action like 'Resolution agreed to%' or b.latest_action like '%Agreed to without objection%'
    or b.latest_action like 'Submitted in the Senate, considered, and agreed to%' or b.latest_action like 'Mr. %agreed to%' then 'passed'
  when b.latest_action like 'Reported%' or b.latest_action like 'Placed on%Calendar%' or b.latest_action like 'Ordered to be Reported%'
    or b.latest_action like '%reported%without amendment%' or b.latest_action like '%reported%with amendment%' then 'reported'
  else 'introduced' end`;
const STATUS = ["introduced", "reported", "passed", "president", "law"];

// For every member, how often they voted with their party's majority on
// party-line votes (most Democrats one way, most Republicans the other).
// Independents who caucus with Democrats count with them.
// Members with fewer than minVotes party-line votes (late arrivals) are left out.
function unity(d, congress, chamber, minVotes = 20) {
  const c = ch(chamber), n = cong(congress);
  return d.memo(`unity:${n}:${chamber}:${minVotes}`, () => {
    const rows = d.all(`with pp as materialized (
        select p.vote_id, p.bioguide, p.vote_simple v, case when ${c.party} = 'R' then 'R' else 'D' end pc
        from ${c.pos} p join ${c.votes} hv on hv.id = p.vote_id join ${C}.members m on m.bioguide = p.bioguide
        where hv.congress = ? and p.vote_simple in ('Yea', 'Nay')),
      maj as materialized (select vote_id, pc, case when sum(v = 'Yea') >= sum(v = 'Nay') then 'Yea' else 'Nay' end m from pp group by vote_id, pc),
      pl as materialized (select a.vote_id from maj a join maj r on r.vote_id = a.vote_id and r.pc = 'R' where a.pc = 'D' and a.m <> r.m)
      select pp.bioguide, count(*) n, sum(pp.v = maj.m) agree, (select count(*) from pl) plv
      from pp join pl on pl.vote_id = pp.vote_id join maj on maj.vote_id = pp.vote_id and maj.pc = pp.pc
      group by pp.bioguide`, n);
    const who = new Map(d.all(`select bioguide, name, state, party from ${C}.members`).map((m) => [m.bioguide, m]));
    for (const r of rows) Object.assign(r, who.get(r.bioguide));
    return {
      partyLine: rows[0]?.plv ?? 0, total: d.get(`select count(*) n from ${c.votes} where congress = ?`, n).n,
      members: rows.filter((r) => r.n >= minVotes).map((r) => ({ bioguide: r.bioguide, name: r.name, state: r.state, party: code(r.party), n: r.n, pct: (100 * r.agree) / r.n })),
    };
  });
}

module.exports = {
  id: "congress",
  label: "Congress",
  order: 70,
  needs: [C],
  queries: {
    // Headline counts for one Congress
    overview(d, { congress }) {
      const n = cong(congress);
      return d.memo(`overview:${n}`, () => {
        const s = d.all(`select ${STATUS_SQL} status, count(*) n from ${C}.bills b where b.congress = ? group by 1`, n);
        const by = Object.fromEntries(s.map((r) => [r.status, r.n]));
        return {
          bills: s.reduce((a, r) => a + r.n, 0), status: by,
          laws: by.law || 0,
          houseVotes: d.get(`select count(*) n from ${C}.house_votes where congress = ?`, n).n,
          senateVotes: d.get(`select count(*) n from ${C}.senate_votes where congress = ?`, n).n,
          detailed: d.get(`select count(*) n from ${C}.bills where congress = ? and details_fetched_at is not null`, n).n,
        };
      });
    },

    // Massachusetts members serving in that Congress, with their record there
    delegation(d, { congress }) {
      const n = cong(congress);
      const people = d.all(`select t.bioguide, t.chamber, t.district, m.name, m.party, m.website, m.phone, m.office_address, m.image_url, m.current
        from ${C}.member_terms t join ${C}.members m on m.bioguide = t.bioguide
        where t.state = ? and t.congress = ? order by t.chamber desc, t.district`, MA, n);
      return people.map((p) => {
        const c = p.chamber === "Senate" ? CH.senate : CH.house;
        const v = d.get(`select count(*) n, sum(p.vote_simple = 'Not Voting') missed
          from ${c.pos} p join ${c.votes} hv on hv.id = p.vote_id where hv.congress = ? and p.bioguide = ?`, n, p.bioguide);
        const bc = billCounts(d, n, p.bioguide);
        const committees = d.all(`select c.name, c.parent, cm.title, cm.rank, cm.party side from ${C}.committee_members cm
          join ${C}.committees_current c on c.thomas_id = cm.thomas_id where cm.bioguide = ? order by c.parent is not null, c.name`, p.bioguide);
        const u = unity(d, n, p.chamber === "Senate" ? "senate" : "house").members.find((x) => x.bioguide === p.bioguide);
        return {
          bioguide: p.bioguide, name: p.name, party: code(p.party), partyName: p.party, chamber: p.chamber === "Senate" ? "senate" : "house",
          district: p.district, website: p.website, phone: p.phone, office: p.office_address, image: p.image_url, current: !!p.current,
          votes: v.n, missed: v.missed || 0, sponsored: bc.sponsored, laws: bc.laws, cosponsored: bc.cosponsored,
          countSource: bc.source, countsComplete: bc.complete, countsAsOf: bc.asOf,
          committees: committees.filter((c) => !c.parent).map((c) => ({ name: c.name, title: c.title })),
          subcommittees: committees.filter((c) => c.parent).length,
          unity: u ? u.pct : null,
        };
      });
    },

    // Party unity for every member of a chamber, plus the party-line count
    unity(d, { congress, chamber, minVotes }) { return unity(d, congress, chamber, minVotes == null ? 20 : Math.max(1, +minVotes)); },

    // Roll calls per month, and how many of them split the parties
    byMonth(d, { congress, chamber }) {
      const c = ch(chamber), n = cong(congress);
      return d.memo(`byMonth:${n}:${chamber}`, () => d.all(`select substr(date, 1, 7) month, count(*) n,
          sum(case when ${chamber === "senate" ? "result like '%Confirmed%' or question like '%Nomination%'" : "0"} then 1 else 0 end) noms,
          sum(abs(coalesce(yea, 0) - coalesce(nay, 0)) <= 10) close
        from ${c.votes} where congress = ? and date is not null group by 1 order by 1`, n));
    },

    // Narrowest margins
    closest(d, { congress, chamber, limit = 60 }) {
      const c = ch(chamber), n = cong(congress);
      return d.all(`select v.id, v.date, v.question, v.description, v.result, v.yea, v.nay, v.bill_id, b.title bill_title
        from ${c.votes} v left join ${C}.bills b on b.id = v.bill_id
        where v.congress = ? and v.yea is not null and v.nay is not null and (v.yea + v.nay) > 0
        order by abs(v.yea - v.nay), v.date desc limit ?`, n, Math.min(200, +limit || 60));
    },

    // Votes where Massachusetts members didn't all vote the same way
    maSplits(d, { congress, chamber }) {
      const c = ch(chamber), n = cong(congress);
      return d.memo(`maSplits:${n}:${chamber}`, () => {
        const rows = d.all(`select v.id, v.date, v.question, v.description, v.result, v.yea, v.nay, v.bill_id, b.title bill_title,
            group_concat(case when p.vote_simple = 'Yea' then m.last_name end, ', ') yeas,
            group_concat(case when p.vote_simple = 'Nay' then m.last_name end, ', ') nays,
            sum(p.vote_simple = 'Yea') ma_yea, sum(p.vote_simple = 'Nay') ma_nay
          from ${c.votes} v
          join ${c.pos} p on p.vote_id = v.id
          join ${C}.member_terms t on t.bioguide = p.bioguide and t.congress = v.congress and t.chamber = ? and t.state = ?
          join ${C}.members m on m.bioguide = p.bioguide
          left join ${C}.bills b on b.id = v.bill_id
          where v.congress = ?
          group by v.id having ma_yea > 0 and ma_nay > 0
          order by v.date desc`, c.chamber, MA, n);
        // Who breaks from the rest of the delegation most often
        const breaks = new Map();
        for (const r of rows) {
          const minority = r.ma_yea < r.ma_nay ? r.yeas : r.ma_nay < r.ma_yea ? r.nays : null;
          for (const name of (minority || "").split(", ").filter(Boolean)) breaks.set(name, (breaks.get(name) || 0) + 1);
        }
        return { votes: rows, breaks: [...breaks].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n) };
      });
    },

    // One roll call: totals by party and how Massachusetts voted
    vote(d, { id, chamber }) {
      const c = ch(chamber);
      const v = d.get(`select v.*, b.title bill_title, b.url bill_url from ${c.votes} v left join ${C}.bills b on b.id = v.bill_id where v.id = ?`, id);
      if (!v) throw new Error("Vote not found");
      const parties = d.all(`select ${c.party} party, p.vote_simple vote, count(*) n
        from ${c.pos} p join ${C}.members m on m.bioguide = p.bioguide where p.vote_id = ? group by 1, 2`, id);
      const ma = d.all(`select m.name, m.party, p.vote_simple vote, t.district from ${c.pos} p
        join ${C}.members m on m.bioguide = p.bioguide
        join ${C}.member_terms t on t.bioguide = p.bioguide and t.congress = ? and t.chamber = ? and t.state = ?
        where p.vote_id = ? order by t.district, m.last_name`, v.congress, c.chamber, MA, id);
      return { vote: v, parties: parties.map((p) => ({ ...p, party: code(p.party) })), ma: ma.map((m) => ({ ...m, party: code(m.party) })) };
    },

    // Bill counts by type, status and policy area
    billStats(d, { congress }) {
      const n = cong(congress);
      return d.memo(`billStats:${n}`, () => ({
        byStatus: d.all(`select ${STATUS_SQL} status, count(*) n from ${C}.bills b where b.congress = ? group by 1`, n),
        byType: d.all(`select lower(type) type, count(*) n from ${C}.bills where congress = ? group by 1 order by 2 desc`, n),
        areas: d.all(`select policy_area area, count(*) n, sum(${STATUS_SQL} = 'law') laws from ${C}.bills b
          where b.congress = ? and policy_area is not null group by 1 order by 2 desc`, n),
        detailed: d.get(`select count(*) n from ${C}.bills where congress = ? and details_fetched_at is not null`, n).n,
        total: d.get(`select count(*) n from ${C}.bills where congress = ?`, n).n,
        withArea: d.get(`select count(*) n from ${C}.bills where congress = ? and policy_area is not null`, n).n,
        withIntroduced: d.get(`select count(*) n from ${C}.bills where congress = ? and introduced_date is not null`, n).n,
        // Introduction dates come with details; every bill has a latest action date
        byMonth: d.all(`select substr(introduced_date, 1, 7) month, count(*) n from ${C}.bills b
          where b.congress = ? and introduced_date is not null group by 1 order by 1`, n),
        byActionMonth: d.all(`select substr(latest_action_date, 1, 7) month, count(*) n from ${C}.bills b
          where b.congress = ? and latest_action_date is not null group by 1 order by 1`, n),
      }));
    },

    // Search bills. kinds: "laws" (bills and joint resolutions) or "all"
    bills(d, { congress, q = "", status = "", area = "", kinds = "laws", ma = false, limit = 100 }) {
      const n = cong(congress);
      const where = ["b.congress = ?"], params = [n];
      if (status && STATUS.includes(status)) { where.push(`${STATUS_SQL} = ?`); params.push(status); }
      if (area) { where.push("b.policy_area = ?"); params.push(area); }
      if (ma) {
        const own = `b.sponsor_bioguide in (select bioguide from ${C}.member_terms where state = '${MA}' and congress = b.congress)`;
        where.push(hasTable(d, "member_legislation") ? `(${own} or b.id in (select bill_id from ${C}.member_legislation where role = 'sponsor'))` : own);
      }
      // "H.R. 1", "hr1", "S 146" and "H.J.Res. 7" look up a bill number
      const num = String(q).trim().replace(/\./g, "").match(/^(hr|s|hres|sres|hjres|sjres|hconres|sconres|h j res|s j res|h res|s res|h con res|s con res)\s*(\d+)$/i);
      if (num) { where.push("lower(b.type) = ? and b.number = ?"); params.push(num[1].replace(/\s+/g, "").toLowerCase(), +num[2]); }
      else {
        if (kinds === "laws") where.push("lower(b.type) in ('hr', 's', 'hjres', 'sjres')");
        for (const w of String(q).trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
          where.push("(b.title like ? or b.latest_summary like ?)"); params.push(`%${w}%`, `%${w}%`);
        }
      }
      const sql = `from ${C}.bills b left join ${C}.members s on s.bioguide = b.sponsor_bioguide where ${where.join(" and ")}`;
      const total = d.get(`select count(*) n ${sql}`, ...params).n;
      const rows = d.all(`select b.id, b.type, b.number, b.title, b.latest_action, b.latest_action_date, b.policy_area, b.cosponsor_count,
          ${STATUS_SQL} status, s.name sponsor, s.party sponsor_party, s.state sponsor_state
        ${sql} order by b.latest_action_date desc, b.number desc limit ?`, ...params, Math.min(500, +limit || 100));
      return { total, rows: rows.map((r) => ({ ...r, sponsor_party: r.sponsor_party ? code(r.sponsor_party) : null })) };
    },

    // One bill with everything loaded for it
    bill(d, { id }) {
      const b = d.get(`select b.*, ${STATUS_SQL} status from ${C}.bills b where b.id = ?`, id);
      if (!b) throw new Error("Bill not found");
      const sponsor = b.sponsor_bioguide ? d.get(`select bioguide, name, party, state, district from ${C}.members where bioguide = ?`, b.sponsor_bioguide) : null;
      const cosponsors = d.all(`select s.bioguide, m.name, m.party, m.state, s.date, s.original, s.withdrawn
        from ${C}.bill_cosponsors s left join ${C}.members m on m.bioguide = s.bioguide where s.bill_id = ? order by s.date, m.last_name`, id);
      const actions = d.all(`select date, text, type, source from ${C}.bill_actions where bill_id = ? order by date desc, seq desc`, id);
      const subjects = d.all(`select subject from ${C}.bill_subjects where bill_id = ? order by 1`, id).map((r) => r.subject);
      const summary = d.get(`select action_desc, action_date, text from ${C}.bill_summaries where bill_id = ? order by action_date desc, updated desc limit 1`, id);
      const votes = [
        ...d.all(`select id, date, question, result, yea, nay, 'house' chamber from ${C}.house_votes where bill_id = ?`, id),
        ...d.all(`select id, date, question, result, yea, nay, 'senate' chamber from ${C}.senate_votes where bill_id = ?`, id),
      ].sort((a, b) => String(b.date).localeCompare(String(a.date)));
      return {
        bill: b, sponsor: sponsor && { ...sponsor, party: code(sponsor.party) },
        cosponsors: cosponsors.map((c) => ({ ...c, party: c.party ? code(c.party) : null })),
        actions, subjects, summary, votes, detailed: !!b.details_fetched_at,
        // Until details load, the only cosponsors known are Massachusetts members (from their own records)
        cosponsorsPartial: !b.details_fetched_at,
      };
    },
  },
};

module.exports.STATUS = STATUS;
