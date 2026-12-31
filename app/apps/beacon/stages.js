// Where a Massachusetts bill is on its way to becoming law, worked out from
// its action history. Pure functions, no database, so they can be tested.
//
// The path a bill normally takes in the General Court:
//   filed -> referred to a joint committee -> public hearing -> reported out
//   -> passes the branch it started in -> passes the other branch
//   -> enacted by both -> governor signs (a chapter of the Acts)
// Many bills leave the path early: sent to a study order, folded into a new
// draft, reported unfavorably, withdrawn, or vetoed.

const STEPS = [
  { id: "filed", label: "Filed" },
  { id: "committee", label: "In committee" },
  { id: "hearing", label: "Public hearing" },
  { id: "reported", label: "Reported out" },
  { id: "first", label: "Passes {origin}" },
  { id: "second", label: "Passes {other}" },
  { id: "enacted", label: "Enacted" },
  { id: "law", label: "Signed into law" },
];

const STAGE_LABEL = {
  filed: "Filed",
  committee: "In committee",
  hearing: "Heard in committee",
  reported: "Reported out",
  first: "Passed one branch",
  second: "Passed both branches",
  enacted: "On the governor's desk",
  law: "Law",
  study: "Sent to study",
  draft: "Replaced by new draft",
  unfavorable: "Reported unfavorably",
  withdrawn: "Withdrawn",
  vetoed: "Vetoed",
};

const OTHER = { House: "Senate", Senate: "House" };

function originOf(bill) {
  const n = String(bill.bill_number || bill.id || bill.docket_number || "").toUpperCase();
  return n.startsWith("S") ? "Senate" : "House";
}

// "2025-07-21T11:11:13.98" -> "2025-07-21"
const day = (d) => (d ? String(d).slice(0, 10) : null);

function parseUsDate(s) {
  // "05/06/2025" -> "2025-05-06"
  const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(s || "");
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
}

function parseLongDate(s) {
  // "Wednesday, March 18, 2026" -> "2026-03-18"
  const t = Date.parse(String(s || "").replace(/^\w+day,\s*/i, "") + " UTC");
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
}

function addDays(iso, n) {
  const t = Date.parse(iso + "T00:00:00Z");
  return new Date(t + n * 86400000).toISOString().slice(0, 10);
}

const RX = {
  referred: /referred to the committee on ([^,;]+)/i,
  hearing: /hearing (?:scheduled|rescheduled) (?:for|to) (\d{2}\/\d{2}\/\d{4})/i,
  reported: /reported favorably|recommended (?:bill )?ought to pass|ought to be adopted|reported, referred|committee reported that the matter be placed|reported from the committee|reported .*new draft/i,
  study: /study order/i,
  draft: /(?:accompanied|substituting therefor) a new draft,? see ([HS]\d+)/i,
  // "Reprinted, as amended, see S2543": the amended text goes on under a new number
  reprinted: /(?:reprinted|published),? as amended,? see ([HS]\d+)/i,
  unfavorable: /ought not to pass/i,
  withdrawn: /petition was withdrawn|^\s*withdrawn/i,
  engrossed: /passed to be engrossed|^\s*adopted\s*$|passed to be enacted/i,
  enacted: /^\s*(?:re-)?enacted/i,
  laid: /laid before the governor/i,
  signed: /signed (?:\(in part\) )?by the governor,?\s*(chapter \d+ of the (?:acts|resolves) of \d{4})?/i,
  vetoed: /vetoed by the governor|governor .*veto(?:ed)? the bill/i,
  overridden: /passed over (?:the )?veto|over the governor'?s veto/i,
  returned: /governor returned .* with (?:recommendation of )?amendment/i,
  deadline: /reporting date extended to (.+)$/i,
  waysMeans: /referred to the committee on ((?:House|Senate) Ways and Means)/i,
  rules: /referred to the committee on ((?:House|Senate) Rules|Rules of the two branches[^,]*|House Steering, Policy and Scheduling|Bills in the Third Reading)/i,
};

