// Page scope's page text: HTML boiled down to readable text, the fetch with
// its limits, and how Ask puts the text into the prompt. No network.
process.env.IVRI_NO_BROWSER_TAB = "1";
const test = require("node:test");
const assert = require("node:assert/strict");
const { htmlToText, fetchPageText, decodeEntities } = require("../core/page-text");
const { pageContext, scopeNote } = require("../apps/chat/service");

test("htmlToText keeps the story and drops scripts, menus and footers", () => {
  const story = "<p>" + "The committee heard testimony on the bill. ".repeat(20) + "</p>";
  const html = `<html><head><style>p{}</style><script>var x = "<p>no</p>";</script></head><body>
    <nav><a>Home</a><a>Sections</a></nav><header>Site name</header>
    <article><h1>Hearing on H.1234</h1>${story}<p>Second&nbsp;paragraph &amp; more &#8212; done.</p></article>
    <footer>Copyright</footer></body></html>`;
  const text = htmlToText(html);
  assert.match(text, /^Hearing on H\.1234\n/);
  assert.match(text, /Second paragraph & more \u2014 done\./);
  for (const gone of ["var x", "Sections", "Site name", "Copyright", "p{}"]) assert.ok(!text.includes(gone), gone);
});

test("htmlToText uses the body when the article is only a teaser, and trims long pages", () => {
  const html = `<body><article>Short teaser</article><div>${"Real text here. ".repeat(100)}</div></body>`;
  assert.match(htmlToText(html), /Real text here/);
  const long = htmlToText(`<body><p>${"A sentence that goes on. ".repeat(2000)}</p></body>`, 1000);
  assert.ok(long.length < 1100);
  assert.match(long, /\[Page text trimmed\]$/);
  assert.equal(decodeEntities("&lt;b&gt; &#x41; &bogus;"), "<b> A &bogus;");
});

const res = (body, type = "text/html; charset=utf-8", status = 200) => ({
  ok: status < 400, status, headers: { get: (k) => (k === "content-type" ? type : null) }, text: async () => body, body: null,
});

test("fetchPageText reads web pages only and reports what went wrong", async () => {
  const seen = [];
  const ok = await fetchPageText("https://example.org/a", { fetchImpl: async (u, o) => { seen.push([u, o.headers["user-agent"]]); return res("<body><p>Hello there</p></body>"); } });
  assert.equal(ok.text, "Hello there");
  assert.match(seen[0][1], /Chrome/);
  assert.match((await fetchPageText("file:///C:/a.pdf")).error, /Only web pages/);
  assert.match((await fetchPageText("https://x.org", { fetchImpl: async () => res("", "text/html", 404) })).error, /404/);
  assert.match((await fetchPageText("https://x.org", { fetchImpl: async () => res("%PDF", "application/pdf") })).error, /application\/pdf/);
  assert.match((await fetchPageText("https://x.org", { fetchImpl: async () => { throw new Error("offline"); } })).error, /offline/);
  const slow = await fetchPageText("https://x.org", { timeoutMs: 20, fetchImpl: (u, o) => new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(Object.assign(new Error("a"), { name: "AbortError" })))) });
  assert.match(slow.error, /too long/);
});

test("pageContext adds the text to the tab, and scopeNote puts it in the prompt", async () => {
  const tab = { url: "https://example.org/a", title: "A page", browser: "chrome" };
  const page = await pageContext({ activeTab: async () => tab, pageText: async () => ({ text: "Body words" }) });
  assert.equal(page.text, "Body words");
  const note = scopeNote("page", page);
  assert.match(note, /A page \(https:\/\/example\.org\/a\)/);
  assert.match(note, /<page>\nBody words\n<\/page>/);
  // No text: the address alone, as before
  const bare = await pageContext({ activeTab: async () => tab, pageText: async () => ({ error: "The page answered 403" }) });
  assert.equal(bare.text, undefined);
  assert.ok(!scopeNote("page", bare).includes("<page>"));
  // Files and other non-web tabs aren't fetched
  let fetched = 0;
  await pageContext({ activeTab: async () => ({ url: "file:///C:/a.pdf" }), pageText: async () => { fetched++; return {}; } });
  assert.equal(fetched, 0);
  assert.equal(await pageContext({ activeTab: async () => { throw new Error("no"); } }), null);
});
