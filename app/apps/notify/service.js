// Notifications service: one place that decides what pops up.
//
// Every 15 seconds it checks reminders you set and meetings about to start
// (from the Google app's calendar, refreshed every 5 minutes). Once a day,
// after 9 AM, it asks the Budget app for renewals coming up. Anything due is
// "fired": it joins the waiting list, lights the bell dot, and the overlay
// draws a glass toast (panel.js). When the overlay is hidden, a plain Windows
// toast stands in, and clicking it brings Ivri back with the tab open.
//
// Reminders you set are kept in the store, so they survive a restart. One
// whose time passed while the laptop slept or Ivri was closed fires on the
// next check (and right after waking), saying when it was due. Other apps add
// one with ctx.call("notify", "remind", "call Maria at 3pm"); programs outside
// Ivri (the Claude Code tab) drop one in the inbox (inbox.js, scripts/remind.js).
const fs = require("fs");
const L = require("./lib");
const Inbox = require("./inbox");

let Notification = null, powerMonitor = null;
try { ({ Notification, powerMonitor } = require("electron")); } catch {}

const TICK_MS = 15 * 1000;
const CAL_MS = 5 * 60 * 1000;

function create(ctx, deps = {}) {
  const now = deps.now || (() => Date.now());
  const S = (k, d) => { const v = ctx.settings.get(`apps.notify.${k}`); return v === undefined || v === null ? d : v; };

  let state = Object.assign({ reminders: [], waiting: [], history: [], fired: {}, renewalDay: "" },
    ctx.store.read("state", {}));
  let meetings = [];      // meeting notes from the calendar, refreshed every 5 min
  let calAt = 0, calBusy = false, renewBusy = false, renewTry = 0;
  let timer = null, watcher = null, inboxTimer = null;
  let seq = 0;
  const inboxDir = deps.inboxDir || (ctx.userData ? Inbox.dirFor(ctx.userData) : null);

  const save = () => { state = L.prune(state, now()); ctx.store.write("state", state); };
  const changed = () => { save(); ctx.emit("changed", view()); };
  // The main rail is hidden for a fullscreen video, slideshow or game
  // (main.js, core/fullscreen.js)
  let fullscreen = false;
  if (typeof ctx.on === "function") ctx.on("core:fullscreen", (p) => { fullscreen = !!(p && p.main); });
  const newId = () => `${now().toString(36)}${(++seq).toString(36)}`;

  function view() {
    const t = now();
    const upcoming = [
      ...state.reminders.map((r) => ({ id: r.id, kind: r.kind || "reminder", title: r.text, body: r.snoozed ? `Snoozed until ${L.clock(r.at)}` : L.whenLabel(r.at, t), at: r.at, removable: true })),
      ...meetings.filter((m) => !state.fired[m.key] && m.start > t).map((m) => ({ id: m.key, kind: "meeting", title: m.title, body: `${L.whenLabel(m.start, t)} · ${m.body}`, at: m.start })),
    ].sort((a, b) => a.at - b.at).slice(0, 12);
    // Buttons are worked out here, not when the note was made, so a note
    // kept from an older version offers what this version offers.
    const waiting = state.waiting.map((n) => ({ ...n, acts: L.actionsFor(n.kind) }));
    return { waiting, upcoming, history: state.history.slice(0, 30), quiet: !!S("quiet", false) };
  }

  // ---------- Firing ----------
  // popup false: the item waits in the tab and lights the dot, but no toast
  // (scheduled job failures). A note with a group replaces the one before it.
  function fire(note, { popup = true } = {}) {
    const t = now();
    if (note.key) {
      if (state.fired[note.key]) return null;
      state.fired[note.key] = t;
    }
    const n = { ...note, id: newId(), at: t, seen: false, acts: L.actionsFor(note.kind) };   // view() keeps these up to date
    delete n.fireAt;
    if (n.group) state.waiting = state.waiting.filter((w) => w.group !== n.group);
    state.waiting.unshift(n);
    state.waiting = state.waiting.slice(0, 20);
    ctx.log.info("fired", { kind: n.kind, title: n.title });
    try { ctx.notify.set(n.title); } catch {}
    const quiet = !popup || (!!S("quiet", false) && n.kind !== "meeting");
    const win = ctx.window && ctx.window();
    const shown = win && !win.isDestroyed?.() && win.isVisible?.();
    // A fullscreen app has the main screen: nothing pops, it waits in the tab
    if (quiet || fullscreen) { /* waits */ }
    else if (shown) ctx.emit("show", n);
    else nativeToast(n);
    changed();
    return n;
  }

  // The overlay is hidden: a plain Windows toast, which opens the tab when clicked
  function nativeToast(n) {
    if (!Notification || !Notification.isSupported?.()) return;
    try {
      const toast = new Notification({ title: n.title, body: n.body || "", silent: false });
      toast.on("click", () => {
        const win = ctx.window && ctx.window();
        if (win && !win.isDestroyed()) win.showInactive();
        ctx.emit("open", {});
      });
      toast.show();
    } catch (err) { ctx.log.warn("native toast failed", { error: err.message }); }
  }

  // ---------- Sources ----------
  async function refreshCalendar(force) {
    if (calBusy || (!force && now() - calAt < CAL_MS)) return;
    calBusy = true;
    try {
      const r = await ctx.call("google", "upcoming", 2);
      if (r && r.connected) meetings = L.meetingNotes(r.events, { lead: Number(S("meetingLead", 5)) || 5 });
      calAt = now();
    } catch (err) {
      ctx.log.debug("calendar read failed", { error: err.message });
      calAt = now();
    } finally { calBusy = false; }
  }

  // Once a day, after 9 AM. The Budget card starts Actual if it isn't up.
  async function checkRenewals(force) {
    const d = new Date(now());
    const today = L.ymd(d);
    if (renewBusy || (!force && (state.renewalDay === today || d.getHours() < 9 || now() - renewTry < 60 * L.MIN))) return;
    renewBusy = true;
    renewTry = now(); // a failed read (Actual down, no password) waits an hour before the next try
    try {
      const card = await ctx.call("budget", "card");
      if (card && card.state === "ok") {
        state.renewalDay = today;
        for (const n of L.renewalNotes(card.renewals, { today, days: Number(S("renewalDays", 2)) })) fire(n);
        save();
      }
    } catch (err) {
      ctx.log.debug("renewal check failed", { error: err.message });
    } finally { renewBusy = false; }
  }

  // ---------- Adding reminders ----------
  // `input` is what you'd type ("call Maria at 3pm"), or { text, at } with at
  // in ms (or an ISO date). `late: true` takes a time that has already
  // passed (an inbox file dropped while Ivri was closed), which fires at once.
  function add(input, { at: atArg, late = false, source } = {}) {
    const t = now();
    const obj = input && typeof input === "object" ? input : { text: input };
    const p = L.parseReminder(obj.text, t);
    let given = obj.at ?? atArg;
    if (typeof given === "string" && given.trim() && !/^\d+$/.test(given.trim())) given = Date.parse(given);
    given = Number(given);
    const when = Number.isFinite(given) && given > 0 ? given : p.at;
    if (!when) throw new Error("Add a time, like \"at 3pm\", \"tomorrow 9am\" or \"in 20 min\"");
    if (when <= t - 30 * 1000 && !late) throw new Error(`${L.whenLabel(when, t)} has already passed`);
    const r = { id: newId(), text: p.text, at: Math.round(when) };
    if (source) r.source = String(source).slice(0, 32);
    state.reminders.push(r);
    ctx.log.info("reminder added", { at: new Date(r.at).toISOString(), source: r.source || "tab" });
    changed();
    return { id: r.id, text: r.text, at: r.at, when: L.whenLabel(r.at, t) };
  }

  // Reminders dropped in the inbox folder by scripts/remind.js
  function drainInbox() {
    if (!inboxDir) return 0;
    const { items, bad } = Inbox.drain(inboxDir);
    for (const b of bad) ctx.log.warn("reminder inbox: unreadable file", b);
    let n = 0;
    for (const item of items) {
      try { add({ text: item.text, at: item.at }, { late: true, source: item.source || "inbox" }); n++; }
      catch (err) { ctx.log.warn("reminder inbox: skipped", { error: err.message }); }
    }
    if (n) tick();
    return n;
  }

  function watchInbox() {
    if (!inboxDir) return;
    try {
      fs.mkdirSync(inboxDir, { recursive: true });
      // A rename into the folder wakes this; the 15 second tick is the fallback
      watcher = fs.watch(inboxDir, () => { clearTimeout(inboxTimer); inboxTimer = setTimeout(drainInbox, 300); });
      watcher.on("error", () => {});
      watcher.unref?.();
    } catch (err) { ctx.log.debug("reminder inbox watch failed", { error: err.message }); }
  }

  function tick() {
    const t = now();
    for (const r of L.dueReminders(state.reminders, t)) {
      state.reminders = state.reminders.filter((x) => x.id !== r.id);
      // Late by more than two minutes (asleep, or Ivri was closed): say when it was for
      const body = r.body || (t - r.at > 2 * L.MIN ? `Was due ${L.whenLabel(r.at, t).replace(/^Today at /, "at ")}` : `You set this for ${L.clock(r.at)}`);
      fire({ kind: r.kind || "reminder", title: r.text, body, payee: r.payee, name: r.name });
    }
    for (const m of L.dueMeetings(meetings, t, state.fired)) fire(m);
    // Calls nobody answered leave the list a while after they start
    const gone = state.waiting.filter((n) => L.expired(n, t));
    if (gone.length) {
      state.waiting = state.waiting.filter((n) => !gone.includes(n));
      state.history.unshift(...gone.map((n) => ({ ...n, outcome: L.OUTCOME.missed, doneAt: t })));
      if (!state.waiting.length) try { ctx.notify.clear(); } catch {}
      changed();
    }
    refreshCalendar().then(() => checkRenewals());
  }

  // ---------- Acting on a notification ----------
  async function act(id, action, minutes) {
    const i = state.waiting.findIndex((n) => n.id === id);
    if (i < 0) return view();
    const n = state.waiting[i];
    const t = now();
    state.waiting.splice(i, 1);
    let outcome = L.OUTCOME[action] || "Done";
    // A link that won't open puts the note back where it was instead of losing it
    try {
      if (action === "join" && n.url) await ctx.external.open(n.url);
      if (action === "open" && n.url) await ctx.external.open(n.url);
      // A sign-up code: copy it again and keep the note, in case the clipboard moved on
      if (action === "copy" && n.code) {
        try { require("electron").clipboard.writeText(n.code); } catch {}
        state.waiting.splice(Math.min(i, state.waiting.length), 0, n);
        changed();
        return view();
      }
      if (action === "cancel") await ctx.external.open("https://www.google.com/search?q=" + encodeURIComponent(`how to cancel ${n.name || n.title} subscription`));
    } catch (err) {
      state.waiting.splice(Math.min(i, state.waiting.length), 0, n);
      throw err;
    }
    if (action === "notsub" && n.payee) await ctx.call("budget", "dismissRecurring", n.payee).catch(() => {});
    // Resolve: Claude Code looks at what failed while you carry on. It says
    // what it found in a notification of its own when it's finished.
    if (action === "fix") {
      try {
        const r = await ctx.call("chat", "fix", { title: n.title, body: n.body, group: n.group, key: n.key, at: n.at });
        outcome = r && r.already ? "Claude Code is already on it" : L.OUTCOME.fix;
      } catch (err) {
        outcome = `Couldn't start Claude Code (${err.message})`;
      }
    }
    if (action === "later" || action === "snooze") {
      const at = action === "later" ? L.nextMorning(t) : L.snoozeUntil(minutes, t);
      state.reminders.push({ id: newId(), text: n.title, body: n.body, kind: n.kind === "meeting" ? "reminder" : n.kind, at, snoozed: true, payee: n.payee, name: n.name });
      outcome = `Snoozed until ${L.whenLabel(at, t)}`;
    }
    state.history.unshift({ id: n.id, kind: n.kind, title: n.title, at: n.at, outcome, doneAt: t });
    if (!state.waiting.length) try { ctx.notify.clear(); } catch {}
    changed();
    return view();
  }

  const SAMPLES = {
    meeting: () => ({ kind: "meeting", title: "Test call", body: "Google Meet · sample", url: "https://meet.google.com/", start: now() + 5 * L.MIN, end: now() + 35 * L.MIN }),
    renewal: () => ({ kind: "renewal", title: "Sample service renews Monday", body: "$11.99 · sample", name: "Sample service" }),
    reminder: () => ({ kind: "reminder", title: "Sample reminder", body: `You set this for ${L.clock(now())}` }),
    job: () => ({ kind: "job", group: "job:sample", title: "Sample job didn't work", body: "Nothing really failed. Resolve puts Claude Code on it." }),
  };

  const onResume = () => setTimeout(tick, 3000);

  return {
    start() {
      timer = setInterval(() => { drainInbox(); tick(); }, deps.tickMs || TICK_MS);
      timer.unref?.();
      setTimeout(() => { drainInbox(); tick(); }, 8000).unref?.();
      watchInbox();
      // Back from sleep: anything due while the lid was shut fires now
      try { powerMonitor?.on("resume", onResume); } catch {}
    },
    stop() { clearInterval(timer); clearTimeout(inboxTimer); try { watcher?.close(); } catch {} try { powerMonitor?.removeListener("resume", onResume); } catch {} },
    methods: {
      state: () => view(),
      act,
      // From the tab: "Call Ana at 3pm", or text plus a time from the picker (ms)
      addReminder(text, at) {
        add(text, { at: Number(at) > now() ? Number(at) : undefined });
        return view();
      },
      // For other apps (Ask, voice): "call Maria at 3pm", or { text, at }.
      // Returns { id, text, at, when } so the caller can say what was set.
      remind(input, at) { return add(input, { at, source: "app" }); },
      // What a reminder would be, without adding it ("tomorrow 9am" -> when)
      parse(text) {
        const t = now();
        const p = L.parseReminder(text, t);
        return { text: p.text, at: p.at, when: p.at ? L.whenLabel(p.at, t) : null };
      },
      reminders: () => state.reminders.slice().sort((a, b) => a.at - b.at).map((r) => ({ id: r.id, text: r.text, at: r.at, when: L.whenLabel(r.at, now()) })),
      // Picks up the inbox right away (the tab, tests)
      checkInbox: () => drainInbox(),
      removeReminder(id) {
        state.reminders = state.reminders.filter((r) => r.id !== id);
        changed();
        return view();
      },
      // Opening the tab marks everything seen, which stops the rail glowing
      seen() {
        let any = false;
        for (const n of state.waiting) if (!n.seen) { n.seen = true; any = true; }
        if (any) changed();
        return view();
      },
      clearHistory() { state.history = []; changed(); return view(); },
      setQuiet(on) { ctx.settings.set("apps.notify.quiet", !!on); ctx.emit("changed", view()); return view(); },
      // From other parts of Ivri (the scheduler): { kind, title, body, key, group }
      post(note, opts = {}) {
        if (!note || !note.title) throw new Error("A notification needs a title");
        const clean = { kind: String(note.kind || "reminder"), title: String(note.title).slice(0, 160), body: String(note.body || "").slice(0, 400) };
        if (note.key) clean.key = String(note.key);
        if (note.group) clean.group = String(note.group);
        if (note.url && /^https?:\/\//.test(String(note.url))) clean.url = String(note.url);
        if (note.code) clean.code = String(note.code).slice(0, 16);
        return fire(clean, { popup: opts.popup !== false });
      },
      // "Send a test" in the tab
      test(kind = "reminder") { return fire((SAMPLES[kind] || SAMPLES.reminder)()); },
      // For tests and the debug hook
      debugTick: () => tick(),
      debugRefresh: async () => { await refreshCalendar(true); await checkRenewals(true); return view(); },
    },
  };
}

module.exports = create;