// Work out the timeline for one bill.
//   bill: { id, bill_number, docket_number, legislation_type }
//   actions: [{ seq, date, branch, action }] in any order
//   hearings: [{ event_date, name, status }] from the hearings table
//   today: "YYYY-MM-DD" (passed in so tests are stable)
function timeline(bill, actions = [], hearings = [], today = new Date().toISOString().slice(0, 10)) {
  const origin = originOf(bill);
  const other = OTHER[origin];
  const acts = [...actions].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const done = {}; // step id -> { date, note }
  let stop = null;
  let deadline = null;
  let lastReferral = null;
  let laidDate = null;
  let returned = null;
  let futureHearing = null;

  for (const a of acts) {
    const text = String(a.action || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const d = day(a.date);
    let m;
    if (!done.filed) done.filed = { date: d };
    if ((m = RX.referred.exec(text))) {
      lastReferral = { committee: m[1].trim(), date: d };
      if (!done.committee) done.committee = { date: d, note: m[1].trim() };
    }
    if ((m = RX.hearing.exec(text))) {
      const when = parseUsDate(m[1]);
      if (when && when <= today) { if (!done.hearing) done.hearing = { date: when }; }
      else if (when) futureHearing = when;
    }
    if ((m = RX.deadline.exec(text))) deadline = parseLongDate(m[1]);
    if ((m = RX.draft.exec(text))) { stop = { kind: "draft", date: d, ref: m[1].toUpperCase(), text }; continue; }
    // Only a reprint by the branch the bill started in replaces it. The other
    // branch reprinting its amended version (the budget, say) leaves the
    // original number as the one that goes to conference and enactment.
    if ((m = RX.reprinted.exec(text)) && a.branch === origin) { stop = { kind: "draft", date: d, ref: m[1].toUpperCase(), text }; continue; }
    if (RX.study.test(text)) { stop = { kind: "study", date: d, text }; continue; }
    if (RX.unfavorable.test(text)) { stop = { kind: "unfavorable", date: d, text }; continue; }
    if (RX.withdrawn.test(text)) { stop = { kind: "withdrawn", date: d, text }; continue; }
    if (RX.reported.test(text) && !done.reported && done.committee) done.reported = { date: d };
    if (RX.engrossed.test(text)) {
      const br = a.branch === origin || a.branch === other ? a.branch : null;
      if (br === origin && !done.first) done.first = { date: d };
      else if (br === other && done.first && !done.second) done.second = { date: d };
      else if (!br && !done.first) done.first = { date: d };
    }
    if (RX.enacted.test(text) && !done.enacted) done.enacted = { date: d };
    if (RX.laid.test(text)) { laidDate = d; returned = null; if (!done.enacted) done.enacted = { date: d }; }
    if (RX.returned.test(text)) returned = { date: d, text };
    if ((m = RX.signed.exec(text))) {
      done.law = { date: d, note: m[1] ? cap(m[1]) : null };
      stop = null;
    }
    if (RX.vetoed.test(text) && !done.law) stop = { kind: "vetoed", date: d, text };
    if (RX.overridden.test(text) && stop && stop.kind === "vetoed") { done.law = { date: d, note: "Veto overridden" }; stop = null; }
  }

  // Hearings from the hearings table count too
  for (const h of hearings) {
    const when = day(h.event_date);
    if (!when) continue;
    if (when <= today && !done.hearing) done.hearing = { date: when };
    if (when > today && (!futureHearing || when < futureHearing)) futureHearing = when;
  }

  // A later step means the earlier ones happened (or were skipped by the rules)
  const order = STEPS.map((s) => s.id);
  let furthest = -1;
  order.forEach((id, i) => { if (done[id]) furthest = i; });
  for (let i = 0; i < furthest; i++) if (!done[order[i]]) done[order[i]] = { date: null, implied: true };

  const currentIdx = stop ? -1 : order.findIndex((id) => !done[id]);
  const steps = STEPS.map((s, i) => {
    const label = s.label.replace("{origin}", origin).replace("{other}", other);
    const d = done[s.id];
    let state = d ? "done" : "todo";
    if (!d && i === currentIdx) state = "next";
    if (!d && stop) state = "off";
    return { id: s.id, label, state, date: d?.date || null, note: d?.note || null, implied: !!d?.implied };
  });

  const stage = done.law ? "law" : stop ? stop.kind : order[Math.max(0, furthest)] || "filed";
  const next = stop || done.law ? null : nextStep(order[currentIdx], { origin, other, deadline, futureHearing, lastReferral, laidDate, returned, today });

  return {
    origin, other, stage, stageLabel: STAGE_LABEL[stage] || stage,
    steps, stop: stop ? { ...stop, label: STAGE_LABEL[stop.kind] } : null,
    next, deadline, futureHearing,
  };
}

function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

// The presumable next step from where the bill sits now
function nextStep(id, { origin, other, deadline, futureHearing, lastReferral, laidDate, returned }) {
  const where = lastReferral?.committee;
  switch (id) {
    case "filed":
    case "committee":
      return { title: "Referral to a joint committee", detail: "The clerk refers the bill to a joint committee, and the other branch concurs" };
    case "hearing":
      return futureHearing
        ? { title: `Hearing on ${futureHearing}`, date: futureHearing, detail: `${where || "The committee"} takes public testimony` }
        : { title: "Public hearing", detail: `${where || "The committee"} must hold a public hearing before it reports` };
    case "reported":
      return {
        title: deadline ? `Committee report due ${deadline}` : "Committee reports the bill out",
        date: deadline || null,
        detail: "Ought to pass, a new draft, or a study order. Joint Rule 10 sets the deadline; committees often extend it",
      };
    case "first":
      return {
        title: `${origin} floor vote`,
        detail: where && /ways and means|rules|steering|third reading/i.test(where)
          ? `Now with ${where}. Then second and third readings and engrossment in the ${origin}`
          : `Usually ${origin} Ways and Means, then second and third readings and engrossment`,
      };
    case "second":
      return {
        title: `${other} floor vote`,
        detail: `${other} Ways and Means, then engrossment. Different versions go back for concurrence or to a conference committee`,
      };
    case "enacted":
      return { title: "Enactment in both branches", detail: "Each branch votes to enact, then the bill is laid before the governor" };
    case "law":
      if (returned) return { title: "Governor's amendment", date: returned.date, detail: "The governor sent it back with an amendment. Both branches vote on it, then it returns to the governor" };
      return {
        title: laidDate ? `Governor acts by ${addDays(laidDate, 10)}` : "Governor's signature",
        date: laidDate ? addDays(laidDate, 10) : null,
        detail: "The governor has 10 days to sign, veto, or return it with an amendment. Unsigned bills become law after 10 days while the Legislature is in session",
      };
    default:
      return null;
  }
}

module.exports = { timeline, originOf, STAGE_LABEL, STEPS, parseLongDate, parseUsDate };
