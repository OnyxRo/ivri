// The platform with fake Electron pieces: every real app loads, channels
// follow app:<id>:<method>, events reach the "renderer", capabilities are
// enforced, and notification dots follow the spec.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { createPlatform } = require("../core/platform");
const { tmpdir, fakeIpc, fakeWindow, fakeShell } = require("./helpers");

const APPS = path.join(__dirname, "..", "apps");
// Don't read a real Chrome window when these tests run on Windows
process.env.IVRI_NO_BROWSER_TAB = "1";
// Never write the real Espanso config folder
process.env.IVRI_ESPANSO_DIR = path.join(require("os").tmpdir(), "ivri-test-no-espanso");

function boot(t, extra = {}) {
  const userData = tmpdir(t);
  const ipcMain = fakeIpc(), win = fakeWindow(), shell = fakeShell();
  const dialogCalls = [];
  const dialog = { showOpenDialog: async (_w, o) => { dialogCalls.push(o); return { canceled: false, filePaths: extra.pick || [] }; } };
  const clipboard = { readText: () => extra.clipboard || "" };
  const keysSent = [];
  const keys = { warm: async () => true, down: async (s) => keysSent.push(["down", s]), up: async (s) => keysSent.push(["up", s]), tap: async (s) => keysSent.push(["tap", s]), stop() {} };
  const p = createPlatform({ userData, appsDir: APPS, ipcMain, shell, dialog, clipboard, keys, getWindow: () => win, ...extra.opts });
  const result = p.start();
  t.after(() => p.stop());
  const call = async (id, method, ...args) => {
    const r = await ipcMain.invoke(`app:${id}:${method}`, ...args);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };
  const events = () => win.sent.filter((s) => s.ch === "ivri:event").map((s) => s.msg);
  return { p, result, ipcMain, win, shell, call, events, userData, dialogCalls, keysSent };
}

test("every app loads and registers app:<id>:<method> channels", (t) => {
  const { result, ipcMain } = boot(t);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.apps, ["people", "tasks", "notify", "bookmarks", "video", "files", "prompter", "beacon", "snippets", "chat", "settings", "google", "speech", "infrastructure", "watch"]);
  const ch = ipcMain.channels();
  for (const c of ["app:files:convert", "app:files:targets", "app:files:pick", "app:files:view", "app:people:search", "app:chat:send", "app:core:manifests", "app:core:setSetting"]) {
    assert.ok(ch.includes(c), `${c} is registered`);
  }
  assert.ok(ch.every((c) => /^app:[a-z][a-z0-9-]*:[a-z][a-zA-Z0-9]*$/.test(c)));
});

test("Files behaves as before through the new channels", async (t) => {
  const { call, dialogCalls } = boot(t, { pick: ["C:\\docs\\report.docx"] });
  const targets = await call("files", "targets", "C:\\docs\\report.docx");
  const pdf = targets.find((x) => x.ext === "pdf");
  assert.equal(pdf.status, "ok");
  assert.equal(targets.find((x) => x.ext === "docx").status, "same");
  assert.equal(targets.find((x) => x.ext === "mp3").status, "no");
  assert.equal(await call("files", "pick", [{ name: "DOCX", extensions: ["docx"] }]), "C:\\docs\\report.docx");
  assert.deepEqual(dialogCalls[0].filters, [{ name: "DOCX", extensions: ["docx"] }]);
  const r = await call("files", "convert", "C:\\nope\\missing.docx", "pdf");
  assert.deepEqual(r, { ok: false, error: "File not found" });
});

test("errors come back as messages, unknown methods are refused", async (t) => {
  const { call, ipcMain } = boot(t);
  await assert.rejects(call("people", "email", "missing"), /That contact is gone/);
  await assert.rejects(ipcMain.invoke("app:people:nothing"), /No handler/);
});

test("core settings: public view, validation, change events reach the renderer without secrets", async (t) => {
  const { call, events } = boot(t);
  await call("core", "setSetting", "claude.apiKey", "sk-ant-secret-value-123456");
  await call("core", "setSetting", "claude.model", "claude-opus-5-5");
  const view = await call("core", "settings");
  assert.equal(view.values["claude.model"], "claude-opus-5-5");
  assert.equal(view.secretsSet["claude.apiKey"], true);
  assert.equal(JSON.stringify(view).includes("sk-ant"), false);
  const sent = events().filter((e) => e.name === "core:settings");
  assert.deepEqual(sent.map((e) => e.payload.key), ["claude.apiKey", "claude.model"]);
  assert.equal(sent[0].payload.value, undefined);
  await assert.rejects(call("core", "setSetting", "claude.model", "nope"), /expected one of/);
});

