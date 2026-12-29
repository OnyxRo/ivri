// The mail reader's message parsing: headers, which part is the body,
// attachments, and cleaning the HTML before it's drawn
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../apps/google/message");
const testmode = require("../core/testmode");

const b64url = (s, enc = "utf8") => Buffer.from(s, enc).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const part = (mimeType, text, extra = {}) => ({ mimeType, headers: [{ name: "Content-Type", value: `${mimeType}; charset=UTF-8` }], body: { size: text.length, data: b64url(text) }, ...extra });
const message = (payload, headers = []) => ({
  id: "m1", threadId: "t1", internalDate: String(Date.parse("2026-11-08T14:00:00Z")), labelIds: ["INBOX", "UNREAD"], snippet: "snip",
  payload: { ...payload, headers: [{ name: "From", value: '"Lee, Ann" <Ann@X.org>' }, { name: "Subject", value: "Hello" }, ...headers, ...(payload.headers || [])] },
});

test("headers: from, to and cc lists, reply-to, subject and date", () => {
  const m = M.parseMessage(message(part("text/plain", "Hi"), [
    { name: "To", value: 'Office <office@x.gov>, "Doe, Jo" <jo@y.com>' },
    { name: "Cc", value: "bo@z.org" },
    { name: "Reply-To", value: "Ann Lee <ann.home@x.org>" },
  ]));
  assert.deepEqual(m.from, { name: "Lee, Ann", addr: "ann@x.org" });
  assert.deepEqual(m.to, [{ name: "Office", addr: "office@x.gov" }, { name: "Doe, Jo", addr: "jo@y.com" }]);
  assert.deepEqual(m.cc, [{ name: "bo@z.org", addr: "bo@z.org" }]);
  assert.equal(m.replyTo.addr, "ann.home@x.org");
  assert.equal(m.subject, "Hello");
  assert.equal(m.date, "2026-11-08T14:00:00.000Z");
  assert.equal(m.unread, true);
  assert.equal(m.link, "https://mail.google.com/mail/u/0/#inbox/t1");
});

test("addressList keeps commas inside quotes and angle brackets", () => {
  assert.deepEqual(M.addressList('"A, B" <a@b.c>, c@d.e').map((x) => x.addr), ["a@b.c", "c@d.e"]);
  assert.deepEqual(M.addressList(""), []);
});

test("multipart/alternative: the HTML part is the body, the plain part is its text", () => {
  const m = M.parseMessage(message({ mimeType: "multipart/alternative", parts: [part("text/plain", "Plain words"), part("text/html", "<p>Rich <b>words</b></p>")] }));
  assert.equal(m.kind, "html");
  assert.equal(m.html, "<p>Rich <b>words</b></p>");
  assert.equal(m.text, "Plain words");
});

test("plain text only: escaped, links clickable", () => {
  const m = M.parseMessage(message(part("text/plain", "See https://mass.gov/raft. <b>not bold</b>")));
  assert.equal(m.kind, "text");
  assert.match(m.html, /<a href="https:\/\/mass\.gov\/raft" target="_blank"/);
  assert.match(m.html, /&lt;b&gt;not bold&lt;\/b&gt;/);
});

test("mixed with attachments: files listed, cid images inline, risky files flagged", () => {
  const m = M.parseMessage(message({ mimeType: "multipart/mixed", parts: [
    { mimeType: "multipart/related", parts: [
      part("text/html", '<p>Logo <img src="cid:logo1"></p>'),
      { mimeType: "image/png", filename: "logo.png", headers: [{ name: "Content-ID", value: "<logo1>" }, { name: "Content-Disposition", value: "inline" }], body: { size: 10, attachmentId: "a0" } },
    ] },
    { mimeType: "application/pdf", filename: "Notice.pdf", headers: [{ name: "Content-Disposition", value: "attachment" }], body: { size: 5000, attachmentId: "a1" } },
    { mimeType: "application/octet-stream", filename: "..\\..\\run me.exe", headers: [], body: { size: 9, attachmentId: "a2" } },
    { mimeType: "text/plain", filename: "notes.txt", headers: [], body: { size: 9, attachmentId: "a3" } },
  ] }));
  assert.equal(m.kind, "html");
  assert.deepEqual(m.attachments.map((a) => a.filename), ["Notice.pdf", "run me.exe", "notes.txt"]);
  assert.equal(m.attachments[1].risky, true);
  assert.equal(m.attachments[0].risky, false);
  assert.equal(m.attachments[2].textual, true);
  assert.equal(m.inline.length, 1);
  assert.equal(m.inline[0].cid, "logo1");
  assert.equal(M.inlineCids(m.html, { logo1: "data:image/png;base64,AAAA" }), '<p>Logo <img src="data:image/png;base64,AAAA"></p>');
  assert.equal(M.inlineCids(m.html, {}), '<p>Logo <img src=""></p>');
});

