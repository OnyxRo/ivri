// Watched pages: text extraction, the CSS selector, diffing that ignores
// noise, the keyword filter, backoff, and the service end to end with a fake
// fetch (no network, no real ntfy).
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../apps/watch/lib");
const createWatch = require("../apps/watch/service");

const page = (inner, extra = "") => `<html><head><title>T</title><style>.x{}</style><script>var s="<p>no</p>";</script></head>
<body><nav><a>Home</a><a>About</a></nav><header>Site banner</header>${extra}
<form id="form1"><main>${inner}</main></form><footer>Copyright 2026 Agency</footer></body></html>`;

test("extract keeps the content and drops scripts, menus, header and footer, but not ASP.NET forms", () => {
  const { lines } = L.extract(page("<h1>Guidance</h1><ul><li>Advisory&nbsp;on &amp; masks</li><li>Budget memo</li></ul>"));
  assert.deepEqual(lines, ["Guidance", "Advisory on & masks", "Budget memo"]);
});

test("a selector picks only that part of the page", () => {
  const html = page(`<div id="side"><p>Weather: sunny</p></div>
    <div class="list agenda"><div class="item"><p>Dec 16 meeting</p></div><p>Jan 20 meeting</p></div>
    <table data-kind="jobs"><tr><td>Policy analyst</td><td>Boston</td></tr></table>`);
  assert.deepEqual(L.extract(html, ".agenda").lines, ["Dec 16 meeting", "Jan 20 meeting"]);
  assert.deepEqual(L.extract(html, "div.agenda .item p").lines, ["Dec 16 meeting"]);
  assert.deepEqual(L.extract(html, "main > #side").lines, ["Weather: sunny"]);
  assert.deepEqual(L.extract(html, '[data-kind="jobs"]').lines, ["Policy analyst Boston"]);
  assert.deepEqual(L.extract(html, "#side, table").lines, ["Weather: sunny", "Policy analyst Boston"]);
  assert.equal(L.extract(html, ".nothing-here").missing, true);
  assert.throws(() => L.parseSelector("div:nth-child(2)"), /Can't read the selector/);
});

test("nested elements of the same tag close at the right place", () => {
  const html = `<div class="a"><div><p>inner</p></div><p>still a</p></div><p>outside</p>`;
  assert.deepEqual(L.extract(html, ".a").lines, ["inner", "still a"]);
});

test("whitespace, order, clocks, 'updated' stamps and counters aren't changes", () => {
  const before = ["Hearing on H.100", "Agenda   posted", "Last updated: Dec 13, 2026 at 4:05 PM", "Page generated 2026-12-13T21:05:00Z", "1,204 views", "42", "Board vote", "Posted 5 minutes ago"];
  const after = ["Board vote", "Hearing on  H.100", "agenda posted", "Last updated: Dec 14, 2026 at 9:15 AM", "Page generated 2026-12-14T14:15:00Z", "1,377 views", "43", "Posted 2 hours ago"];
  assert.equal(L.diffLines(before, after).changed, false);
});

test("real changes come back as added and removed lines", () => {
  const d = L.diffLines(["Dec 16 meeting", "Job: Analyst", "Job: Analyst"], ["Dec 16 meeting", "Jan 20 meeting", "Job: Analyst"]);
  assert.deepEqual(d.added, ["Jan 20 meeting"]);
  assert.deepEqual(d.removed, ["Job: Analyst"]);
  // "Updated guidance" is content, not a stamp
  assert.ok(L.normLine("Updated guidance for school districts"));
  assert.equal(L.normLine("Last modified December 3, 2026"), "");
  // A lone date stays (it may be a meeting's)
  assert.ok(L.normLine("December 16, 2026"));
});

test("compare: first read, same, keyword filter and summary", () => {
  const w = { id: "a", label: "BESE", keyword: "" };
  assert.equal(L.compare(w, null, ["x"]).kind, "first");
  assert.equal(L.compare(w, ["x"], [" x "]).kind, "same");
  const r = L.compare(w, ["Old item"], ["Old item", "New agenda for Dec 16", "Minutes for Nov"]);
  assert.equal(r.kind, "changed");
  assert.equal(r.summary, 'New: "New agenda for Dec 16". Plus 1 more new line.');
  const k = { ...w, keyword: "budget, charter" };
  assert.equal(L.compare(k, ["Old item"], ["Old item", "New agenda for Dec 16"]).kind, "filtered");
  const hit = L.compare(k, ["Old item"], ["Old item", "New agenda for Dec 16", "Charter school vote"]);
  assert.equal(hit.kind, "changed");
  assert.match(hit.summary, /^New: "Charter school vote"/);
  assert.equal(L.compare(w, ["A", "B"], ["A"]).summary, 'Removed: "B".');
});

test("due times and backoff", () => {
  const w = { enabled: true, interval: 60 };
  const t = 10 * L.DAY;
  assert.equal(L.isDue(w, {}, t), true);
  assert.equal(L.isDue(w, { lastTry: t - 30 * L.MIN }, t), false);
  assert.equal(L.isDue({ ...w, interval: 30 }, { lastTry: t - 29 * L.MIN }, t), true);   // two minutes of slack
  assert.equal(L.isDue(w, { lastTry: t - 90 * L.MIN, fails: 1 }, t), false);   // 2 hours after one failure
  assert.equal(L.waitMs(w, 3), 8 * 60 * L.MIN);
  assert.equal(L.waitMs(w, 10), L.DAY);
  assert.equal(L.isDue({ ...w, enabled: false }, {}, t), false);
});

test("cleanWatch checks the address and fills defaults", () => {
  const w = L.cleanWatch({ url: "www.doe.mass.edu/news/", interval: 7 }, { now: 1 });
  assert.equal(w.url, "https://www.doe.mass.edu/news/");
  assert.equal(w.label, "doe.mass.edu");
  assert.equal(w.interval, 60);
  assert.equal(w.enabled, true);
  assert.throws(() => L.cleanWatch({ url: "" }), /web address/);
  assert.throws(() => L.cleanWatch({ url: "file:///C:/x" }), /Only web pages/);
  assert.throws(() => L.cleanWatch({ url: "https://a.b", selector: "a:hover" }), /selector/);
});

// ---------- The service, with fakes ----------
function harness({ pages = {}, sealed = false, topic = "" } = {}) {
  let t = 100 * L.DAY;
  const store = {}, posted = [], pushed = [], fetched = [], jobs = [];
  const fetch = async (url, opts = {}) => {
    if (opts.method === "POST") { pushed.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200 }; }
    fetched.push(url);
    const p = pages[url];
    if (p instanceof Error) throw p;
    if (typeof p === "number") return { ok: false, status: p, headers: { get: () => "text/html" }, text: async () => "" };
    return { ok: true, status: 200, headers: { get: () => "text/html; charset=utf-8" }, text: async () => p };
  };
  const ctx = {
    log: { info() {}, warn() {}, debug() {} },
    emit() {},
    settings: { get: (k) => (k === "apps.watch.ntfyTopic" ? topic : undefined) },
    store: { read: (k, d) => (k in store ? JSON.parse(store[k]) : d), write: (k, v) => { store[k] = JSON.stringify(v); } },
    schedule: { add: (j) => jobs.push(j) },
    call: async (app, method, note, opts) => { posted.push({ app, method, note, opts }); return note; },
  };
  const svc = createWatch(ctx, { fetch, now: () => t, testmode: sealed, online: async () => true });
  return { svc, ctx, posted, pushed, fetched, jobs, pages, advance: (ms) => { t += ms; } };
}

