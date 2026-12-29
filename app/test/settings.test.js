const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { createSettings } = require("../core/settings");
const { SCHEMA } = require("../core/settings-schema");
const { tmpdir } = require("./helpers");

test("defaults come from the schema when there is no file", (t) => {
  const s = createSettings({ file: path.join(tmpdir(t), "settings.json"), schema: SCHEMA });
  assert.equal(s.get("startWithWindows"), false);
  assert.equal(s.get("claude.model"), "claude-sonnet-5-5");
  assert.deepEqual(s.get("notifications.muted"), {});
  assert.equal(s.get("fullApps.paperless"), "");
  assert.throws(() => s.get("nope"), /Unknown setting/);
});

test("set validates, saves nested JSON and emits change", (t) => {
  const file = path.join(tmpdir(t), "settings.json");
  const s = createSettings({ file, schema: SCHEMA });
  const seen = [];
  s.onChange((c) => seen.push(c.key));
  let modelNow = null;
  s.onChange("claude.model", (v) => { modelNow = v; });

  assert.equal(s.set("claude.model", "claude-opus-5-5"), true);
  assert.equal(s.set("claude.model", "claude-opus-5-5"), false, "same value is not a change");
  assert.equal(modelNow, "claude-opus-5-5");
  s.set("startWithWindows", "true"); // light coercion
  assert.equal(s.get("startWithWindows"), true);
  s.set("fullApps.paperless", "  http://localhost:3000  ");
  assert.equal(s.get("fullApps.paperless"), "http://localhost:3000");
  assert.deepEqual(seen, ["claude.model", "startWithWindows", "fullApps.paperless"]);

  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.claude.model, "claude-opus-5-5");
  assert.equal(raw.fullApps.paperless, "http://localhost:3000");

  assert.throws(() => s.set("claude.model", "gpt-4"), /expected one of/);
  assert.throws(() => s.set("fullApps.miniflux", "javascript:alert(1)"), /http or https/);
  assert.throws(() => s.set("claude.maxTokens", 80), /at least 256/);
  assert.throws(() => s.set("notifications.muted", { chat: "yes" }), /boolean/);
  assert.equal(s.get("claude.model"), "claude-opus-5-5", "failed writes change nothing");
});

test("reload keeps unknown keys and falls back on bad stored values", (t) => {
  const file = path.join(tmpdir(t), "settings.json");
  fs.writeFileSync(file, JSON.stringify({ claude: { model: "not-a-model" }, startWithWindows: true, mine: { x: 1 } }));
  const s = createSettings({ file, schema: SCHEMA });
  assert.equal(s.get("claude.model"), "claude-sonnet-5-5");
  assert.equal(s.get("startWithWindows"), true);
  s.set("capsule.autoDark", false);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(raw.mine, { x: 1 }, "unknown keys survive a write");
});

test("a corrupt file is moved aside and defaults are used", (t) => {
  const dir = tmpdir(t), file = path.join(dir, "settings.json");
  fs.writeFileSync(file, "{ not json");
  const s = createSettings({ file, schema: SCHEMA });
  assert.equal(s.get("startWithWindows"), false);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith("settings.json.corrupt-")));
});

test("publicView hides secrets but says whether they are set", (t) => {
  const s = createSettings({ file: path.join(tmpdir(t), "settings.json"), schema: SCHEMA });
  s.set("claude.apiKey", "sk-ant-test-0000000000");
  const v = s.publicView();
  assert.equal("claude.apiKey" in v.values, false);
  assert.equal(v.secretsSet["claude.apiKey"], true);
  assert.equal(s.describe().find((d) => d.key === "claude.apiKey").default, undefined);
});

test("extend adds app settings and rejects duplicates", (t) => {
  const s = createSettings({ file: path.join(tmpdir(t), "settings.json"), schema: SCHEMA });
  s.extend({ "apps.demo.limit": { type: "number", default: 5, min: 1 } });
  assert.equal(s.get("apps.demo.limit"), 5);
  s.set("apps.demo.limit", 9);
  assert.equal(s.get("apps.demo.limit"), 9);
  assert.throws(() => s.extend({ "apps.demo.limit": { type: "number", default: 1 } }), /already defined/);
  assert.throws(() => s.extend({ "apps.demo.bad": { type: "number", default: "x" } }), /default/);
});

test("setMany saves once and reports what changed", (t) => {
  const s = createSettings({ file: path.join(tmpdir(t), "settings.json"), schema: SCHEMA });
  const changed = s.setMany({ startWithWindows:  true, "claude.model": "claude-sonnet-5-5", "chat.engine": "api" });
  assert.deepEqual(changed, ["startWithWindows", "chat.engine"]);
  assert.throws(() => s.setMany({ startWithWindows: false, "chat.engine": "loud" }));
  assert.equal(s.get("startWithWindows"), true, "nothing applied when one value is bad");
});
