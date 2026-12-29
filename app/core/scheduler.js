// Nightly and periodic jobs. Apps register jobs through ctx.schedule (the
// "schedule" capability); core registers its own (backups). The scheduler
// runs each job when it's due, holds the Home servers the job needs while it
// runs, and keeps last run, result and duration per job in the core store.
//
// Schedules, all in local time:
//   { daily: "03:00" }
//   { weekly: { day: 0, at: "09:00" } }        day 0 is Sunday
//   { monthly: { day: 1, at: "07:00" } }       a day past the month's end means its last day
//   { every: 30 }                              minutes since the last run
//
// Catch-up: a job whose last slot passed while the laptop slept or Ivri was
// closed runs once at the next chance. Missed slots never pile up, because a
// job is due only when its most recent slot is newer than its last run.
// Slots from before a job was first registered don't count, so a new job
// waits for its first real slot instead of running the moment it appears.
//
// A job's run(api) gets { signal, log, reason } and may return:
//   nothing or { message }      it worked
//   { skipped: "why" }          nothing to do, not a failure
// and throws to fail. A job that runs past its timeout fails and its signal
// is aborted so it can stop child processes.
const fs = require("fs");
const path = require("path");
const { readJSON, writeJSON } = require("./fsx");

const MIN = 60 * 1000;
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

// ---------- Schedule math ----------
function parseAt(at) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(at || ""));
  if (!m || +m[1] > 23 || +m[2] > 59) throw new Error(`Bad time "${at}", use HH:MM`);
  return [+m[1], +m[2]];
}

function checkSchedule(s) {
  if (!s || typeof s !== "object") throw new Error("A job needs a schedule");
  if (s.daily) { parseAt(s.daily); return; }
  if (s.weekly) {
    parseAt(s.weekly.at);
    if (!Number.isInteger(s.weekly.day) || s.weekly.day < 0 || s.weekly.day > 6) throw new Error("weekly.day is 0 (Sunday) to 6");
    return;
  }
  if (s.monthly) {
    parseAt(s.monthly.at);
    if (!Number.isInteger(s.monthly.day) || s.monthly.day < 1 || s.monthly.day > 31) throw new Error("monthly.day is 1 to 31");
    return;
  }
  if (s.every) {
    if (!Number.isFinite(s.every) || s.every < 1) throw new Error("every is a number of minutes, at least 1");
    return;
  }
  throw new Error("Schedule must be daily, weekly, monthly or every");
}

// Local date at a wall-clock time. On the spring-forward night a time that
// doesn't exist (2:30) lands an hour later; in the fall-back hour the first
// of the two moments wins.
function at(y, mo, d, [h, mi]) {
  return new Date(y, mo, d, h, mi, 0, 0).getTime();
}
const daysInMonth = (y, mo) => new Date(y, mo + 1, 0).getDate();

// The slot on the calendar day of `d` (a Date), or null when the schedule has
// no slot that day
function slotOn(s, d) {
  const y = d.getFullYear(), mo = d.getMonth(), day = d.getDate();
  if (s.daily) return at(y, mo, day, parseAt(s.daily));
  if (s.weekly) return d.getDay() === s.weekly.day ? at(y, mo, day, parseAt(s.weekly.at)) : null;
  if (s.monthly) {
    const want = Math.min(s.monthly.day, daysInMonth(y, mo));
    return day === want ? at(y, mo, day, parseAt(s.monthly.at)) : null;
  }
  return null;
}

// Walk calendar days (not 24-hour steps, which drift across DST changes)
function walk(t, step, fn, limit = 400) {
  const d = new Date(t);
  d.setHours(12, 0, 0, 0);
  for (let i = 0; i < limit; i++) {
    const r = fn(d);
    if (r != null) return r;
    d.setDate(d.getDate() + step);
  }
  return null;
}

// First slot strictly after `t`
function nextSlot(s, t) {
  if (s.every) return t + s.every * MIN;
  return walk(t, 1, (d) => { const x = slotOn(s, d); return x != null && x > t ? x : null; });
}

