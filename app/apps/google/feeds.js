// Gmail unread feed and calendar (iCal) parsing. Pure functions, no Electron.

const decode = (s) => String(s || "")
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
const tagText = (xml, name) => { const m = String(xml).match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)); return m ? decode(m[1]).trim() : ""; };

// mail.google.com/mail/u/0/feed/atom: unread count plus the newest unread threads
function parseAtom(xml) {
  const text = String(xml || "");
  if (!/<feed[\s>]/.test(text)) return null;
  const count = Number(tagText(text, "fullcount")) || 0;
  const items = [...text.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, 10).map(([, e]) => {
    const link = (e.match(/<link[^>]*href="([^"]+)"/) || [])[1] || "";
    const author = (e.match(/<author>([\s\S]*?)<\/author>/) || [])[1] || "";
    return {
      title: tagText(e, "title") || "(no subject)",
      summary: tagText(e, "summary"),
      from: tagText(author, "name") || tagText(author, "email"),
      at: tagText(e, "issued") || tagText(e, "modified"),
      link: decode(link),
    };
  });
  return { count, items };
}

// Events between from and to (Date) from an .ics text, recurring ones
// expanded, sorted by start. Needs node-ical.
function eventsFromIcs(text, from, to) {
  const ical = require("node-ical");
  const data = ical.sync.parseICS(String(text || ""));
  const out = [];
  for (const ev of Object.values(data)) {
    if (!ev || ev.type !== "VEVENT" || !ev.start) continue;
    if (String(ev.status || "").toUpperCase() === "CANCELLED") continue;
    let list;
    if (ev.rrule) {
      try { list = ical.expandRecurringEvent(ev, { from, to }); } catch { list = []; }
    } else list = [{ start: ev.start, end: ev.end || ev.start, summary: ev.summary, isFullDay: ev.datetype === "date" }];
    for (const x of list) {
      const start = new Date(x.start), end = new Date(x.end || x.start);
      if (end < from || start > to) continue;
      const allDay = !!(x.isFullDay ?? ev.datetype === "date");
      // All-day ends are exclusive; drop ones that ended at today's midnight
      if (allDay && end <= from && start < from) continue;
      out.push({
        title: String((x.summary && x.summary.val) || x.summary || ev.summary || "Busy"),
        start: start.toISOString(), end: end.toISOString(), allDay,
        location: String(ev.location || ""),
        meet: require("./oauth").meetLink({ location: String(ev.location || ""), description: String(ev.description || "") }),
        url: /^https?:/.test(String(ev.url || "")) ? String(ev.url) : "",
      });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

// Google Calendar's "Secret address in iCal format" or any public .ics link
function isIcsUrl(s) {
  try { const u = new URL(String(s).trim().replace(/^webcal:/i, "https:")); return u.protocol === "https:" || u.protocol === "http:"; } catch { return false; }
}

module.exports = { parseAtom, eventsFromIcs, isIcsUrl };
