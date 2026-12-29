// Runs tidy.py on small generated files. Skipped when Python with Pillow isn't installed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const TIDY = path.join(__dirname, "..", "convert", "tidy.py");
const py = (args, input) => spawnSync("python", args, { input, encoding: "utf8" });
const hasPillow = (() => { try { return py(["-c", "import PIL"]).status === 0; } catch { return false; } })();
const opts = { skip: !hasPillow && "python with Pillow isn't installed" };

test("shrinking a picture keeps its DPI", opts, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tidy-run-"));
  try {
    const src = path.join(dir, "a.png"), out = path.join(dir, "b.png");
    const make = `from PIL import Image\nImage.new("RGB", (3000, 200), (9, 90, 200)).save(r"${src}", dpi=(144, 144))`;
    assert.equal(py(["-"], make).status, 0);
    assert.equal(py([TIDY, "shrink", "image", src, out]).status, 0);
    const r = py(["-c", `from PIL import Image\nim = Image.open(r"${out}")\nprint(max(im.size), round(im.info["dpi"][0]))`]);
    assert.equal(r.stdout.trim(), "2560 144");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stripping a Word file clears the title Word copies into app.xml", opts, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tidy-run-"));
  try {
    const src = path.join(dir, "a.docx"), out = path.join(dir, "b.docx");
    const make = `import zipfile
with zipfile.ZipFile(r"${src}", "w") as z:
    z.writestr("[Content_Types].xml", "<Types/>")
    z.writestr("docProps/core.xml", "<cp:coreProperties><dc:creator>Jane</dc:creator></cp:coreProperties>")
    z.writestr("docProps/app.xml", "<Properties><Company>Acme</Company><TitlesOfParts><vt:vector size=\\"1\\" baseType=\\"lpstr\\"><vt:lpstr>Secret plan</vt:lpstr></vt:vector></TitlesOfParts></Properties>")
    z.writestr("word/document.xml", "<w:document/>")`;
    assert.equal(py(["-"], make).status, 0);
    assert.equal(py([TIDY, "strip", "docx", src, out]).status, 0);
    const r = py(["-c", `import zipfile\nz = zipfile.ZipFile(r"${out}")\nprint(z.read("docProps/app.xml").decode() + z.read("docProps/core.xml").decode())`]);
    assert.doesNotMatch(r.stdout, /Secret plan|Acme|Jane/);
    assert.match(r.stdout, /<vt:vector size="1" baseType="lpstr"><vt:lpstr><\/vt:lpstr><\/vt:vector>/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stripping a Word file removes comment and tracked-change authors", opts, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tidy-run-"));
  try {
    const src = path.join(dir, "a.docx"), out = path.join(dir, "b.docx");
    const make = `import zipfile
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
with zipfile.ZipFile(r"${src}", "w") as z:
    z.writestr("[Content_Types].xml", "<Types/>")
    z.writestr("word/document.xml", '<w:document ' + W + '><w:body><w:p><w:ins w:id="1" w:author="Jane Roe" w:date="2026-10-01T09:00:00Z"><w:r><w:t>new</w:t></w:r></w:ins><w:del w:id="2" w:author=\\'Jane Roe\\' w:date="2026-10-01T09:00:00Z"><w:r><w:delText>old</w:delText></w:r></w:del><w:commentRangeStart w:id="0"/><w:r><w:t>Keep this text</w:t></w:r></w:p></w:body></w:document>')
    z.writestr("word/comments.xml", '<w:comments ' + W + '><w:comment w:id="0" w:author="Sam Smith" w:date="2026-10-02T10:00:00Z" w:initials="SS"><w:p><w:r><w:t>A note</w:t></w:r></w:p></w:comment></w:comments>')
    z.writestr("word/footnotes.xml", '<w:footnotes ' + W + '><w:footnote w:id="1"><w:p><w:pPrChange w:id="3" w:author="Pat Lee" w:date="2026-10-03T00:00:00Z"/></w:p></w:footnote></w:footnotes>')
    z.writestr("word/people.xml", '<w15:people xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w15:person w15:author="Sam Smith"><w15:presenceInfo w15:providerId="AD" w15:userId="sam@example.com"/></w15:person><w15:person w15:author="Jane Roe"/></w15:people>')
    z.writestr("word/commentsExtensible.xml", '<w16cex:commentsExtensible xmlns:w16cex="http://schemas.microsoft.com/office/word/2018/wordml/cex"><w16cex:commentExtensible w16cex:durableId="1A2B" w16cex:dateUtc="2026-10-02T14:00:00Z"/></w16cex:commentsExtensible>')`;
    const m = py(["-"], make);
    assert.equal(m.status, 0, m.stderr);
    assert.equal(py([TIDY, "strip", "docx", src, out]).status, 0);
    const parts = ["word/document.xml", "word/comments.xml", "word/footnotes.xml", "word/people.xml", "word/commentsExtensible.xml"];
    const r = py(["-c", `import zipfile\nz = zipfile.ZipFile(r"${out}")\nfor n in ${JSON.stringify(parts)}: print(z.read(n).decode())`]);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /Jane|Roe|Sam|Smith|Pat Lee|example\.com|"SS"|2026-10/);
    // Required attributes stay, as Word's placeholder; the text and ids are untouched
    assert.match(r.stdout, /<w:ins w:id="1" w:author="Author">/);
    assert.match(r.stdout, /<w:del w:id="2" w:author='Author'>/);
    assert.match(r.stdout, /<w:comment w:id="0" w:author="Author">/);
    assert.match(r.stdout, /Keep this text/);
    assert.match(r.stdout, /A note/);
    assert.match(r.stdout, /<w15:people xmlns:w15="[^"]+"><\/w15:people>/);
    assert.match(r.stdout, /w16cex:durableId="1A2B"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