test("a change posts one quiet note and an ntfy push; the same page again posts nothing", async () => {
  const url = "https://example.org/agendas";
  const h = harness({ pages: { [url]: page("<p>Dec 16 meeting</p>") }, topic: "my-topic" });
  const job = h.jobs[0];
  assert.equal(job.id, "check");
  assert.equal(job.precheck(), "No pages watched (Settings, Watched pages)");
  await h.svc.methods.add({ url, label: "Agendas", interval: 30 });
  await new Promise((r) => setImmediate(r));   // the baseline read started by add
  assert.equal(h.posted.length, 0);

  h.advance(30 * L.MIN);
  h.pages[url] = page("<p>Dec 16 meeting</p><p>Jan 20 meeting</p>", "<p>Updated 2:15 PM</p>");
  assert.equal(job.precheck(), null);
  const r = await job.run({});
  assert.equal(r.message, "1 checked, 1 changed");
  assert.equal(h.posted.length, 1);
  const { note, opts } = h.posted[0];
  assert.deepEqual([h.posted[0].app, h.posted[0].method, opts.popup], ["notify", "post", false]);
  assert.equal(note.kind, "page");
  assert.equal(note.title, "Agendas changed");
  assert.equal(note.url, url);
  assert.match(note.body, /Jan 20 meeting/);
  assert.equal(h.pushed.length, 1);
  assert.equal(h.pushed[0].url, "https://ntfy.sh");
  assert.deepEqual(h.pushed[0].body, { topic: "my-topic", title: "Agendas changed", message: note.body, click: url, tags: ["eyes"] });

  h.advance(30 * L.MIN);
  h.pages[url] = page("<p>Jan 20 meeting</p>  <p>Dec 16   meeting</p>", "<p>Updated 2:45 PM</p>");
  await job.run({});
  assert.equal(h.posted.length, 1);
});

