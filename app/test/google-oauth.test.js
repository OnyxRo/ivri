const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const O = require("../apps/google/oauth");

test("PKCE challenge is the S256 hash of the verifier", () => {
  const p = O.pkce();
  const want = crypto.createHash("sha256").update(p.verifier).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.equal(p.challenge, want);
  assert.ok(p.verifier.length >= 43);
  assert.notEqual(O.pkce().state, p.state);
});

test("consent link asks for offline access on a loopback address", () => {
  const u = new URL(O.authUrl({ clientId: "1-x.apps.googleusercontent.com", redirect: "http://127.0.0.1:5123", challenge: "c", state: "s", loginHint: "me@gmail.com" }));
  assert.equal(u.origin + u.pathname, O.AUTH);
  assert.equal(u.searchParams.get("redirect_uri"), "http://127.0.0.1:5123");
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("login_hint"), "me@gmail.com");
  assert.ok(u.searchParams.get("scope").includes("gmail.modify"));
  assert.ok(u.searchParams.get("scope").includes("calendar.readonly"));
});

test("callback checks state and reads the code or the error", () => {
  assert.deepEqual(O.parseCallback("/?state=s&code=abc", "s"), { code: "abc" });
  assert.match(O.parseCallback("/?state=x&code=abc", "s").error, /didn't match/);
  assert.equal(O.parseCallback("/?error=access_denied&state=s", "s").error, "Sign-in was cancelled");
  assert.deepEqual(O.parseCallback("/favicon.ico", "s"), { ignore: true });
});

test("client file: Desktop app accepted, web app refused", () => {
  const ok = O.parseClientFile(JSON.stringify({ installed: { client_id: "123-abc.apps.googleusercontent.com", client_secret: "GOCSPX-x" } }));
  assert.deepEqual(ok, { clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-x" });
  assert.throws(() => O.parseClientFile(JSON.stringify({ web: { client_id: "1.apps.googleusercontent.com" } })), /Desktop app/);
  assert.throws(() => O.parseClientFile("nope"), /isn't a Google client file/);
  assert.throws(() => O.cleanClient("abc", ""), /apps.googleusercontent.com/);
});

test("token forms carry the verifier and secret", () => {
  const f = O.codeForm({ code: "c", verifier: "v", redirect: "http://127.0.0.1:1", clientId: "id", clientSecret: "sec" });
  assert.equal(f.get("code_verifier"), "v");
  assert.equal(f.get("grant_type"), "authorization_code");
  assert.equal(f.get("client_secret"), "sec");
  assert.equal(O.refreshForm({ refresh: "r", clientId: "id", clientSecret: "" }).get("client_secret"), null);
});

test("Gmail and Calendar API answers become Home card rows", () => {
  const m = O.mailRow({ id: "1", threadId: "t9", snippet: "hi", internalDate: "1793880000000", payload: { headers: [{ name: "From", value: '"Ana Ruiz" <ana@x.org>' }, { name: "Subject", value: "Hearing" }] } });
  assert.equal(m.from, "Ana Ruiz");
  assert.equal(m.title, "Hearing");
  assert.equal(m.link, "https://mail.google.com/mail/u/0/#inbox/t9");
  const e = O.calEvent({ summary: "Holiday", start: { date: "2026-11-11" }, end: { date: "2026-11-12" }, htmlLink: "https://calendar.google.com/x" });
  assert.equal(e.allDay, true);
  assert.equal(e.url, "https://calendar.google.com/x");
  const t = O.calEvent({ start: { dateTime: "2026-11-09T09:00:00-05:00" }, end: { dateTime: "2026-11-09T09:30:00-05:00" } });
  assert.equal(t.title, "Busy");
  assert.equal(t.start, "2026-11-09T14:00:00.000Z");
});

test("done page escapes what Google sends back", () => {
  assert.ok(!O.DONE_PAGE(false, "<script>x</script>").includes("<script>x"));
});

test("meeting links: Meet, conference data, Zoom in the description", () => {
  assert.equal(O.meetLink({ hangoutLink: "https://meet.google.com/abc-defg-hij" }), "https://meet.google.com/abc-defg-hij");
  assert.equal(O.meetLink({ conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:1" }, { entryPointType: "video", uri: "https://zoom.us/j/1" }] } }), "https://zoom.us/j/1");
  assert.equal(O.meetLink({ description: "Join: https://us02web.zoom.us/j/8812345?pwd=abc. Thanks" }), "https://us02web.zoom.us/j/8812345?pwd=abc");
  assert.equal(O.meetLink({ location: "Room 437, State House" }), "");
  assert.equal(O.meetKind("https://us02web.zoom.us/j/1"), "Zoom");
});

test("events take their own color, else their calendar's", () => {
  const pal = { 11: { background: "#dc2127" } };
  const cal = { summary: "Work", backgroundColor: "#9fe1e7" };
  const base = { start: { dateTime: "2026-11-09T09:00:00-05:00" }, end: { dateTime: "2026-11-09T10:00:00-05:00" } };
  assert.equal(O.calEvent({ ...base, colorId: "11" }, cal, pal).color, "#dc2127");
  const e = O.calEvent(base, cal, pal);
  assert.equal(e.color, "#9fe1e7");
  assert.equal(e.calendar, "Work");
});
