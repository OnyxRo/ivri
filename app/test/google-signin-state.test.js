// The Google app tells "signed out" apart from "signed in, but Google can't be
// reached": the Tasks panel and the mail reader must not ask you to sign in
// again just because the Wi-Fi is down.
const test = require("node:test");
const assert = require("node:assert/strict");
const create = require("../apps/google/service");

// Plain Node has no safeStorage: tokens are kept base64 only, as when Windows
// can't encrypt
const electronPath = require.resolve("electron");
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { safeStorage: { isEncryptionAvailable: () => false } } };

function fakeCtx({ signedIn }) {
  const data = {};
  if (signedIn) {
    const a = { access: "old", expiry: 0, refresh: "r1", scope: "" };
    data.auth = { enc: false, blob: Buffer.from(JSON.stringify(a)).toString("base64") };
  }
  const settings = { "apps.google.clientId": "id.apps.googleusercontent.com", "apps.google.clientSecret": "s" };
  return {
    id: "google", emitted: [],
    log: { info() {}, warn() {}, debug() {}, error() {} },
    emit() {}, on() {},
    store: { read: (k, d) => (k in data ? data[k] : d), write: (k, v) => { data[k] = v; } },
    settings: { get: (k) => settings[k], set: (k, v) => { settings[k] = v; }, onChange() {} },
    external: { open() {}, openPath() {}, reveal() {} },
  };
}

test("offline while signed in says so instead of asking to sign in", async (t) => {
  const real = global.fetch;
  global.fetch = async () => { throw new Error("fetch failed"); };
  t.after(() => { global.fetch = real; });
  const s = create(fakeCtx({ signedIn: true }));
  const r = await s.methods.inbox(10);
  assert.equal(r.signedIn, true);
  assert.match(r.error, /Couldn't reach Google/);
  await assert.rejects(s.methods.message("abc123"), /Couldn't reach Google/);
  await assert.rejects(s.methods.archive(["abc123"]), /permission|Couldn't reach/);
});

test("signed out still says sign in", async () => {
  const s = create(fakeCtx({ signedIn: false }));
  const r = await s.methods.inbox(10);
  assert.equal(r.signedIn, false);
  await assert.rejects(s.methods.message("abc123"), /Sign in to Google first/);
});

test("a token Google rejects early is refreshed once and the call retried", async (t) => {
  const real = global.fetch;
  const seen = [];
  global.fetch = async (url, opts = {}) => {
    seen.push(String(url));
    if (String(url).includes("oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "new", expires_in: 3600 }), { status: 200 });
    const auth = opts.headers && opts.headers.Authorization;
    if (auth === "Bearer new" && seen.filter((u) => u.includes("/threads")).length === 1) return new Response("{}", { status: 401 });
    return new Response(JSON.stringify({ threads: [] }), { status: 200 });
  };
  t.after(() => { global.fetch = real; });
  const s = create(fakeCtx({ signedIn: true }));
  const r = await s.methods.inbox(10);
  assert.equal(r.signedIn, true);
  assert.equal(r.error, undefined);
  assert.equal(seen.filter((u) => u.includes("/threads")).length, 2);
});

test("linking a calendar address that doesn't give a calendar says so", async (t) => {
  const real = global.fetch;
  let answer;
  global.fetch = async () => answer();
  t.after(() => { global.fetch = real; });
  const s = create(fakeCtx({ signedIn: false }));
  const url = "https://calendar.google.com/calendar/ical/x/private-y/basic.ics";
  answer = () => new Response("nope", { status: 404 });
  await assert.rejects(s.methods.setCalendar(url), /Saved, but the calendar answered 404/);
  answer = () => new Response("<html><body>Sign in</body></html>", { status: 200 });
  await assert.rejects(s.methods.setCalendar(url), /web page, not a calendar/);
  answer = () => { throw new Error("fetch failed"); };
  await assert.rejects(s.methods.setCalendar(url), /Saved, but couldn't reach that calendar address/);
  answer = () => new Response("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n", { status: 200 });
  const r = await s.methods.setCalendar(url);
  assert.equal(r.connected, true);
});
