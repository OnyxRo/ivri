const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { tmpdir } = require("./helpers");
const L = require("../apps/prompter/lib");
const createPrompter = require("../apps/prompter/service");

// A minimal zip, like Word writes: each file deflated, with a central directory
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8"), data = zlib.deflateRawSync(raw), n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, data); centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const DOC_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Testimony on H.1234</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Chair Smith, members of the </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>committee</w:t></w:r><w:r><w:t>, thank you.</w:t></w:r></w:p>
<w:p/>
<w:p><w:r><w:t>Costs &amp; benefits</w:t></w:r><w:r><w:tab/><w:t>matter.</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>
<w:p><w:r><w:t>Line one</w:t><w:br/><w:t>line two</w:t></w:r></w:p>
</w:body></w:document>`;

test("Word documents come out as paragraphs", () => {
  const buf = zip({ "[Content_Types].xml": "<Types/>", "word/document.xml": DOC_XML });
  const text = L.textFromDocx(buf, zlib);
  assert.deepEqual(L.paragraphs(text), ["Testimony on H.1234", "Chair Smith, members of the committee, thank you.", "Costs & benefits matter.", "Line one\nline two"]);
  assert.throws(() => L.textFromDocx(Buffer.from("not a zip at all, just some text here"), zlib), /isn't a Word document/);
  assert.throws(() => L.textFromDocx(zip({ "other.xml": "<x/>" }), zlib), /isn't a Word document/);
});

test("Markdown keeps the words and drops the markup", () => {
  const md = `---\ntitle: x\n---\n# Opening remarks\nThank you, **Madam Chair**, and [the committee](https://malegislature.gov).\n\n- First point\n- Second _point_\n\n> A quote\n\n![chart](a.png)\n\`\`\`\nkept as is\n\`\`\`\n`;
  const p = L.paragraphs(L.textFromMarkdown(md));
  assert.deepEqual(p, ["Opening remarks", "Thank you, Madam Chair, and the committee.", "First point", "Second point", "A quote", "kept as is"]);
});

test("paragraphs split on blank lines, or on lines when there are none", () => {
  assert.deepEqual(L.paragraphs("One\ntwo\n\n\nThree  four\r\n\r\nFive"), ["One\ntwo", "Three four", "Five"]);
  assert.deepEqual(L.paragraphs("One\nTwo\nThree"), ["One", "Two", "Three"]);
  assert.deepEqual(L.paragraphs("   "), []);
});

test("word counts and reading time at about 150 words a minute", () => {
  assert.equal(L.wordCount("Chair Smith, members of the committee: H.1234 isn't 3.5% of costs."), 11);
  assert.equal(L.readSeconds(150), 60);
  assert.equal(L.readSeconds(300, 100), 180);
  assert.equal(L.readSeconds(150, 5), 150, "words a minute stays in range");
  assert.equal(L.clock(65), "1:05");
  assert.equal(L.clock(3725), "1:02:05");
});

test("titles come from the first line", () => {
  assert.equal(L.titleFrom("Remarks for the rally\n\nGood morning"), "Remarks for the rally");
  assert.equal(L.titleFrom("  "), "Untitled script");
  const long = L.titleFrom("Good morning everyone and thank you so much for coming out today to the State House steps");
  assert.ok(long.length <= 61 && long.endsWith("…"));
});

test("reading settings stay in range and the view opens top center", () => {
  const p = L.cleanPrefs({ fontSize: 400, speed: -3, wpm: "170", mirror: 1, x: null });
  assert.equal(p.fontSize, 120);
  assert.equal(p.speed, 1);
  assert.equal(p.wpm, 170);
  assert.equal(p.mirror, true);
  assert.equal(p.line, true);
  assert.deepEqual(L.placeView(L.cleanPrefs({ w: 720, h: 320 }), { w: 1920, h: 1040 }), { x: 600, y: 12, w: 720, h: 320 });
  // A saved spot off screen comes back on
  assert.deepEqual(L.placeView(L.cleanPrefs({ x: 3000, y: -50, w: 720, h: 320 }), { w: 1920, h: 1040 }), { x: 1200, y: 0, w: 720, h: 320 });
});

test("paragraph jumps go to the next start, and back to this one first", () => {
  const tops = [0, 200, 450, 900];
  assert.equal(L.jumpTarget(tops, 0, 1), 200);
  assert.equal(L.jumpTarget(tops, 300, 1), 450);
  assert.equal(L.jumpTarget(tops, 300, -1), 200, "back to the start of the paragraph being read");
  assert.equal(L.jumpTarget(tops, 210, -1), 0, "already at its start: the one before");
  assert.equal(L.jumpTarget(tops, 950, 1), 950, "nothing after the last one");
  assert.equal(L.jumpTarget(tops, 0, -1), 0);
});

