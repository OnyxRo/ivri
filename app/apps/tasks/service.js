// Tasks: a plain to-do list. Add a task, tick it off to remove it.
// Every thread in the Gmail Primary inbox shows up in the same list as a
// task, so new mail lands here on its own. Ticking an email off archives it
// in Gmail; if someone replies, Gmail puts it back in the inbox and it comes
// back here.
//
// It works the other way too: archiving in Gmail takes the task off this
// list, since the list is the inbox. The google app notices the mailbox
// changed within 30 seconds and says so, and anything about to show the
// list (the panel opening, Home coming back to the front) asks for a fresh
// copy first, so what you're looking at is never more than MAIL_TTL old.
const L = require("./lib");

// How long a copy of the inbox is good for when nobody asked for a fresh one
const MAIL_TTL = 10 * 1000;

function create(ctx) {
  let state = ctx.store.read("todo", null);
  if (!state) {
    // First run after the old Everdo-style app: keep its open tasks
    const old = ctx.store.read("tasks", { items: [] });
    state = { items: L.migrate(old) };
    ctx.store.write("todo", state);
  }
  state.items = state.items || [];
  // The whole inbox shows (an earlier "only new email" cutoff was dropped)
  if (state.mailSince) { delete state.mailSince; ctx.store.write("todo", state); }

  let mail = { signedIn: false, items: [], at: 0, error: null, canModify: true, canBlock: true };
  let lastRemoved = null;
  let loading = null;
  let lastSig = "";

  function changed(reason) { ctx.emit("changed", { reason, count: state.items.length + mail.items.length }); }
  function save(reason) { ctx.store.write("todo", state); changed(reason); }

  // Pull the inbox from the Google app. Quietly empty when not signed in.
  function loadMail() {
    if (loading) return loading;
    loading = (async () => {
      try {
        const r = await ctx.call("google", "inbox", 50);
        mail = { signedIn: !!r.signedIn, items: (r.items || []).map(L.fromMail), at: Date.now(), error: r.error || null,
          canModify: r.canModify !== false, canBlock: r.canBlock !== false };
        const sig = [r.signedIn, (r.items || []).length, r.error].join("|");
        if (sig !== lastSig) { lastSig = sig; ctx.log.info("inbox", { signedIn: !!r.signedIn, inbox: (r.items || []).length, newest: (r.items || [])[0]?.at, error: r.error }); }
      } catch (err) {
        mail = { ...mail, at: Date.now(), error: err.message };
        ctx.log.warn("inbox failed", { error: err.message });
      } finally { loading = null; }
      changed("mail");
    })();
    return loading;
  }

  const api = {
    // `fresh` asks Gmail now: for the panel opening or Home coming back,
    // so an email archived in Gmail a second ago is already gone from here
    async list(opts) {
      if ((opts && opts.fresh) || Date.now() - mail.at > MAIL_TTL) await loadMail();
      return { items: L.merge(state.items, mail.items), signedIn: mail.signedIn, error: mail.error, canModify: mail.canModify, canBlock: mail.canBlock };
    },
    // add("text") or add({ title, highlight })
    add(title) {
      const o = typeof title === "object" && title ? title : { title };
      const it = L.newTask(o.title, Date.now(), !!o.highlight);
      state.items.unshift(it);
      save("add");
      return it;
    },
    // Tick off: a task is deleted, an email is archived in Gmail
    async remove(id) {
      id = String(id || "");
      if (L.isMail(id)) {
        const thread = L.threadId(id);
        await ctx.call("google", "archive", [thread]);
        mail.items = mail.items.filter((m) => m.id !== id);
        lastRemoved = { mail: thread };
        changed("remove");
        return { ok: true, mail: true };
      }
      const i = state.items.findIndex((t) => t.id === id);
      if (i < 0) throw new Error("That task is already gone");
      lastRemoved = { task: state.items[i], at: i };
      state.items.splice(i, 1);
      save("remove");
      return { ok: true };
    },
    // Undo the last removal
    async undo() {
      const r = lastRemoved;
      lastRemoved = null;
      if (!r) return false;
      if (r.mail) { await ctx.call("google", "unarchive", [r.mail]); await loadMail(); return true; }
      state.items.splice(Math.min(r.at, state.items.length), 0, r.task);
      save("undo");
      return true;
    },
    rename(id, title) {
      const t = state.items.find((x) => x.id === id);
      if (!t) throw new Error("That task is already gone");
      t.title = L.cleanTitle(title);
      save("rename");
      return t;
    },
    // Yellow highlight on or off (toggles when `on` is left out)
    highlight(id, on) {
      const t = state.items.find((x) => x.id === id);
      if (!t) throw new Error("That task is already gone");
      if (on == null ? !t.highlight : on) t.highlight = true; else delete t.highlight;
      save("highlight");
      return t;
    },
    // An email opens in the mail reader inside Ivri Home (main.js hears
    // "tasks:read"); openInGmail is the old way, a Chrome tab
    openMail(id) {
      const thread = L.threadId(id);
      if (!/^[\w-]+$/.test(thread)) throw new Error("No such email");
      ctx.emit("read", { thread });
      return true;
    },
    openInGmail(id) { return ctx.call("google", "openThread", L.threadId(id)); },
    blockSender(id) {
      const m = mail.items.find((x) => x.id === id);
      if (!m || !m.addr) throw new Error("No sender to block");
      return ctx.call("google", "block", [m.addr]).then((r) => { loadMail(); return r; });
    },
    refresh: async () => { mail.at = 0; await loadMail(); return true; },
  };

  const offs = [];
  return {
    start() {
      // New mail, archive, sign in or out: refresh the inbox part of the list
      offs.push(ctx.on("google:mail", () => loadMail()));
      offs.push(ctx.on("google:changed", () => loadMail()));
      const t = setTimeout(loadMail, 3000);
      t.unref?.();
    },
    stop() { offs.forEach((off) => typeof off === "function" && off()); },
    methods: api,
  };
}

module.exports = create;