test("the log never contains the API key", async (t) => {
  const { call, p } = boot(t);
  await call("core", "setSetting", "claude.apiKey", "sk-ant-secret-value-123456");
  p.log.info("oops", { apiKey: "sk-ant-secret-value-123456", note: "key sk-ant-secret-value-123456" });
  const text = fs.readFileSync(await call("core", "logPath"), "utf8");
  assert.equal(text.includes("sk-ant-secret"), false);
  assert.ok(text.includes("[redacted]"));
});

test("dots: set once with one pulse, muted apps stay quiet, opening the panel clears it", async (t) => {
  const { p, call, events, ipcMain } = boot(t);
  const dots = () => events().filter((e) => e.name === "core:dot").map((e) => e.payload);
  assert.equal(p.notify.set("chat", "answer ready"), true);
  assert.equal(p.notify.set("chat", "again"), false, "no counts, no second pulse");
  assert.deepEqual(dots(), [{ id: "chat", on: true, pulse: true }]);
  assert.deepEqual(await call("core", "dots"), ["chat"]);
  await call("core", "clearDot", "chat");
  assert.deepEqual(dots().at(-1), { id: "chat", on: false, pulse: false });

  await call("core", "setMuted", "files", true);
  assert.equal(p.notify.set("files"), false);
  assert.deepEqual(await call("core", "dots"), []);

  // The renderer reports the open panel; no dot for the panel you're looking at
  ipcMain.send("ivri:emit", "core:panel", { id: "chat", open: true });
  assert.equal(p.notify.set("chat"), false);
  ipcMain.send("ivri:emit", "core:panel", { id: "chat", open: false });
  assert.equal(p.notify.set("chat"), true);
});

test("muting a showing dot hides it, unmuting brings it back without a pulse", async (t) => {
  const { p, call, events } = boot(t);
  p.notify.set("files");
  await call("core", "setMuted", "files", true);
  await call("core", "setMuted", "files", false);
  const d = events().filter((e) => e.name === "core:dot").map((e) => e.payload);
  assert.deepEqual(d, [{ id: "files", on: true, pulse: true }, { id: "files", on: false, pulse: false }, { id: "files", on: true, pulse: false }]);
});

test("full app links open only configured http(s) addresses", async (t) => {
  const { call, shell } = boot(t);
  await assert.rejects(call("core", "openFullApp", "paperless"), /Add its address/);
  await call("core", "setSetting", "fullApps.paperless", "http://localhost:3000");
  await call("core", "openFullApp", "paperless");
  assert.deepEqual(shell.opened, ["http://localhost:3000/"]);
  await assert.rejects(call("core", "openFullApp", "myspace"), /Unknown full app/);
  await assert.rejects(call("core", "openExternal", "file:///C:/Windows/system32/calc.exe"), /aren't opened/);
  await call("core", "openExternal", "mailto:someone@example.com");
});

test("capabilities are enforced: an app without dialog can't open a picker", (t) => {
  const root = tmpdir(t);
  const dir = path.join(root, "probe");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ id: "probe", label: "Probe", icon: "star", secondary: "x", capabilities: ["store"] }));
  fs.writeFileSync(path.join(dir, "panel.js"), "");
  fs.writeFileSync(path.join(dir, "service.js"), `module.exports = (ctx) => ({ methods: {
    tryDialog: () => ctx.dialog.open({}),
    tryNotify: () => ctx.notify.set(),
    save: (v) => ctx.store.write("doc", { v }),
    load: () => ctx.store.read("doc"),
    ownSetting: () => ctx.settings.set("startWithWindows", true),
  } });`);
  const userData = tmpdir(t), ipcMain = fakeIpc();
  const p = createPlatform({ userData, appsDir: root, ipcMain, shell: fakeShell(), dialog: {}, clipboard: {} });
  p.start();
  const call = async (m, ...a) => { const r = await ipcMain.invoke(`app:probe:${m}`, ...a); if (!r.ok) throw new Error(r.error); return r.value; };
  return Promise.all([
    assert.rejects(call("tryDialog"), /needs the "dialog" capability/),
    assert.rejects(call("tryNotify"), /needs the "notify" capability/),
    assert.rejects(call("ownSetting"), /can only change its own settings/),
    call("save", 7).then(() => call("load")).then((d) => assert.deepEqual(d, { v: 7 })),
  ]).then(() => assert.ok(fs.existsSync(path.join(userData, "data", "probe", "doc.json"))));
});

