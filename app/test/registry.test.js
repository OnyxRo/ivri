const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadRegistry, publicManifest } = require("../core/registry");
const { tmpdir } = require("./helpers");

const APPS = path.join(__dirname, "..", "apps");

test("the real apps folder loads with no errors, in capsule order", () => {
  const { apps, errors } = loadRegistry(APPS);
  assert.deepEqual(errors, []);
  assert.deepEqual(apps.map((a) => a.id), ["people", "tasks", "notify", "bookmarks", "video", "files", "prompter", "beacon", "snippets", "chat", "settings", "google", "speech", "infrastructure", "watch"]);
  const files = apps.find((a) => a.id === "files");
  assert.equal(files.label, "Files");
  assert.equal(files.secondary, "Convert, find or pin a file");
  assert.equal(files.panel.width, 320);
  assert.equal(files.service, "service.js");
  assert.deepEqual(apps.filter((a) => a.slot === "tools").map((a) => a.id), ["people", "tasks", "notify", "bookmarks", "files"]);
  assert.deepEqual(apps.filter((a) => a.slot === "bottom").map((a) => a.id), ["settings"]);
  assert.equal(apps.find((a) => a.slot === "corner").id, "chat");
  assert.equal(apps.find((a) => a.id === "chat").title, "Assistant");
});

test("publicManifest gives panel paths relative to the renderer and no folders", () => {
  const { apps } = loadRegistry(APPS);
  const pub = publicManifest(apps.find((a) => a.id === "people"), path.join(APPS, "..", "renderer"));
  assert.equal(pub.panel.script, "../apps/people/panel.js");
  assert.equal(pub.dir, undefined);
  assert.equal(pub.service, undefined);
});

function writeApp(root, folder, manifest, files = { "panel.js": "" }) {
  const dir = path.join(root, folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
}

test("bad manifests are skipped with a reason, good ones still load", (t) => {
  const root = tmpdir(t);
  const ok = { id: "good", label: "Good", icon: "star", secondary: "Works" };
  writeApp(root, "good", ok);
  writeApp(root, "mismatch", { ...ok, id: "other" });
  writeApp(root, "broken", "{ nope");
  writeApp(root, "noicon", { ...ok, id: "noicon", icon: "Bad Icon" });
  writeApp(root, "caps", { ...ok, id: "caps", capabilities: ["root"] });
  writeApp(root, "wide", { ...ok, id: "wide", panel: { width: 900 } });
  writeApp(root, "core", { ...ok, id: "core" });
  writeApp(root, "nopanel", { ...ok, id: "nopanel" }, {});
  writeApp(root, "full", { ...ok, id: "full", fullApps: ["myspace"] });
  writeApp(root, "off", { ...ok, id: "off", enabled: false });
  writeApp(root, "hidden", { id: "hidden", label: "Hidden", icon: "gear", slot: "hidden" });
  fs.mkdirSync(path.join(root, "not-an-app"));

  const { apps, errors } = loadRegistry(root);
  assert.deepEqual(apps.map((a) => a.id), ["good", "hidden"]);
  const why = errors.join("\n");
  assert.match(why, /mismatch: id "other" must match its folder name/);
  assert.match(why, /broken: manifest.json is not valid JSON/);
  assert.match(why, /noicon: icon/);
  assert.match(why, /caps: unknown capabilities: root/);
  assert.match(why, /wide: panel.width/);
  assert.match(why, /core: id "core" is reserved/);
  assert.match(why, /nopanel: panel.script panel.js not found/);
  assert.match(why, /full: fullApps/);
  assert.equal(errors.length, 8);
});

test("app settings get the apps.<id>. prefix", (t) => {
  const root = tmpdir(t);
  writeApp(root, "demo", { id: "demo", label: "Demo", icon: "star", secondary: "x", settings: { limit: { type: "number", default: 3 } } });
  const { apps } = loadRegistry(root);
  assert.deepEqual(Object.keys(apps[0].settings), ["apps.demo.limit"]);
});

test("a missing apps folder is an error, not a crash", (t) => {
  const { apps, errors } = loadRegistry(path.join(tmpdir(t), "none"));
  assert.deepEqual(apps, []);
  assert.match(errors[0], /apps folder unreadable/);
});
