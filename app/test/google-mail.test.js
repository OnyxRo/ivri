const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../apps/google/mail");

const msg = (from, subject, at, labels = [], snippet = "") => ({
  internalDate: String(at), labelIds: labels, snippet,
  payload: { headers: [{ name: "From", value: from }, ...(subject ? [{ name: "Subject", value: subject }] : [])] },
});

test("sender splits a From header into name and address", () => {
  assert.deepEqual(G.sender('"Lee, Ann" <Ann@X.org>'), { name: "Lee, Ann", addr: "ann@x.org" });
  assert.deepEqual(G.sender("bob@y.com"), { name: "bob@y.com", addr: "bob@y.com" });
  assert.deepEqual(G.sender(""), { name: "", addr: "" });
});

test("a thread becomes one task row: first subject, newest sender that isn't me", () => {
  const t = { id: "t1", messages: [
    msg("Ann <ann@x.org>", "Budget hearing", 1000, []),
    msg("Me <me@gmail.com>", "Re: Budget hearing", 2000, []),
    msg("Bob <bob@y.com>", "Re: Budget hearing", 3000, ["UNREAD", "INBOX"], "Sounds good"),
    msg("Me <me@gmail.com>", "Re: Budget hearing", 4000, [], "Thanks"),
  ] };
  const r = G.threadRow(t, "me@gmail.com");
  assert.equal(r.title, "Budget hearing");
  assert.equal(r.from, "Bob");
  assert.equal(r.addr, "bob@y.com");
  assert.equal(r.unread, true);
  assert.equal(r.count, 4);
  assert.equal(r.summary, "Thanks");
  assert.equal(r.at, new Date(4000).toISOString());
  assert.equal(r.link, "https://mail.google.com/mail/u/0/#inbox/t1");
  assert.equal(G.threadRow({ id: "x", messages: [] }), null);
  assert.equal(G.threadRow({ id: "y", messages: [msg("a@b.co", "", 1)] }).title, "(no subject)");
});

test("archive and block need the newer Gmail scopes", () => {
  assert.equal(G.canModify("openid https://www.googleapis.com/auth/gmail.readonly"), false);
  assert.equal(G.canModify(`openid ${G.MODIFY}`), true);
  assert.equal(G.canBlock(`${G.MODIFY} ${G.SETTINGS}`), true);
  assert.equal(G.canBlock(""), false);
});

test("block filter trashes future mail from one address", () => {
  assert.deepEqual(G.blockFilter(" Spam@Junk.com "), { criteria: { from: "spam@junk.com" }, action: { addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] } });
  assert.throws(() => G.blockFilter("nobody"), /No email address/);
  const list = { filter: [
    { id: "f1", criteria: { from: "spam@junk.com" }, action: { addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] } },
    { id: "f2", criteria: { from: "boss@work.org" }, action: { addLabelIds: ["Label_1"] } },
  ] };
  assert.deepEqual(G.blockedFrom(list), [{ id: "f1", addr: "spam@junk.com" }]);
  assert.deepEqual(G.blockedFrom({}), []);
});