test("a service that throws while loading doesn't stop the others", (t) => {
  const root = tmpdir(t);
  for (const [id, svc] of [["aaa", "throw new Error('broken on purpose')"], ["bbb", "module.exports = () => ({ methods: { ping: () => 'pong' } })"]]) {
    fs.mkdirSync(path.join(root, id));
    fs.writeFileSync(path.join(root, id, "manifest.json"), JSON.stringify({ id, label: id, icon: "star", secondary: "x" }));
    fs.writeFileSync(path.join(root, id, "panel.js"), "");
    fs.writeFileSync(path.join(root, id, "service.js"), svc);
  }
  const ipcMain = fakeIpc();
  const p = createPlatform({ userData: tmpdir(t), appsDir: root, ipcMain, shell: fakeShell(), dialog: {}, clipboard: {} });
  const r = p.start();
  assert.deepEqual(r.apps, ["bbb"]);
  assert.match(r.errors[0], /aaa: broken on purpose/);
});

test("people import, search and actions through the service", async (t) => {
  const fixture = path.join(APPS, "people", "fixtures", "google-contacts.csv");
  const { call, shell, events } = boot(t, { pick: [fixture] });
  const r = await call("people", "pickAndImport");
  assert.equal(r.added, 4);
  assert.equal(await call("people", "count"), 4);
  const rows = await call("people", "search", "testy");
  assert.equal(rows[0].name, "Testy McTestface");
  assert.equal(rows[0].secondary, "Chief Example Officer, Example Widgets Inc");
  await call("core", "setSetting", "apps.google.emailWith", "default"); // Gmail needs Electron
  await call("people", "email", rows[0].id);
  await call("people", "call", rows[0].id);
  assert.deepEqual(shell.opened, ["mailto:testy@example.com", "tel:+15550100"]);
  assert.ok(events().some((e) => e.name === "people:changed"));
});

test("bookmarks save from the clipboard with three suggested tags", async (t) => {
  const { call } = boot(t, { clipboard: "https://example.com/guides/sourdough-bread-baking-for-beginners" });
  const page = await call("bookmarks", "currentPage");
  assert.equal(page.from, "clipboard");
  const tags = await call("bookmarks", "suggest", page);
  assert.equal(tags.length, 3);
  const saved = await call("bookmarks", "saveBookmark", { ...page, tags });
  assert.deepEqual(saved.tags, tags);
  await call("bookmarks", "setTags", saved.id, ["Bread", "#baking", "bread"]);
  const list = await call("bookmarks", "list", "baking");
  assert.deepEqual(list[0].tags, ["bread", "baking"]);
  assert.deepEqual(await call("bookmarks", "list", "nothing-like-this"), []);
});

test("people folders: rules catch later imports, hand add and remove, export a folder", async (t) => {
  const fixture = path.join(APPS, "people", "fixtures", "google-contacts.csv");
  const { call } = boot(t, { pick: [fixture] });
  const f = await call("people", "createFolder", "Widgets");
  await call("people", "addRule", f.id, "emailEnds", "example.com");
  assert.equal((await call("people", "folders"))[0].count, 0);
  await call("people", "pickAndImport");
  const inFolder = await call("people", "search", "", 60, f.id, "members");
  assert.ok(inFolder.length > 0 && inFolder.every((r) => /example\.com$/.test(r.email)), "imported contacts joined by rule");
  const others = await call("people", "search", "", 60, f.id, "others");
  await call("people", "addToFolder", f.id, others[0].id);
  await call("people", "removeFromFolder", f.id, inFolder[0].id);
  const after = (await call("people", "search", "", 60, f.id, "members")).map((r) => r.id);
  assert.ok(after.includes(others[0].id) && !after.includes(inFolder[0].id));
  await assert.rejects(call("people", "createFolder", "widgets"), /already a folder/);
  await call("people", "renameFolder", f.id, "Work friends");
  assert.equal((await call("people", "folders"))[0].name, "Work friends");
  await call("people", "deleteFolder", f.id);
  assert.deepEqual(await call("people", "folders"), []);
});

test("people matchCount counts every match, not just the 60 shown", async (t) => {
  const fixture = path.join(APPS, "people", "fixtures", "google-contacts.csv");
  const { call } = boot(t, { pick: [fixture] });
  await call("people", "pickAndImport");
  assert.equal(await call("people", "matchCount", ""), 4);
  assert.equal(await call("people", "matchCount", "testy"), (await call("people", "search", "testy", 60)).length);
  assert.equal(await call("people", "matchCount", "zzzz-nobody"), 0);
});
