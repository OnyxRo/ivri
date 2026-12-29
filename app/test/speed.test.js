// Start-up speed pieces: the warm LibreOffice helper's fallback and the
// Home servers' stay-up times
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const { EventEmitter } = require("events");
const { createWarmOffice } = require("../convert/lo-warm");
const { definitions, stirlingAot } = require("../core/servers");
const { tmpdir } = require("./helpers");

test("warm LibreOffice: no LibreOffice Python means the plain command is used", async (t) => {
  const dir = tmpdir(t);
  const office = createWarmOffice({ soffice: path.join(dir, "soffice.com"), profile: "file:///x" });
  assert.equal(office.usable, false);
  assert.equal(office.warm(), false);
  assert.equal(await office.convert("a.docx", "a.pdf", "writer_pdf_Export"), null);
});

test("warm LibreOffice: answers come back by id, and a helper that won't start falls back", async (t) => {
  const dir = tmpdir(t);
  fs.writeFileSync(path.join(dir, "soffice.exe"), "");
  fs.writeFileSync(path.join(dir, "python.exe"), "");
  const sent = [];
  let ready = true;
  const spawnImpl = (file, args) => {
    const c = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 0;
    c.stdin = { on() {}, end() {}, write(line) { const m = JSON.parse(line); sent.push(m); setTimeout(() => c.stdout.emit("data", JSON.stringify({ id: m.id, ok: true }) + "\n"), 5); } };
    assert.match(args[1], /soffice\.exe$/, "the helper gets soffice.exe, not the .com wrapper");
    setTimeout(() => c.stdout.emit("data", JSON.stringify(ready ? { ready: true } : { ready: false, error: "no" }) + "\n"), 5);
    return c;
  };
  const office = createWarmOffice({ soffice: path.join(dir, "soffice.com"), profile: "file:///x", spawnImpl });
  t.after(() => office.stop());
  assert.deepEqual(await office.convert("a.docx", "a.pdf", "writer_pdf_Export"), { ok: true });
  assert.equal(sent[0].filter, "writer_pdf_Export");
  office.stop();
  ready = false;
  assert.equal(await office.convert("a.docx", "a.pdf", "writer_pdf_Export"), null);
});

test("Home servers: light ones stay up half an hour, the rest ten minutes by default", (t) => {
  const d = definitions({ appDir: tmpdir(t), userData: tmpdir(t) });
  assert.equal(d.actual.idleMs, 30 * 60 * 1000);
  assert.equal(d.yarr.idleMs, 30 * 60 * 1000);
  assert.equal(d["stirling-pdf"].idleMs, undefined);
  assert.equal(typeof d["stirling-pdf"].afterStop, "function");
});

test("Stirling uses its start-up cache only once it's fully built for this jar", (t) => {
  const app = tmpdir(t), ud = tmpdir(t);
  const jar = path.join(app, "servers", "stirling-pdf", "Stirling-PDF.jar");
  fs.mkdirSync(path.dirname(jar), { recursive: true });
  fs.writeFileSync(jar, "jar");
  assert.equal(stirlingAot(app, ud), null);
  const st = fs.statSync(jar);
  const dir = path.join(ud, "stirling-pdf", "aot", `${st.size}-${Math.round(st.mtimeMs)}`);
  fs.mkdirSync(path.join(dir, "ex"), { recursive: true });
  fs.writeFileSync(path.join(dir, "ex", "Stirling-PDF.jar"), "");
  fs.writeFileSync(path.join(dir, "app.aot"), "");
  assert.equal(stirlingAot(app, ud), null, "no ready marker yet");
  fs.writeFileSync(path.join(dir, "ready.json"), "{}");
  assert.equal(stirlingAot(app, ud).cache, path.join(dir, "app.aot"));
  const args = definitions({ appDir: app, userData: ud })["stirling-pdf"].command().args;
  assert.ok(args.includes(`-XX:AOTCache=${path.join(dir, "app.aot")}`));
});
