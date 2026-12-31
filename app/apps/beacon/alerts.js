// Tracked bill alerts. After the nightly refresh swaps in a new ma_politics.db,
// each tracked bill is read from yesterday's copy and from the new file, and
// every change becomes one item in Notifications:
//
//   moved        new rows in bill_actions (one item per bill, latest action first)
//   hearing      the bill landed on a hearing agenda (one item per hearing)
//   rescheduled  a hearing it's on moved, changed room, or was cancelled
//
// A bill whose details hadn't been fetched yesterday has nothing to compare
// against, so it starts quietly. Hearings already in the past don't count.
// Pure functions over a node:sqlite handle, so tests use tiny fixture files.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// What one database says about the tracked bills: { id: { bill, actions, hearings } }
function readBills(db, ids) {
  const out = {};
  const has = (t) => !!db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(t);
  if (!has("bills")) return out;
  const bill = db.prepare("select id, bill_number, docket_number, title, details_fetched_at, last_action, last_action_date from bills where id = ?");
  const actions = has("bill_actions") ? db.prepare("select seq, date, branch, action from bill_actions where bill_id = ? order by seq") : null;
  const hearings = has("hearing_bills") && has("hearings")
    ? db.prepare(`select h.event_id, h.name, h.status, h.event_date, h.start_time, h.location, h.rescheduled_to, hb.topic
        from hearing_bills hb join hearings h using(event_id) where hb.bill_id = ? order by h.event_date`)
    : null;
  for (const id of ids) {
    const b = bill.get(String(id));
    if (!b) continue;
    out[b.id] = { bill: { ...b }, actions: actions ? actions.all(b.id).map((r) => ({ ...r })) : [], hearings: hearings ? hearings.all(b.id).map((r) => ({ ...r })) : [] };
  }
  return out;
}

function parts(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(s || ""));
  if (!m) return null;
  return { y: +m[1], mo: +m[2], d: +m[3], h: m[4] == null ? null : +m[4], mi: m[5] == null ? null : +m[5] };
}
// "Nov 6" (the Legislature's times are already Boston time, so no time zone math)
function shortDate(s) {
  const p = parts(s);
  return p ? `${MONTHS[p.mo - 1]} ${p.d}` : "";
}
// "Tue, Nov 18 at 1 PM"
function whenLabel(date, time) {
  const p = parts(date);
  if (!p) return "";
  const day = DAYS[new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay()];
  const t = parts(time) || p;
  let clock = "";
  if (t.h != null && (t.h || t.mi)) {
    const h12 = t.h % 12 || 12;
    clock = ` at ${h12}${t.mi ? ":" + String(t.mi).padStart(2, "0") : ""} ${t.h < 12 ? "AM" : "PM"}`;
  }
  return `${day}, ${MONTHS[p.mo - 1]} ${p.d}${clock}`;
}
const labelOf = (b) => b.bill_number || b.docket_number || b.id;
const actionKey = (a) => `${String(a.date || "").slice(0, 10)}|${String(a.action || "").trim().toLowerCase()}`;
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "..." : s);
// A short stable hash for dedupe keys, so running the alerts twice posts once
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

// before/after: readBills results. today: "YYYY-MM-DD" (local).
// Returns [{ bill, kind, title, body, key, popup }]
function diffBills(before, after, { today } = {}) {
  const out = [];
  for (const [id, now] of Object.entries(after || {})) {
    const was = before?.[id];
    if (!was) continue;
    const label = labelOf(now.bill);
    const name = clip(String(now.bill.title || "").replace(/\s+/g, " ").trim(), 90);

    if (was.bill.details_fetched_at) {
      const seen = new Set(was.actions.map(actionKey));
      const fresh = now.actions.filter((a) => !seen.has(actionKey(a)));
      if (fresh.length) {
        const last = fresh[fresh.length - 1];
        const more = fresh.length > 1 ? ` Plus ${fresh.length - 1} earlier action${fresh.length > 2 ? "s" : ""} since the last refresh.` : "";
        out.push({
          bill: id, kind: "moved",
          title: clip(`${label} moved: ${String(last.action || "").trim()}`, 160),
          body: `${[last.branch, shortDate(last.date)].filter(Boolean).join(", ")}. ${name ? `${name}.` : ""}${more}`.trim(),
          key: `bill:${id}:moved:${hash(fresh.map(actionKey).join("\n"))}`,
          popup: false,
        });
      }
    }

    const old = new Map(was.hearings.map((h) => [h.event_id, h]));
    for (const h of now.hearings) {
      const prev = old.get(h.event_id);
      const day = String(h.event_date || "").slice(0, 10);
      const where = [h.name, h.location].filter(Boolean).join(", ");
      if (!prev) {
        if (today && day && day < today) continue;
        out.push({
          bill: id, kind: "hearing",
          title: clip(`${label} has a hearing ${whenLabel(h.event_date, h.start_time)}`, 160),
          body: `${where}${name ? `. ${name}` : ""}`,
          key: `bill:${id}:hearing:${h.event_id}`,
          popup: true,
        });
        continue;
      }
      const cancelled = /cancel/i.test(h.status || "") && !/cancel/i.test(prev.status || "");
      const moved = (h.event_date || "") !== (prev.event_date || "") || (h.start_time || "") !== (prev.start_time || "");
      const room = (h.location || "") !== (prev.location || "");
      if (!cancelled && !moved && !room) continue;
      if (today && day && day < today && !moved) continue;
      const title = cancelled ? `${label} hearing on ${shortDate(prev.event_date)} was cancelled`
        : moved ? `${label} hearing moved to ${whenLabel(h.event_date, h.start_time)}`
          : `${label} hearing ${shortDate(h.event_date)} is in a new room`;
      out.push({
        bill: id, kind: "rescheduled",
        title: clip(title, 160),
        body: cancelled ? `${h.name || "The committee"} cancelled it${h.rescheduled_to ? `, rescheduled to ${whenLabel(h.rescheduled_to) || h.rescheduled_to}` : ""}.` : where,
        key: `bill:${id}:hearing:${h.event_id}:${hash([h.status, h.event_date, h.start_time, h.location].join("|"))}`,
        popup: true,
      });
    }
  }
  return out;
}

module.exports = { readBills, diffBills, whenLabel, shortDate };