test("charsets other than UTF-8 decode", () => {
  const latin = { mimeType: "text/plain", headers: [{ name: "Content-Type", value: 'text/plain; charset="iso-8859-1"' }], body: { data: b64url("café", "latin1") } };
  assert.equal(M.parseMessage(message(latin)).text, "café");
  assert.equal(M.decodeText(b64url("ok"), "no-such-charset"), "ok");
});

test("no body at all is an empty message, not a crash", () => {
  const m = M.parseMessage(message({ mimeType: "multipart/mixed", parts: [] }));
  assert.equal(m.kind, "empty");
  assert.throws(() => M.parseMessage({}), /couldn't be read/);
});

test("cleaning drops scripts, handlers, frames, forms and bad links", () => {
  const dirty = `<html><head><title>T</title><meta http-equiv="refresh" content="0;url=https://evil"><base href="https://evil/"><script>alert(1)</script></head>
<body onload="x()"><p onclick="steal()" style="color:red">Hi</p><SCRIPT src=x></SCRIPT><iframe src="https://evil"></iframe>
<a href="javascript:alert(1)">js</a><a href="jav&#x61;script:alert(2)">enc</a><a href="https://ok.org/a?b=1&amp;c=2">ok</a><a href="mailto:a@b.c">mail</a>
<form action="https://evil"><input name="pw"><button>Go</button></form><img src="x" onerror="alert(3)"><img src="https://img.org/p.png">
<svg><script>alert(4)</script></svg><object data="x"></object><!-- hidden --><div style="background:url(javascript:alert(5));width:expression(alert(6))">d</div>
<style>@import url(https://evil/x.css); p { color: blue } </style>`;
  const { html, remoteImages } = M.sanitizeHtml(dirty);
  for (const bad of [/<script/i, /onclick|onload|onerror/i, /<iframe/i, /<form/i, /<input/i, /<meta/i, /<base/i, /<svg/i, /<object/i, /javascript:/i, /expression\(/i, /@import/i, /hidden/, /<title/i]) {
    assert.doesNotMatch(html, bad);
  }
  assert.match(html, /<p style="color:red">Hi<\/p>/);
  assert.match(html, /<a href="https:\/\/ok\.org\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  assert.match(html, /<a href="mailto:a@b\.c"/);
  assert.match(html, /<a>js<\/a>/);
  assert.match(html, /<img src="https:\/\/img\.org\/p\.png">/);
  assert.match(html, /Go/); // a button's text stays, the button goes
  assert.match(html, /p \{ color: blue \}/);
  assert.equal(remoteImages, 1);
});

test("cleaning closes what it opened and escapes stray brackets", () => {
  assert.equal(M.sanitizeHtml("<div><b>bold").html, "<div><b>bold</b></div>");
  assert.equal(M.sanitizeHtml("1 < 2 and 3 > 2").html, "1 &lt; 2 and 3 &gt; 2");
  assert.equal(M.sanitizeHtml("<p>a</div></p>").html, "<p>a</p>");
  assert.equal(M.sanitizeHtml('<p title="a&quot;><script>x</script>">t</p>').html, '<p title="a&quot;&gt;&lt;script&gt;x&lt;/script&gt;">t</p>');
  assert.equal(M.sanitizeHtml("<style>p{}</style><p>x</p></style>").html, "<style>p{}</style><p>x</p>");
});

test("the frame page allows no scripts and web images only when asked", () => {
  const off = M.framePage("<p>x</p>");
  assert.match(off, /script-src 'none'/);
  assert.match(off, /img-src data:;?"/);
  assert.doesNotMatch(off, /img-src data: https:/);
  assert.match(M.framePage("<p>x</p>", { images: true }), /img-src data: https: http:/);
  // Held back images aren't even asked for
  assert.match(M.framePage('<img src="https://t.co/p.gif"><img src="data:image/png;base64,AA==">'), /<img data-held-src="https:\/\/t\.co\/p\.gif"><img src="data:image\/png;base64,AA==">/);
  assert.match(M.framePage('<img src="https://t.co/p.gif">', { images: true }), /<img src="https:\/\/t\.co\/p\.gif">/);
});

test("file names are made safe to save", () => {
  assert.equal(M.cleanFilename("..\\..\\Windows\\evil.dll"), "evil.dll");
  assert.equal(M.cleanFilename('a<b>:c"?.pdf'), "a_b__c__.pdf");
  assert.equal(M.cleanFilename("CON.txt"), "attachment_CON.txt");
  assert.equal(M.cleanFilename(""), "attachment");
});

test("the test-mode thread parses, and its tricks are cleaned out", () => {
  const t = testmode.fakeThread("test-thread");
  const m = M.parseMessage(t.messages[0]);
  assert.equal(m.from.addr, "rosa.martinez@example.com");
  assert.equal(m.kind, "html");
  assert.doesNotMatch(m.html, /<script|onclick|javascript:|<title/i);
  assert.equal(m.remoteImages, 1);
  assert.deepEqual(m.attachments.map((a) => a.filename), ["Notice to Quit.pdf"]);
  assert.match(m.text, /\(781\) 555-0164/);
});
