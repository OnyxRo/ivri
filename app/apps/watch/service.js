// Watched pages: Ivri's own page watching (in place of changedetection.io).
// Each watch is a web address with a label, an optional CSS selector for the
// part of the page that matters, an optional "only when the new text
// contains" keyword, how often to look, and an on/off switch. The list lives
// in Settings, under Watched pages.
//
// The "Check watched pages" job runs every 30 minutes and reads each watch
// that's due. The first read is the baseline. After that, a real change (see
// lib.js for what's ignored) becomes a quiet item in Notifications with Open
// page and a short "what changed", and a push to the ntfy topic in
// apps.watch.ntfyTopic when one is set. A page that can't be read waits
// longer each time (doubling, up to a day); the third failure in a row posts
// one quiet notice, and nothing more until it has worked again.
const L = require("./lib");
const { online } = require("../../core/net");
const testmode = require("../../core/testmode");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const MAX_BYTES = 3 * 1024 * 1024;
const FETCH_MS = 30 * 1000;

function create(ctx, deps = {}) {
  const now = deps.now || (() => Date.now());
  const doFetch = deps.fetch || ((...a) => globalThis.fetch(...a));
  const sealed = deps.testmode ?? testmode.on;   // test mode: no network at all
  const S = (k, d) => { const v = ctx.settings.get(`apps.watch.${k}`); return v === undefined || v === null || v === "" ? d : v; };

  let watches = (ctx.store.read("watches", { list: [] }).list || []).map((w) => { try { return L.cleanWatch(w); } catch { return null; } }).filter(Boolean);
  let state = ctx.store.read("state", {});     // id -> { lastTry, lastOk, lastChange, summary, fails, failSince, lastError, noticed }
  let snaps = ctx.store.read("snaps", {});     // id -> { lines, at }
  const busy = new Set();

  const saveWatches = () => ctx.store.write("watches", { list: watches });
  const saveState = () => ctx.store.write("state", state);
  const saveSnaps = () => ctx.store.write("snaps", snaps);
  const changed = () => ctx.emit("changed", view());
  const find = (id) => watches.find((w) => w.id === id);

  function view() {
    return {
      watches: watches.map((w) => ({ ...w, every: L.intervalLabel(w.interval), status: state[w.id] || {}, checking: busy.has(w.id) })),
      suggestions: L.SUGGESTIONS,
      intervals: L.INTERVALS.map((m) => ({ minutes: m, label: L.intervalLabel(m) })),
      ntfy: !!S("ntfyTopic", ""),
    };
  }

  // The page's HTML, or throws with a short reason
  async function read(url) {
    if (sealed) throw new Error("Test mode doesn't read web pages");
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_MS);
    let res;
    try {
      res = await doFetch(url, {
        signal: ac.signal, redirect: "follow",
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5", "accept-language": "en-US,en;q=0.9" },
      });
      if (!res.ok) throw Object.assign(new Error(L.errorText(null, res.status)), { status: res.status });
      const type = String(res.headers?.get?.("content-type") || "").toLowerCase();
      if (type && !/html|xml|^text\//.test(type)) throw new Error(`The page is ${type.split(";")[0]}, not text`);
      return String(await res.text()).slice(0, MAX_BYTES);
    } catch (err) {
      if (err.status) throw err;
      throw new Error(L.errorText(err));
    } finally { clearTimeout(timer); }
  }

  async function push(note) {
    const topic = String(S("ntfyTopic", "")).trim();
    if (!topic || sealed) return false;
    const server = String(S("ntfyServer", "https://ntfy.sh")).replace(/\/+$/, "");
    try {
      const r = await doFetch(server, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(L.ntfyMessage(topic, note)) });
      if (!r.ok) throw new Error(`ntfy answered ${r.status}`);
      return true;
    } catch (err) { ctx.log.warn("ntfy push failed", { error: err.message }); return false; }
  }

  async function post(note) {
    try { await ctx.call("notify", "post", note, { popup: false }); }
    catch (err) { ctx.log.warn("couldn't post to Notifications", { error: err.message }); }
  }

  // One watch, now. Returns "first" | "same" | "filtered" | "changed" | "failed".
  async function check(w) {
    if (busy.has(w.id)) return "busy";
    busy.add(w.id);
    const st = state[w.id] = { ...(state[w.id] || {}) };
    st.lastTry = now();
    changed();
    try {
      const html = await read(w.url);
      const { lines, missing } = L.extract(html, w.selector);
      if (missing) throw new Error(`Nothing on the page matches "${w.selector}"`);
      if (!lines.length) throw new Error("The page had no readable text (it may build itself with scripts)");
      const before = snaps[w.id] && snaps[w.id].lines;
      const result = L.compare(w, before, lines);
      snaps[w.id] = { lines, at: now() };
      saveSnaps();
      Object.assign(st, { lastOk: now(), fails: 0, failSince: 0, lastError: "", noticed: false });
      if (result.kind === "changed") {
        const note = L.changeNote(w, result, L.fingerprint(lines));
        st.lastChange = now();
        st.summary = note.body;
        await post(note);
        await push(note);
        ctx.log.info("watched page changed", { id: w.id, added: result.added.length, removed: result.removed.length });
      } else if (result.kind === "filtered") {
        ctx.log.debug("watched page changed, no keyword", { id: w.id });
      }
      return result.kind;
    } catch (err) {
      st.fails = (st.fails || 0) + 1;
      if (st.fails === 1) st.failSince = now();
      st.lastError = err.message;
      ctx.log.warn("watched page failed", { id: w.id, fails: st.fails, error: err.message });
      if (st.fails >= L.FAIL_NOTICE_AT && !st.noticed) {
        st.noticed = true;
        await post(L.failNote(w, st));
      }
      return "failed";
    } finally {
      busy.delete(w.id);
      if (find(w.id)) state[w.id] = st; else delete state[w.id];
      saveState();
      changed();
    }
  }

  // Every due watch, one at a time
  async function checkDue({ signal } = {}) {
    const due = watches.filter((w) => L.isDue(w, state[w.id], now()));
    const tally = { checked: 0, changed: 0, failed: 0 };
    for (const w of due) {
      if (signal?.aborted) break;
      const r = await check(w);
      tally.checked++;
      if (r === "changed") tally.changed++;
      if (r === "failed") tally.failed++;
    }
    return tally;
  }

  ctx.schedule.add({
    id: "check",
    label: "Check watched pages",
    schedule: { every: 30 },
    timeoutMs: 20 * 60 * 1000,
    precheck: () => (sealed ? "Test mode doesn't read web pages"
      : !watches.some((w) => w.enabled) ? "No pages watched (Settings, Watched pages)"
        : !watches.some((w) => L.isDue(w, state[w.id], now())) ? "Nothing due yet" : null),
    run: async ({ signal }) => {
      if (!(await (deps.online || online)())) return { skipped: "No internet connection" };
      const t = await checkDue({ signal });
      // A page that fails is reported on its own (backoff, one notice), so the job itself doesn't fail
      const parts = [`${t.checked} checked`];
      if (t.changed) parts.push(`${t.changed} changed`);
      if (t.failed) parts.push(`${t.failed} couldn't be read`);
      return { message: parts.join(", ") };
    },
  });

  return {
    methods: {
      list: () => view(),
      add(input) {
        const w = L.cleanWatch(input, { now: now() });
        if (watches.some((x) => x.url === w.url && x.selector === w.selector)) throw new Error("That page is already watched");
        watches.push(w);
        saveWatches();
        changed();
        // The baseline right away, so the first change is caught on the next check
        if (w.enabled && !sealed) check(w).catch(() => {});
        return view();
      },
      update(id, patch) {
        const w = find(id);
        if (!w) throw new Error("That watch is gone");
        const next = L.cleanWatch({ ...w, ...(patch || {}) }, { id: w.id });
        // A different page or part of it starts a fresh baseline
        if (next.url !== w.url || next.selector !== w.selector) { delete snaps[id]; saveSnaps(); state[id] = {}; saveState(); }
        // Turned back on after failing: try at the normal pace again
        if (next.enabled && !w.enabled && state[id]) { state[id] = { ...state[id], fails: 0, noticed: false }; saveState(); }
        Object.assign(w, next);
        saveWatches();
        changed();
        return view();
      },
      remove(id) {
        watches = watches.filter((w) => w.id !== id);
        delete state[id]; delete snaps[id];
        saveWatches(); saveState(); saveSnaps();
        changed();
        return view();
      },
      async checkNow(id) {
        const w = find(id);
        if (!w) throw new Error("That watch is gone");
        if (sealed) throw new Error("Test mode doesn't read web pages");
        const r = await check(w);
        const st = state[id] || {};
        const said = { first: "Saved the page as it is now", same: "No change", filtered: "Changed, but not with your keyword", changed: st.summary || "Changed", failed: st.lastError || "Couldn't read it", busy: "Already checking" };
        return { result: r, message: said[r] || r, view: view() };
      },
      open(id) {
        const w = find(id);
        if (!w) throw new Error("That watch is gone");
        return ctx.external.open(w.url);
      },
      // For tests: every due watch now
      debugCheckDue: () => checkDue(),
    },
  };
}

module.exports = create;
