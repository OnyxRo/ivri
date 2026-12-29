const test = require("node:test");
const assert = require("node:assert/strict");
const g = require("../apps/google/gmail");

test("Gmail compose link addresses one person", () => {
  const u = new URL(g.composeUrl(" ada@example.com "));
  assert.equal(u.origin + u.pathname, "https://mail.google.com/mail/");
  assert.equal(u.searchParams.get("view"), "cm");
  assert.equal(u.searchParams.get("to"), "ada@example.com");
  assert.equal(new URL(g.composeUrl("a+b@x.org", { subject: "Hi & bye" })).searchParams.get("su"), "Hi & bye");
});

test("only Google pages stay in the Google window", () => {
  assert.ok(g.isGoogleAuthOrMail("https://accounts.google.com/signin"));
  assert.ok(g.isGoogleAuthOrMail("https://mail.google.com/mail/u/0/"));
  assert.ok(!g.isGoogleAuthOrMail("http://accounts.google.com/"));
  assert.ok(!g.isGoogleAuthOrMail("https://evilgoogle.com/"));
  assert.ok(!g.isGoogleAuthOrMail("https://google.com.evil.net/"));
});

test("user agent is plain Chrome, no Electron", () => {
  const ua = g.chromeUA("148.0.7778.5");
  assert.match(ua, /Chrome\/148\.0\.0\.0 Safari/);
  assert.doesNotMatch(ua, /Electron/);
});

test("ListAccounts reply gives the signed-in emails", () => {
  const txt = `)]}'\n["gaia.l.a.r",[["gaia.l.a",1,"Ada L","ada@gmail.com","https://x",1,1,0,null,1,"123"]]]`;
  assert.deepEqual(g.parseAccounts(txt), [{ name: "Ada L", email: "ada@gmail.com" }]);
  assert.deepEqual(g.parseAccounts("not json"), []);
  assert.deepEqual(g.parseAccounts('["gaia.l.a.r",[]]'), []);
});
