#!/usr/bin/env node
// Sets an Ivri reminder from a terminal (the Claude Code tab in Ask uses it):
//
//   node app/scripts/remind.js "call Maria at 3pm"
//   node app/scripts/remind.js "renew the parking permit" --at 2026-11-12T09:00
//   node app/scripts/remind.js --check "tomorrow 9am"    (only says when; adds nothing)
//   node app/scripts/remind.js --list                     (what's coming up)
//
// The reminder goes into Ivri's inbox folder (apps/notify/inbox.js), which
// the running Ivri picks up within a second or two. If Ivri is closed, it's
// picked up at the next start and fires then if its time has passed.
// IVRI_USER_DATA points it at a test copy instead of %APPDATA%\ivri.
const fs = require("fs");
const path = require("path");
const L = require("../apps/notify/lib");
const Inbox = require("../apps/notify/inbox");

function usage(code) {
  console.log('Usage: node remind.js "call Maria at 3pm" [--at <date and time>]\n       node remind.js --check "tomorrow 9am"\n       node remind.js --list');
  process.exit(code);
}

function main(argv) {
  const args = argv.slice(2);
  if (!args.length || args.includes("--help") || args.includes("-h")) usage(args.length ? 0 : 1);
  const userData = Inbox.userDataDir();

  if (args.includes("--list")) {
    let state = {};
    try { state = JSON.parse(fs.readFileSync(path.join(userData, "data", "notify", "state.json"), "utf8")); } catch {}
    const list = (state.reminders || []).slice().sort((a, b) => a.at - b.at);
    if (!list.length) return console.log("No reminders set.");
    for (const r of list) console.log(`${L.whenLabel(r.at, Date.now())}  ${r.text}`);
    return;
  }

  const check = args.includes("--check");
  let at = null;
  const words = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--check") continue;
    if (args[i] === "--at") {
      const v = args[++i] || "";
      at = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
      if (!Number.isFinite(at)) { console.error(`Couldn't read the time "${v}". Use something like 2026-11-12T09:00.`); process.exit(2); }
      continue;
    }
    words.push(args[i]);
  }
  const input = words.join(" ").trim();
  if (!input) usage(1);

  const now = Date.now();
  let parsed;
  try { parsed = L.parseReminder(input, now); } catch (err) { console.error(err.message); process.exit(2); }
  const when = at || parsed.at;
  if (!when) { console.error('No time found. Add one, like "at 3pm", "tomorrow 9am" or "in 20 min", or pass --at.'); process.exit(2); }
  if (when < now - 30000) { console.error(`${L.whenLabel(when, now)} has already passed.`); process.exit(2); }
  const label = L.whenLabel(when, now);
  if (check) return console.log(`${parsed.text}: ${label}`);

  Inbox.drop(Inbox.dirFor(userData), { text: parsed.text, at: when, source: "cli", created: now });
  console.log(`Reminder set: ${parsed.text}, ${label}.`);
}

main(process.argv);