// Last slot at or before `t`
function prevSlot(s, t) {
  if (s.every) return null;
  return walk(t, -1, (d) => { const x = slotOn(s, d); return x != null && x <= t ? x : null; });
}

// When the job should next run, given its stored state
function nextRun(s, st, now) {
  const last = st.lastRun || 0;
  if (s.every) return (last || st.since || now) + s.every * MIN;
  const from = Math.max(last, st.since || 0);
  const owed = prevSlot(s, now);
  if (owed != null && owed > from) return owed; // missed: due now
  return nextSlot(s, Math.max(now, from));
}

function isDue(s, st, now) {
  return nextRun(s, st, now) <= now;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function clock(hm) {
  const [h, m] = parseAt(hm);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
function ordinal(n) { return n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"); }
function describe(s) {
  if (s.daily) return `Every day at ${clock(s.daily)}`;
  if (s.weekly) return `${DAYS[s.weekly.day]}s at ${clock(s.weekly.at)}`;
  if (s.monthly) return `The ${ordinal(s.monthly.day)} of each month at ${clock(s.monthly.at)}`;
  if (s.every) return s.every % 60 === 0 ? `Every ${s.every / 60 === 1 ? "hour" : `${s.every / 60} hours`}` : `Every ${s.every} minutes`;
  return "";
}

// ---------- Run locks ----------
// A headless run (the Windows Scheduled Task) and the normal Ivri can be up
// at the same moment. A lock file per running job, holding the pid, keeps
// them from running the same job twice. A lock whose process is gone is stale.
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; }
}
function createLocks(dir) {
  if (!dir) return { take: () => true, drop: () => {}, heldElsewhere: () => false };
  const file = (id) => path.join(dir, `${id}.lock`);
  // A lock older than any job may run belongs to a crashed run, even if
  // Windows has since handed its pid to another process
  const holder = (id) => {
    try {
      if (Date.now() - fs.statSync(file(id)).mtimeMs > 8 * 60 * MIN) return 0;
      return Number(fs.readFileSync(file(id), "utf8")) || 0;
    } catch { return 0; }
  };
  return {
    take(id) {
      fs.mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 2; i++) {
        try { fs.writeFileSync(file(id), String(process.pid), { flag: "wx" }); return true; }
        catch (err) {
          if (err.code !== "EEXIST") throw err;
          const pid = holder(id);
          if (pid && pid !== process.pid && alive(pid)) return false;
          fs.rmSync(file(id), { force: true }); // stale
        }
      }
      return false;
    },
    drop(id) { if (holder(id) === process.pid) fs.rmSync(file(id), { force: true }); },
    heldElsewhere(id) { const pid = holder(id); return !!pid && pid !== process.pid && alive(pid); },
  };
}

