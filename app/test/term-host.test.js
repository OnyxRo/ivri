// Ask's terminal host: a program started through it keeps running when the
// client lets go, and a new client reattaches to the same screen.
const test = require("node:test");
const assert = require("node:assert/strict");
const tc = require("../core/term-client");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await wait(50); } return false; };

test("pipe names differ per user data folder", () => {
  assert.notEqual(tc.pipeName("C:\\a"), tc.pipeName("C:\\b"));
  assert.equal(tc.pipeName("C:\\A"), tc.pipeName("c:\\a"));
  assert.match(tc.pipeName("x"), /^\\\\\.\\pipe\\ivri-ask-term-[0-9a-f]{10}$/);
});

test("a terminal survives its client and can be reattached", { skip: process.platform !== "win32" }, async () => {
  const pipe = tc.pipeName(`test-${process.pid}-${Date.now()}`);
  const p = tc.makeSpawn({ pipe })("C:\\Windows\\System32\\cmd.exe", ["/k", "echo first-run"], { cwd: "C:\\", env: process.env, cols: 80, rows: 24 });
  let out = "";
  p.onData((d) => { out += d; });
  assert.ok(await until(() => out.includes("first-run")), "program output arrives");
  p.detach();
  await wait(300);

  const t = await tc.attach(pipe);
  assert.ok(t, "reattached");
  assert.match(t.buffer, /first-run/, "screen replays");
  let more = "", code = null;
  t.p.onData((d) => { more += d; });
  t.p.onExit(({ exitCode }) => { code = exitCode; });
  t.p.write("echo after-attach\r");
  assert.ok(await until(() => more.includes("after-attach")), "input reaches the program");
  t.p.write("exit\r");
  assert.ok(await until(() => code !== null), "exit is reported");
  await wait(500);
  assert.equal(await tc.attach(pipe), null, "host is gone after the program ends");
});

test("the host's command line never looks like Ivri itself", { skip: process.platform !== "win32" }, () => {
  const h = tc.hostCommand(tc.pipeName("x"));
  const line = [h.cmd, ...h.args].join(" ").toLowerCase();
  assert.ok(!line.includes("ivri\\app") && !line.includes("electron"), line);
  assert.ok(h.env.IVRI_PTY_MODULE, "pty module path is passed in the environment");
});
