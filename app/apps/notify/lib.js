// Notifications: what should pop up, and when. Pure functions, no Electron.
//
// Three sources feed one list:
//   meetings   Google Calendar events with a video link, a few minutes before they start
//   renewals   charges the Budget app expects soon (detected from Actual)
//   reminders  ones you set yourself, at a time
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function cleanText(s) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  if (!t) throw new Error("Type something to be reminded of");
  return t.slice(0, 200);
}

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (t) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

// "Today at 2:00 PM", "Tomorrow at 9:00 AM", "Mon, Nov 9 at 9:00 AM"
function whenLabel(at, now) {
  const d = new Date(at), n = new Date(now);
  const days = Math.round((new Date(ymd(d) + "T00:00").getTime() - new Date(ymd(n) + "T00:00").getTime()) / DAY);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow"
    : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  return `${day} at ${clock(at)}`;
}

// Words for a renewal date: "today", "tomorrow", "Monday", or "Nov 21"
function dayWord(nextYmd, todayYmd) {
  const d = new Date(nextYmd + "T12:00"), t = new Date(todayYmd + "T12:00");
  const days = Math.round((d - t) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 7) return d.toLocaleDateString("en-US", { weekday: "long" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// Actual keeps amounts in cents
const money = (cents) => "$" + (Math.abs(Number(cents) || 0) / 100).toFixed(2);

// Next 9 AM after `now` (used for "tomorrow" and "remind me later")
function nextMorning(now, hour = 9) {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

function snoozeUntil(minutes, now) {
  const m = Number(minutes);
  if (m === 1440 || !Number.isFinite(m) || m <= 0) return nextMorning(now);
  return now + Math.round(m) * MIN;
}

// Reads a time out of a typed or spoken reminder and returns { text, at },
// with at = null when no time was found. Understands:
//   "call Ana in 20 min", "in an hour", "in half an hour", "in 2 days"
//   "at 3pm", "at 3", "3:30", "15:30", "at noon", "midnight"
//   "today", "tonight", "tomorrow", "tomorrow morning", "this evening"
//   "on Monday", "next Friday at 2", "Nov 12 at 10am", "11/20"
// A bare hour ("at 3") picks the next time it comes round, and on another
// day 1 to 6 means the afternoon. A day with no time means 9 AM.
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const PART_HOUR = { morning: 9, afternoon: 14, evening: 18, tonight: 20, night: 20 };

function parseReminder(input, now) {
  const original = cleanText(input);
  let text = ` ${original} `;
  // Takes the first match out of the text
  const take = (re) => {
    const m = text.match(re);
    if (m) text = text.slice(0, m.index) + " " + text.slice(m.index + m[0].length);
    return m;
  };
  const midnight = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d; };
  const addDays = (t, n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); };

  let rel = null, dayOffset = null, date = null, dow = null, nextWeek = false, part = null, time = null;
  let m;

  // "in 20 min", "in an hour", "in half an hour", "in 2 days"
  m = take(/\b(?:in|after)\s+(half an|an?|\d+(?:\.\d+)?)\s*(minutes?|mins?|m|hours?|hrs?|hr|h|days?|d|weeks?|wks?|w)\b/i);
  if (m) {
    const n = /^half/i.test(m[1]) ? 0.5 : /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
    const u = m[2].toLowerCase();
    if (u[0] === "m") rel = n * MIN;
    else if (u[0] === "h") rel = n * 60 * MIN;
    else dayOffset = Math.max(1, Math.round(n * (u[0] === "w" ? 7 : 1)));
  }

  // Days
  if (dayOffset == null) {
    if (take(/\b(?:the\s+)?day after tomorrow\b/i)) dayOffset = 2;
    else if (take(/\b(?:tomorrow|tmrw|tmr)\b/i)) dayOffset = 1;
    else if (take(/\btoday\b/i)) dayOffset = 0;
  }
  if (take(/\btonight\b/i)) { part = "tonight"; if (dayOffset == null) dayOffset = 0; }
  else if ((m = take(/\b(?:this\s+|in the\s+)?(morning|afternoon|evening)\b/i))) part = m[1].toLowerCase();
  else if (take(/\bat night\b/i)) part = "night";
  m = take(/\b(?:(on|next|this|by)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i)
    || take(/\b(on|next|this|by)\s+(sun|mon|tues?|wed|thu|thurs?|fri|sat)\b\.?/i);
  if (m && dayOffset == null) { dow = WEEKDAYS.indexOf(m[2].slice(0, 3).toLowerCase()); nextWeek = /next/i.test(m[1] || ""); }
  m = take(/\b(?:on\s+)?(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i)
    || take(/\b(?:on\s+)?(\d{1,2})\/(\d{1,2})\b/);
  if (m) {
    const month = /^\d/.test(m[1]) ? Number(m[1]) - 1 : MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    const day = Number(m[2]);
    if (month >= 0 && month < 12 && day >= 1 && day <= 31) {
      const d = midnight(now);
      d.setMonth(month, day);
      if (d < midnight(now)) d.setFullYear(d.getFullYear() + 1);
      date = d;
    }
  }

  // Times
  if ((m = take(/\b(?:(?:at|by)\s+|@\s*)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\b\.?/i))) {
    time = { h: (Number(m[1]) % 12) + (/p/i.test(m[3]) ? 12 : 0), min: Number(m[2] || 0) };
  } else if ((m = take(/\b(?:at\s+)?(noon|midday|midnight)\b/i))) {
    time = { h: /night/i.test(m[1]) ? 0 : 12, min: 0 };
    if (time.h === 0 && dayOffset == null && !date && dow == null) dayOffset = 1;
  } else if ((m = take(/\b(?:(?:at|by)\s+|@\s*)?(\d{1,2}):(\d{2})\b/i))) {
    time = { h: Number(m[1]), min: Number(m[2]), loose: Number(m[1]) >= 1 && Number(m[1]) <= 12 };
  } else if ((m = take(/\b(?:at|by|@)\s*(\d{1,2})\b(?![:/.]\d|\s*(?:%|st|nd|rd|th))/i))) {
    time = { h: Number(m[1]), min: 0, loose: Number(m[1]) >= 1 && Number(m[1]) <= 12 };
  }
  if (time && (time.h > 23 || time.min > 59)) time = null;

  let at = null;
  if (rel != null) at = now + rel;
  else if (time || part || dayOffset != null || date || dow != null) {
    // The day it's on, at midnight; null means "the next time it comes round"
    let day = null;
    if (date) day = date;
    else if (dayOffset != null) { day = midnight(now); day.setDate(day.getDate() + dayOffset); }
    else if (dow != null) {
      day = midnight(now);
      let diff = (dow - day.getDay() + 7) % 7;
      if (diff === 0 && nextWeek) diff = 7;
      day.setDate(day.getDate() + diff);
    }
    const isToday = day && day.getTime() === midnight(now).getTime();
    const atOn = (d, h, min) => { const x = new Date(d); x.setHours(h, min, 0, 0); return x.getTime(); };
    if (time) {
      let hours = [time.h];
      if (time.loose && time.h !== 12) {
        if (part && part !== "morning") hours = [time.h + 12];
        else if (part === "morning") hours = [time.h];
        else if (day && !isToday) hours = [time.h <= 6 ? time.h + 12 : time.h];
        else hours = [time.h, time.h + 12];
      }
      const base = day || midnight(now);
      at = hours.map((h) => atOn(base, h, time.min)).find((t) => t > now) ?? atOn(base, hours[0], time.min);
      if (at <= now && !day) {
        // Gone for today: tomorrow, reading a loose 1 to 6 as the afternoon
        const h = time.loose && time.h <= 6 && !part ? time.h + 12 : hours[0];
        at = atOn(addDays(midnight(now), 1), h, time.min);
      } else if (at <= now && dow != null && !date && dayOffset == null) {
        at = addDays(at, 7);
      }
    } else {
      const h = part ? PART_HOUR[part] : 9;
      if (day) at = atOn(day, h, 0);
      else {
        at = atOn(midnight(now), h, 0);
        if (at <= now) at = atOn(addDays(midnight(now), 1), h, 0);
      }
      if (at <= now && dow != null && !date) at = addDays(at, 7);
    }
  }

  text = text.replace(/\s+/g, " ").trim();
  let prev;
  do {
    prev = text;
    text = text
      .replace(/^(?:please\s+)?(?:remind me(?:\s+(?:to|that|about))?|set an? reminder(?:\s+(?:to|for))?|reminder:?|to)(?:\s+|$)/i, "")
      .replace(/\s+(?:at|on|by|in|for|and)$/i, "")
      .replace(/^[,.;:\s-]+|[,.;:\s-]+$/g, "")
      .trim();
  } while (text !== prev);
  return { text: text ? text[0].toUpperCase() + text.slice(1) : "Reminder", at };
}

// Calendar events (from the Google app's `upcoming`) to meeting notes. Only
// timed events with a video link count; each fires `lead` minutes before.
function meetingNotes(events, { lead = 5 } = {}) {
  const out = [];
  for (const e of events || []) {
    if (!e || e.allDay || !e.meet || !e.start) continue;
    const start = Date.parse(e.start);
    if (!Number.isFinite(start)) continue;
    const kind = e.meetKind || (/zoom\.us/i.test(e.meet) ? "Zoom" : /meet\.google/i.test(e.meet) ? "Google Meet" : /teams\.microsoft/i.test(e.meet) ? "Teams" : "Video call");
    out.push({
      key: `meet:${e.id || e.title}:${start}`,
      kind: "meeting",
      title: String(e.title || "Meeting").slice(0, 120),
      body: kind + (e.calendar ? ` · ${e.calendar}` : ""),
      url: e.meet,
      start,
      end: Date.parse(e.end) || start + 30 * MIN,
      fireAt: start - lead * MIN,
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

// Renewals from the Budget card to renewal notes, for the ones `days` or
// fewer away
function renewalNotes(renewals, { today, days = 2 } = {}) {
  return (renewals || [])
    .filter((r) => r && r.next && Number.isFinite(r.inDays) && r.inDays >= 0 && r.inDays <= days)
    .map((r) => ({
      key: `renew:${r.payee}:${r.next}`,
      kind: "renewal",
      title: `${r.name} renews ${dayWord(r.next, today)}`,
      body: `${money(r.amount)} on ${new Date(r.next + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}`,
      name: r.name,
      payee: r.payee,
      next: r.next,
    }));
}

// Which notes should fire now: meetings whose lead time has come and that
// haven't started more than a minute ago, reminders whose time has come.
function dueMeetings(notes, now, fired = {}) {
  return notes.filter((n) => !fired[n.key] && n.fireAt <= now && n.start > now - MIN);
}
function dueReminders(reminders, now) {
  return (reminders || []).filter((r) => r.at && r.at <= now);
}

// A waiting meeting nobody answered drops out 15 minutes after it starts
function expired(note, now) {
  return note.kind === "meeting" && note.start && now > note.start + 15 * MIN;
}

// What each kind offers. The first is the main button.
function actionsFor(kind) {
  if (kind === "meeting") return [["join", "Join"], ["skip", "Not now"]];
  if (kind === "renewal") return [["keep", "Keep"], ["cancel", "Cancel it"], ["later", "Later"]];
  // An error gets Resolve, which sets Claude Code on it in the background
  if (kind === "job") return [["fix", "Resolve"], ["done", "OK"]];
  if (kind === "bill" || kind === "fix") return [["done", "OK"]];
  if (kind === "deal") return [["open", "Open listing"], ["done", "Dismiss"]];
  if (kind === "page") return [["open", "Open page"], ["done", "Dismiss"]];
  if (kind === "code") return [["copy", "Copy"], ["done", "Done"]];
  return [["done", "Done"], ["snooze", "Snooze"]];
}

const OUTCOME = {
  join: "Joined", skip: "Skipped", keep: "Kept", cancel: "Looked up how to cancel", later: "Reminding tomorrow",
  notsub: "Not a subscription", done: "Done", snooze: "Snoozed", missed: "Missed", remove: "Removed",
  fix: "Claude Code is on it", open: "Opened",
};

// Drop old fired keys (3 days) and old history (7 days, 100 items)
function prune(state, now) {
  const fired = {};
  for (const [k, t] of Object.entries(state.fired || {})) if (now - t < 3 * DAY) fired[k] = t;
  const history = (state.history || []).filter((h) => now - (h.doneAt || 0) < 7 * DAY).slice(0, 100);
  return { ...state, fired, history };
}

module.exports = {
  MIN, DAY, cleanText, whenLabel, dayWord, money, nextMorning, snoozeUntil, parseReminder, ymd, clock,
  meetingNotes, renewalNotes, dueMeetings, dueReminders, expired, actionsFor, OUTCOME, prune,
};
