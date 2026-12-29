// Infrastructure: the catalog, its guides and kits, and what counts as ready
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { CATALOG } = require("../infrastructure/catalog");
const S = require("../infrastructure/status");
const DIR = path.join(__dirname, "..", "infrastructure");

test("everything on the list has a guide, and its kit an installer", () => {
  const items = CATALOG.flatMap((g) => g.items);
  assert.equal(new Set(items.map((i) => i.id)).size, items.length);
  for (const i of items) {
    const g = S.guide(i.id);
    assert.ok(g.startsWith("# "), i.id);
    assert.ok(!/<kit>|<app>/.test(g), i.id);
    if (i.kit) assert.ok(fs.existsSync(path.join(DIR, "kits", i.kit, "install.ps1")), i.kit);
  }
});

test("ready means installed, connected and switched on", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "infra-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { USERPROFILE: home, Path: "" };
  const st = (id, get = () => undefined) => S.list({ env, get }).flatMap((g) => g.items).find((i) => i.id === id);
  assert.equal(st("bg-control").note, "Not installed");
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(home, ".local", "bin", "bg-control.exe"), "");
  assert.equal(st("bg-control").note, "Installed, not connected to Claude Code");
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { "bg-control": {} } }));
  assert.equal(st("bg-control").state, "ready");
  assert.equal(st("open-page").state, "builtin");
  const key = path.join(home, "k.json");
  assert.equal(st("google-tasks", (k) => k === "mcp.googleTasks").note, "Needs your Google app key");
  fs.writeFileSync(key, "{}");
  assert.equal(st("google-tasks", (k) => (k === "mcp.googleTasks" ? false : key)).note, "Switched off");
  assert.equal(st("google-tasks", (k) => (k === "mcp.googleTasks" ? true : key)).state, "ready");
});

test("the fast-web installer puts its files in place", { skip: process.platform !== "win32" }, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "infra-kit-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(DIR, "kits", "fast-web", "install.ps1"), "-FilesOnly", "-HomeDir", home, "-Root", path.join(home, "tools")]);
  const fw = fs.readFileSync(path.join(home, ".local", "bin", "fw"), "utf8");
  assert.ok(fw.startsWith("#!/usr/bin/env bash\n") && !fw.includes("@ROOT@") && !fw.includes("\r"));
  for (const f of ["tools/chrome.ps1", "tools/workspace/agent_helpers.py", ".claude/skills/fast-web/SKILL.md"]) assert.ok(fs.existsSync(path.join(home, f)), f);
});

test("the service hands a setup to Ask and only flips its own switches", () => {
  const sent = [], set = [];
  const svc = require("../apps/infrastructure/service")({ settings: { get: () => undefined, set: (...a) => set.push(a) }, emit: (...a) => sent.push(a), external: {} });
  svc.methods.setUp("fast-web");
  assert.equal(sent[0][0], "ask");
  assert.match(sent[0][1].text, /fast-web\.md/);
  svc.methods.setSwitch("google-tasks", true);
  assert.deepEqual(set, [["mcp.googleTasks", true]]);
  assert.throws(() => svc.methods.setSwitch("fast-web", true));
  assert.throws(() => svc.methods.setUp("nope"));
});