test("file kinds", () => {
  assert.equal(L.kindOf("a.TXT"), "txt");
  assert.equal(L.kindOf("notes.markdown"), "md");
  assert.equal(L.kindOf("t.docx"), "docx");
  assert.equal(L.kindOf("t.doc"), null);
});

function service(t, picks = []) {
  const data = new Map(), events = [];
  const ctx = {
    store: { read: (k, d) => (data.has(k) ? JSON.parse(data.get(k)) : d), write: (k, v) => data.set(k, JSON.stringify(v)) },
    dialog: { open: async () => picks },
    emit: (e) => events.push(e),
  };
  return { m: createPrompter(ctx).methods, events };
}

test("scripts save with a title, list newest first, and delete", async (t) => {
  const { m, events } = service(t);
  const a = m.save({ text: "Remarks for the rally\n\nGood morning" });
  assert.equal(a.title, "Remarks for the rally");
  assert.equal(a.words, 6);
  await new Promise((r) => setTimeout(r, 5));
  const b = m.save({ title: "Testimony", text: "Chair Smith" });
  assert.deepEqual(m.list().map((s) => s.title), ["Testimony", "Remarks for the rally"]);
  m.save({ id: a.id, title: "Rally", text: "Updated text" });
  assert.equal(m.get(a.id).text, "Updated text");
  assert.equal(m.list()[0].title, "Rally");
  m.remove(b.id);
  assert.deepEqual(m.list().map((s) => s.id), [a.id]);
  assert.throws(() => m.save({ text: "  " }), /Nothing to save/);
  assert.throws(() => m.get("nope"), /gone/);
  assert.ok(events.includes("changed"));
});

test("opening .txt, .md and .docx files", async (t) => {
  const dir = tmpdir(t);
  const f = (n, c) => { const p = path.join(dir, n); fs.writeFileSync(p, c); return p; };
  const txt = f("Rally remarks.txt", "﻿Good morning.\n\nThank you.");
  const md = f("talking-points.md", "# Points\n- One\n- Two");
  const docx = f("Testimony.docx", zip({ "word/document.xml": DOC_XML }));
  const { m } = service(t, [docx]);
  assert.deepEqual(m.readFile(txt), { title: "Rally remarks", text: "Good morning.\n\nThank you.", file: "Rally remarks.txt" });
  assert.equal(m.readFile(md).text, "Points\n\nOne\n\nTwo");
  const r = await m.openFile();
  assert.equal(r.title, "Testimony");
  assert.match(r.text, /^Testimony on H\.1234\n\nChair Smith/);
  assert.throws(() => m.readFile(f("x.pdf", "%PDF")), /\.txt, \.md or \.docx/);
  assert.equal(await service(t, []).m.openFile(), null, "cancelled picker");
});

test("reading settings are remembered", (t) => {
  const { m } = service(t);
  assert.equal(m.prefs().wpm, 150);
  m.setPrefs({ x: 100, y: 20, fontSize: 52 });
  m.setPrefs({ mirror: true });
  const p = m.prefs();
  assert.deepEqual([p.x, p.y, p.fontSize, p.mirror], [100, 20, 52, true]);
});

test("Listen reads a long paragraph whole, in pieces cut at sentence ends", () => {
  const sentence = "The committee should report this bill favorably because it helps renters. ";
  const long = sentence.repeat(60).trim(); // about 4,400 characters
  const pieces = L.speakPieces(["Short opening.", long, "Thank you."]);
  assert.equal(pieces[0].text, "Short opening.");
  const mid = pieces.filter((p) => p.para === 1);
  assert.ok(mid.length >= 3);
  for (const p of mid) assert.ok(p.text.length <= 1800 && p.text.endsWith("renters."), p.text.slice(-20));
  assert.equal(mid.map((p) => p.text).join(" "), long, "nothing dropped");
  assert.deepEqual(pieces[pieces.length - 1], { para: 2, text: "Thank you." });
  // One endless sentence still splits, at spaces
  const words = L.speakPieces([("word ").repeat(1000).trim()]);
  assert.ok(words.length > 1 && words.every((p) => p.text.length <= 1800));
  assert.equal(words.map((p) => p.text).join(" "), ("word ").repeat(1000).trim());
});