// ---------- The scheduler ----------
// State lives in one JSON file, read fresh every time (not cached), because
// a headless run may have written it since.
function createScheduler({
  file, lockDir, log, getServers = () => null, onFailure = () => {}, onChange = () => {},
  now = () => Date.now(), tickMs = 30 * 1000, startDelayMs = 20 * 1000, popupAfter = 3,
}) {
  const jobs = new Map();     // fullId -> job
  const running = new Map();  // fullId -> Promise
  const aborts = new Map();   // fullId -> AbortController, so quitting can stop child processes
  let timer = null, startTimer = null, stopped = false;

  if (!file) throw new Error("scheduler: file is required");
  const locks = createLocks(lockDir);
  const allState = () => readJSON(file, { jobs: {} }).jobs || {};
  const stateOf = (id) => allState()[id] || {};
  function patch(id, p) {
    const doc = readJSON(file, { jobs: {} });
    doc.jobs = doc.jobs || {};
    doc.jobs[id] = { ...(doc.jobs[id] || {}), ...p };
    writeJSON(file, doc);
  }

  function register(owner, job) {
    if (!job || typeof job !== "object") throw new Error("schedule.add needs a job");
    if (!ID.test(String(job.id || ""))) throw new Error(`Bad job id "${job.id}": lowercase letters, digits and dashes`);
    if (typeof job.run !== "function") throw new Error(`Job ${job.id} needs a run function`);
    checkSchedule(job.schedule);
    const id = `${owner}.${job.id}`;
    if (jobs.has(id)) throw new Error(`Job ${id} is already registered`);
    const j = {
      id, owner, label: String(job.label || job.id), schedule: job.schedule, run: job.run,
      precheck: typeof job.precheck === "function" ? job.precheck : null,
      timeoutMs: Number(job.timeoutMs) > 0 ? Number(job.timeoutMs) : 30 * MIN,
      servers: Array.isArray(job.servers) ? job.servers.map(String) : [],
      important: !!job.important,
      enabledByDefault: job.enabled !== false,
      builtIn: !!job.builtIn, // always on
    };
    jobs.set(id, j);
    if (!stateOf(id).since) patch(id, { since: now() });
    log.info("job registered", { id, schedule: describe(j.schedule), servers: j.servers });
    return id;
  }

  const enabled = (j) => { if (j.builtIn) return true; const e = stateOf(j.id).enabled; return e === undefined ? j.enabledByDefault : !!e; };

  // The limit counts only time the computer is awake. A plain timer counted
  // a night's sleep too and stopped a refresh that had barely run.
  function withTimeout(promise, ms, ac) {
    let t;
    const step = Math.max(10, Math.min(ms, 15000));
    const awake = awakeCounter(step);
    let last = Date.now();
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        t = setInterval(() => {
          const at = Date.now();
          if (awake(at - last) < ms) { last = at; return; }
          reject(new Error(`Took longer than ${Math.round(ms / MIN) || 1} min and was stopped`)); ac.abort();
        }, step);
      }),
    ]).finally(() => clearInterval(t));
  }

  async function execute(j, reason) {
    const started = now();
    const holder = `job:${j.id}`;
    const held = [];
    const ac = new AbortController();
    aborts.set(j.id, ac);
    let result = "ok", message = "";
    log.info("job started", { id: j.id, reason });
    onChange();
    try {
      const skip = j.precheck ? await j.precheck() : null;
      if (skip) { result = "skipped"; message = String(skip); }
      else {
        if (j.servers.length) {
          const servers = getServers();
          if (!servers) throw new Error("Servers aren't ready yet");
          for (const sid of j.servers) {
            try { await servers.start(sid, holder); held.push(sid); }
            catch (err) { throw new Error(`${servers.name?.(sid) || sid} didn't start: ${err.message}`); }
          }
        }
        const out = await withTimeout(Promise.resolve(j.run({ signal: ac.signal, log: log.child(j.id), reason })), j.timeoutMs, ac);
        if (out && out.skipped) { result = "skipped"; message = String(out.skipped); }
        else if (out && out.message) message = String(out.message);
      }
    } catch (err) {
      result = "failed";
      message = (err && err.message) || String(err);
    } finally {
      aborts.delete(j.id);
      const servers = getServers();
      for (const sid of held) { try { servers.release(sid, holder); } catch {} }
    }
    const duration = now() - started;
    const prev = stateOf(j.id);
    const failStreak = result === "failed" ? (prev.failStreak || 0) + 1 : 0;
    patch(j.id, { lastRun: started, lastResult: result, lastMessage: message.slice(0, 500), lastDuration: duration, failStreak, lastReason: reason });
    const entry = { id: j.id, reason, result, message, duration };
    if (result === "failed") {
      log.warn("job failed", { ...entry, failStreak });
      try { await onFailure({ job: view(j), message, failStreak, popup: failStreak >= popupAfter, at: started }); }
      catch (err) { log.warn("job failure notice didn't go through", { id: j.id, error: err.message }); }
    } else log.info(result === "skipped" ? "job skipped" : "job finished", entry);
    onChange();
    return { result, message, duration };
  }

  function run(id, reason = "manual") {
    const j = jobs.get(id);
    if (!j) return Promise.reject(new Error(`No job called ${id}`));
    if (running.has(id)) return running.get(id);
    if (!locks.take(id)) return Promise.resolve({ result: "skipped", message: "Already running in another copy of Ivri", duration: 0, elsewhere: true });
    const p = execute(j, reason).finally(() => { running.delete(id); locks.drop(id); });
    running.set(id, p);
    return p;
  }

  // Every due job, one at a time (they share servers and the disk)
  let ticking = null;
  function tick({ only } = {}) {
    if (ticking) return ticking;
    ticking = (async () => {
      const ran = [];
      for (const j of jobs.values()) {
        if (stopped && !only) break;
        if (only && !only(j)) continue;
        if (!enabled(j) || running.has(j.id) || locks.heldElsewhere(j.id)) continue;
        if (!isDue(j.schedule, stateOf(j.id), now())) continue;
        const r = await run(j.id, stateOf(j.id).lastRun ? "scheduled" : "first");
        if (!r.elsewhere) ran.push({ id: j.id, ...r });
      }
      return ran;
    })().finally(() => { ticking = null; });
    return ticking;
  }

  function view(j) {
    const st = stateOf(j.id);
    const on = enabled(j);
    return {
      id: j.id, owner: j.owner, label: j.label, schedule: describe(j.schedule), servers: j.servers, important: j.important, builtIn: j.builtIn,
      enabled: on, running: running.has(j.id) || locks.heldElsewhere(j.id),
      next: on ? nextRun(j.schedule, st, now()) : null,
      lastRun: st.lastRun || null, lastResult: st.lastResult || null, lastMessage: st.lastMessage || "",
      lastDuration: st.lastDuration ?? null, failStreak: st.failStreak || 0,
    };
  }

  return {
    register,
    run,
    tick,
    list: () => [...jobs.values()].map(view),
    get: (id) => (jobs.has(id) ? view(jobs.get(id)) : null),
    setEnabled(id, on) {
      if (!jobs.has(id)) throw new Error(`No job called ${id}`);
      if (jobs.get(id).builtIn) throw new Error(`${jobs.get(id).label} is always on`);
      // Turning a job back on doesn't make it catch up on what it skipped while off
      patch(id, on ? { enabled: true, since: now() } : { enabled: false });
      log.info("job turned " + (on ? "on" : "off"), { id });
      onChange();
      return view(jobs.get(id));
    },
    // Schedules for the Windows Scheduled Task (important jobs only)
    important: () => [...jobs.values()].filter((j) => j.important && enabled(j)).map((j) => ({ id: j.id, schedule: j.schedule })),
    start() {
      stopped = false;
      clearTimeout(startTimer); clearInterval(timer);
      startTimer = setTimeout(() => tick().catch((err) => log.error("scheduler tick", { error: err.message })), startDelayMs);
      startTimer.unref?.();
      timer = setInterval(() => tick().catch((err) => log.error("scheduler tick", { error: err.message })), tickMs);
      timer.unref?.();
    },
    // Quitting: no new runs, and running jobs are told to stop (load.py and
    // the like would otherwise outlive Ivri)
    stop() {
      stopped = true; clearTimeout(startTimer); clearInterval(timer);
      for (const [id, ac] of aborts) { log.info("job stopped by quit", { id }); ac.abort(); }
    },
    running: () => [...running.keys()],
    idle: () => Promise.all([...running.values()]).then(() => ticking),
  };
}

// Adds up awake time from the gaps between ticks of an interval. A gap much
// longer than the tick means the computer slept; only one tick of it counts.
function awakeCounter(step) {
  let total = 0;
  return (gap) => { total += gap > step * 4 ? step : Math.max(0, gap); return total; };
}

module.exports = { awakeCounter, createScheduler, createLocks, nextSlot, prevSlot, nextRun, isDue, describe, checkSchedule, parseAt };
