// Hearing helpers for Beacon: a Google Calendar event link, an .ics file, and
// how to send testimony (read from the hearing's malegislature.gov page).
//
// Hearing times in ma_politics are State House wall-clock times with no zone
// ("2026-11-24T13:00:00"). The API gives no end time, so events run two hours.
const TZ = "America/New_York";
const HOURS = 2;

// Wall-clock time in a zone to a UTC Date, daylight saving included
function zonedToUtc(wall, tz = TZ) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?)?/.exec(String(wall || ""));
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, s = 0] = m.slice(1).map((x) => Number(x || 0));
  const want = Date.UTC(y, mo - 1, d, h, mi, s);
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
    const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    if (shown === want) break;
    guess += want - shown;
  }
  return new Date(guess);
}

const pad = (n) => String(n).padStart(2, "0");
const utcStamp = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
// "2026-11-24T13:00:00" -> "20261124T130000", plus the end HOURS later (local)
function localStamps(wall) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d))?/.exec(String(wall || ""));
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1);
  if (h == null) {
    // No time: an all-day event
    const next = new Date(Date.UTC(+y, +mo - 1, +d + 1));
    return { start: `${y}${mo}${d}`, end: `${next.getUTCFullYear()}${pad(next.getUTCMonth() + 1)}${pad(next.getUTCDate())}`, allDay: true };
  }
  const end = new Date(Date.UTC(+y, +mo - 1, +d, +h + HOURS, +mi));
  return { start: `${y}${mo}${d}T${h}${mi}00`, end: `${end.getUTCFullYear()}${pad(end.getUTCMonth() + 1)}${pad(end.getUTCDate())}T${pad(end.getUTCHours())}${pad(end.getUTCMinutes())}00`, allDay: false };
}

// "H5674" -> "H.5674", the way the Legislature writes it
const billLabel = (n) => String(n || "").replace(/^(H|S|HD|SD)\.?(\d+)$/i, (_m, a, b) => `${a.toUpperCase()}.${b}`);
const roomText = (loc) => (!loc ? "" : /^[A-Z]?-?\d+[A-Z]?$/i.test(String(loc).trim()) ? `Room ${String(loc).trim()}, State House` : String(loc));

// What every calendar format shares, from a Beacon hearing() result:
// { hearing, committee, bills: [{ number, title }] }
function eventParts(d) {
  const h = d.hearing || {};
  const committee = d.committee?.full_name || h.name || "Committee";
  const bills = (d.bills || []).map((b) => b.number).filter(Boolean);
  const when = h.start_time || h.event_date;
  const room = roomText(h.location);
  const written = /written testimony only/i.test(h.location || "");
  const location = written ? "Written testimony only" : [room, h.address && !/State House/i.test(room) ? h.address : /State House/i.test(room) ? "24 Beacon St, Boston, MA 02133" : ""].filter(Boolean).join(", ");
  const title = `Hearing: ${committee}${bills.length && bills.length <= 3 ? ` (${bills.map(billLabel).join(", ")})` : ""}`;
  const list = (d.bills || []).slice(0, 40).map((b) => `${billLabel(b.number)}${b.title ? `: ${b.title}` : ""}`);
  const more = (d.bills || []).length - list.length;
  const details = [
    h.description ? String(h.description).trim() : "",
    `Committee: ${committee}`,
    location ? `Where: ${location}` : "",
    list.length ? `Bills:\n${list.join("\n")}${more > 0 ? `\n...and ${more} more` : ""}` : "",
    h.url ? `Hearing page: ${h.url}` : "",
  ].filter(Boolean).join("\n\n");
  return { id: h.event_id, when, title, details, location, url: h.url || "" };
}

