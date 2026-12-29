// Smaller pure modules: key parsing, luminance, log redaction, login item
// options, IPC channel names.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { parseShortcut, encode, createKeySender, isProgressNoise } = require("../core/keys");
const luma = require("../renderer/luma");
const { createLogger, redact } = require("../core/log");
const { loginItemOptions } = require("../core/autostart");
const ipc = require("../core/ipc");
const { tmpdir } = require("./helpers");

test("key helper: PowerShell progress CLIXML on stderr isn't logged, real errors are", () => {
  assert.ok(isProgressNoise("#< CLIXML\r\n"));
  assert.ok(isProgressNoise('<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0">'));
  assert.ok(!isProgressNoise('#< CLIXML\r\n<Objs Version="1.1.0.1"><S S="Error">Add-Type failed</S></Objs>'));
  assert.ok(!isProgressNoise("Exception calling keybd_event"));
});

test("parseShortcut turns a shortcut into virtual key codes", () => {
  assert.deepEqual(parseShortcut("super+h"), [0x5b, 0x48]);
  assert.deepEqual(parseShortcut("Ctrl+Shift+Space"), [0xa2, 0xa0, 0x20]);
  assert.deepEqual(parseShortcut("alt+f4"), [0xa4, 0x73]);
  assert.deepEqual(parseShortcut("win+1"), [0x5b, 0x31]);
  assert.throws(() => parseShortcut("super"), /exactly one main key/);
  assert.throws(() => parseShortcut("super+h+j"), /exactly one main key/);
  assert.throws(() => parseShortcut("hyper+q"), /Unknown key/);
});

test("encode presses in order and releases in reverse, Win flagged extended", () => {
  assert.equal(encode("down", [0x5b, 0x48]), "91 1,72 0");
  assert.equal(encode("up", [0x5b, 0x48]), "72 2,91 3");
  assert.equal(encode("tap", [0x5b, 0x48]), "91 1,72 0,72 2,91 3");
});

test("the key sender refuses to run off Windows", async () => {
  const k = createKeySender({ platform: "linux" });
  await assert.rejects(k.down("super+h"), /only works on Windows/);
  assert.equal(await k.warm(), false);
});

test("the key sender writes commands to its helper and releases held keys on stop", async () => {
  const lines = [];
  const { EventEmitter } = require("events");
  const fakeSpawn = () => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    p.stdin = { write: (l) => lines.push(l.trim()), end() {} };
    setImmediate(() => p.stdout.emit("data", "ready\n"));
    return p;
  };
  const k = createKeySender({ platform: "win32", spawnImpl: fakeSpawn });
  await k.down("super+h");
  assert.deepEqual(k.held(), [0x5b, 0x48]);
  k.stop();
  assert.deepEqual(lines, ["91 1,72 0", "72 2,91 3", "quit"]);
});

test("luminance: black, white, mid gray, transparent", () => {
  const px = (r, g, b, a = 255, n = 4) => new Uint8ClampedArray(Array.from({ length: n }, () => [r, g, b, a]).flat());
  assert.equal(luma.average(px(0, 0, 0)), 0);
  assert.ok(Math.abs(luma.average(px(255, 255, 255)) - 1) < 1e-6);
  assert.ok(Math.abs(luma.average(px(128, 128, 128)) - 0.2158) < 0.001);
  assert.equal(luma.average(px(255, 255, 255, 0)), null);
});

test("dark decision has hysteresis", () => {
  assert.equal(luma.decide(false, 0.05), true);
  assert.equal(luma.decide(false, 0.22), false, "in between stays light");
  assert.equal(luma.decide(true, 0.22), true, "in between stays dark");
  assert.equal(luma.decide(true, 0.5), false);
  assert.equal(luma.decide(true, null), true, "no reading keeps the current state");
});

test("log lines are JSON, secrets are redacted, the file rolls over", (t) => {
  const file = path.join(tmpdir(t), "logs", "ivri.log");
  const log = createLogger({ file, maxBytes: 400 });
  log.info("hello", { apiKey: "sk-ant-abcdefghijkl", token: "abc", ok: true, nested: { password: "p", text: "see sk-ant-zzzzzzzzzzzz" } });
  const first = JSON.parse(fs.readFileSync(file, "utf8").trim().split("\n")[0]);
  assert.equal(first.msg, "hello");
  assert.equal(first.data.apiKey, "[redacted]");
  assert.equal(first.data.token, "[redacted]");
  assert.equal(first.data.nested.password, "[redacted]");
  assert.equal(first.data.nested.text, "see [redacted]");
  assert.equal(first.data.ok, true);
  for (let i = 0; i < 10; i++) log.warn("filler line to roll the file over", { i });
  assert.ok(fs.existsSync(file + ".1"));
  log.debug("below the level");
  assert.equal(fs.readFileSync(file, "utf8").includes("below the level"), false);
  assert.deepEqual(redact({ hasKey: true }), { hasKey: true }, "booleans about keys are fine");
});

test("login item: from source on Windows starts the supervisor script", () => {
  const dev = loginItemOptions({ on: true, isPackaged: false, execPath: "C:\\app\\node_modules\\electron\\dist\\electron.exe", appPath: "C:\\app", platform: "win32", windir: "C:\\Windows" });
  assert.deepEqual(dev, { openAtLogin: true, path: "C:\\Windows\\System32\\wscript.exe", args: ["C:\\app\\scripts\\ivri.vbs"] });
  const mac = loginItemOptions({ on: true, isPackaged: false, execPath: "/x/electron", appPath: "/x/app", platform: "darwin" });
  assert.equal(mac.args.length, 1);
  assert.ok(mac.args[0].endsWith("app"));
  const packaged = loginItemOptions({ on: false, isPackaged: true, execPath: "C:\\Ivri\\Ivri.exe", appPath: "C:\\Ivri\\resources\\app.asar" });
  assert.deepEqual(packaged, { openAtLogin: false, path: "C:\\Ivri\\Ivri.exe", args: [] });
});

test("ipc channel names", async () => {
  assert.equal(ipc.channel("files", "convert"), "app:files:convert");
  assert.throws(() => ipc.channel("Files", "convert"));
  assert.throws(() => ipc.channel("files", "con-vert"));
  assert.deepEqual(ipc.parseChannel("app:people:search"), { id: "people", method: "search" });
  assert.equal(ipc.parseChannel("files:convert"), null);
  assert.deepEqual(await ipc.wrap(async (a) => a * 2, [21]), { ok: true, value: 42 });
  assert.deepEqual(await ipc.wrap(() => { throw new Error("nope"); }, []), { ok: false, error: "nope" });
  assert.equal(ipc.unwrap({ ok: true, value: 1 }), 1);
  assert.throws(() => ipc.unwrap({ ok: false, error: "bad" }), /bad/);
});

test("Claude Code project folder name matches what Claude Code writes", () => {
  const { ccProjectDir } = require("../core/startup");
  const dir = ccProjectDir("C:\\Users\\sam\\ivri-assistant", "H");
  assert.equal(path.basename(dir), "C--Users-sam-ivri-assistant");
});