test("failures back off and give one quiet notice, not one per check", async () => {
  const url = "https://example.org/blocked";
  const h = harness({ pages: { [url]: 403 } });
  await h.svc.methods.add({ url, label: "Blocked", interval: 30 });
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 12; i++) { h.advance(30 * L.MIN); await h.svc.methods.debugCheckDue(); }
  // 1 at add, then backoff: 1h, 2h, 4h waits fit in 6 hours
  assert.ok(h.fetched.length < 6, `fetched ${h.fetched.length} times`);
  const notes = h.posted.map((p) => p.note);
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /Can't read Blocked/);
  assert.match(notes[0].body, /refused the request \(403\)/);
  const st = h.svc.methods.list().watches[0].status;
  assert.ok(st.fails >= 3);
});

test("keyword: a change without the word updates the snapshot quietly", async () => {
  const url = "https://example.org/jobs";
  const h = harness({ pages: { [url]: page("<p>Analyst</p>") } });
  await h.svc.methods.add({ url, keyword: "policy", interval: 30 });
  await new Promise((r) => setImmediate(r));
  h.advance(31 * L.MIN);
  h.pages[url] = page("<p>Analyst</p><p>Receptionist</p>");
  await h.svc.methods.debugCheckDue();
  assert.equal(h.posted.length, 0);
  h.advance(31 * L.MIN);
  h.pages[url] = page("<p>Analyst</p><p>Receptionist</p><p>Policy director</p>");
  await h.svc.methods.debugCheckDue();
  assert.equal(h.posted.length, 1);
  assert.match(h.posted[0].note.body, /Policy director/);
});

test("test mode reads nothing", async () => {
  const h = harness({ sealed: true, pages: { "https://example.org/": page("<p>x</p>") } });
  await h.svc.methods.add({ url: "https://example.org/" });
  assert.equal(h.jobs[0].precheck(), "Test mode doesn't read web pages");
  await assert.rejects(h.svc.methods.checkNow(h.svc.methods.list().watches[0].id), /Test mode/);
  assert.equal(h.fetched.length, 0);
});

test("starts empty with suggestions; remove and switch off work", async () => {
  const h = harness({ sealed: true });
  const v = h.svc.methods.list();
  assert.deepEqual(v.watches, []);
  const added = await h.svc.methods.add({ url: "https://example.org/a" });
  const id = added.watches[0].id;
  await assert.rejects(async () => h.svc.methods.add({ url: "https://example.org/a" }), /already watched/);
  assert.equal(h.svc.methods.update(id, { enabled: false }).watches[0].enabled, false);
  assert.deepEqual(h.svc.methods.remove(id).watches, []);
});

test("Notifications offers Open page on a watched page note", () => {
  assert.deepEqual(require("../apps/notify/lib").actionsFor("page"), [["open", "Open page"], ["done", "Dismiss"]]);
});