// A Google Calendar "add event" link (no sign-in or write access needed:
// Google shows a filled-in event to save)
function googleCalendarUrl(d) {
  const e = eventParts(d);
  const t = localStamps(e.when);
  if (!t) return null;
  const q = new URLSearchParams({ action: "TEMPLATE", text: e.title, dates: `${t.start}/${t.end}`, ctz: TZ, details: e.details.slice(0, 1800), location: e.location });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

// iCalendar text escaping and 75-octet line folding (RFC 5545)
const icsEscape = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
function fold(line) {
  const out = [];
  let cur = "", bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; bytes = 0; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

// An .ics file for one hearing, times in UTC so every calendar app reads them the same
function icsText(d, now = new Date()) {
  const e = eventParts(d);
  const t = localStamps(e.when);
  if (!t) return null;
  const times = t.allDay
    ? [`DTSTART;VALUE=DATE:${t.start}`, `DTEND;VALUE=DATE:${t.end}`]
    : (() => { const s = zonedToUtc(e.when); return [`DTSTART:${utcStamp(s)}`, `DTEND:${utcStamp(new Date(s.getTime() + HOURS * 3600000))}`]; })();
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Ivri//Beacon Hill Data//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:hearing-${e.id || "x"}@beacon.ivri`,
    `DTSTAMP:${utcStamp(now)}`,
    ...times,
    `SUMMARY:${icsEscape(e.title)}`,
    `DESCRIPTION:${icsEscape(e.details)}`,
    e.location ? `LOCATION:${icsEscape(e.location)}` : null,
    e.url ? `URL:${e.url}` : null,
    "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean);
  return lines.map(fold).join("\r\n") + "\r\n";
}

// How a hearing takes testimony, from its malegislature.gov page:
// { emails: [...] (who written testimony goes to), online (MyLegislature's
// form is open), onlineUntil ("Friday, December 04 at 6:00 PM") }
function testimonyInfo(page) {
  const text = String(page || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#x2B;/gi, "+").replace(/&#39;|&#x27;/gi, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
  const emails = [];
  // Sentences about sending testimony; the "questions may be directed to" and
  // accessibility contacts are left out
  // (titles like "Rep." and "Sen." don't end a sentence)
  for (const s of text.split(/(?<!\b(?:Rep|Sen|St|Mr|Ms|Mrs|Dr|No|Rm)\.)(?<=[.!?])\s+(?=[A-Z])/)) {
    if (!/testimony/i.test(s) || !/(e-?mail|submit|sent|send|addressed)/i.test(s) || /question|accessib/i.test(s)) continue;
    for (const m of s.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
      const e = m[0].replace(/\.+$/, "");
      if (!emails.some((x) => x.toLowerCase() === e.toLowerCase())) emails.push(e);
    }
  }
  const until = /Online Testimony will be accepted until\s+(.+?)\s*\.\s/i.exec(text);
  return { emails, online: /submit testimony online/i.test(text), onlineUntil: until ? until[1].trim() : null };
}

const fdate = (iso) => {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(iso || ""));
  if (!m) return "";
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

// A mailto: for written testimony to a hearing's committee, with the hearing
// and bills in the subject and the details the committees ask for in the body
function testimonyMailto(d, emails, billNumbers) {
  const list = [...new Set((emails || []).filter(Boolean))];
  if (!list.length) return null;
  const h = d.hearing || {};
  const committee = d.committee?.full_name || h.name || "";
  const bills = (billNumbers && billNumbers.length ? billNumbers : (d.bills || []).map((b) => b.number)).filter(Boolean).map(billLabel);
  const few = bills.length && bills.length <= 3;
  const subject = `Testimony${few ? ` on ${bills.join(", ")}` : ""}: ${committee} hearing, ${fdate(h.event_date)}`;
  const body = [
    `Testimony for the ${committee} hearing on ${fdate(h.event_date)}${h.url ? ` (${h.url})` : ""}`,
    "",
    `Bill number(s): ${few ? bills.join(", ") : ""}`,
    "Name:", "Mailing address:", "Phone:", "Organization:", "", "",
  ].join("\r\n");
  return `mailto:${list.join(",")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

module.exports = { zonedToUtc, localStamps, eventParts, googleCalendarUrl, icsText, testimonyInfo, testimonyMailto, billLabel, TZ };
