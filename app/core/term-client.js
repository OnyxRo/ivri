// Ivri's side of core/term-host.js. Looks like node-pty to the chat service
// (spawn, onData, onExit, write, resize, kill), but the terminal runs in the
// host process, so it outlives an Ivri restart.
const net = require("net");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { spawn: spawnProc } = require("child_process");

const HOST = path.join(__dirname, "term-host.js");

// One pipe per Ivri user data folder, so test copies never touch the real one
function pipeName(userData = "") {
  const tag = crypto.createHash("sha1").update(String(userData).toLowerCase()).digest("hex").slice(0, 10);
  return `\\\\.\\pipe\\ivri-ask-term-${tag}`;
}

function connect(pipe) {
  return new Promise((resolve) => {
    const sock = net.connect(pipe);
    sock.once("connect", () => resolve(sock));
    sock.once("error", () => resolve(null));
  });
}

// Wraps a socket to the host as a pty-like object
function wrap(sock) {
  const dataFns = [], exitFns = [];
  let queue = [], live = !!sock, exited = false, rest = "", stateFn = null;
  let markGone; const gone = new Promise((r) => { markGone = r; });
  const p = {
    // Resolves once the host process has let go of this session (its socket
    // closed), so a restart can start a fresh host instead of a dying one
    whenGone: () => gone,
    pid: 0,
    onData: (fn) => dataFns.push(fn),
    onExit: (fn) => exitFns.push(fn),
    write: (data) => post({ op: "write", data }),
    resize: (cols, rows) => post({ op: "resize", cols, rows }),
    kill: () => post({ op: "kill" }),
    onState: (fn) => { stateFn = fn; },
    detach: () => { try { sock && sock.end(); } catch {} sock = null; },
  };
  function post(msg) { if (sock && live) sock.write(JSON.stringify(msg) + "\n"); else queue.push(msg); }
  function exit(code) { if (exited) return; exited = true; exitFns.forEach((f) => f({ exitCode: code })); }
  function bind(s) {
    sock = s; live = true;
    s.setEncoding("utf8");
    s.on("data", (chunk) => {
      rest += chunk;
      let i;
      while ((i = rest.indexOf("\n")) >= 0) {
        const line = rest.slice(0, i); rest = rest.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.ev === "data") dataFns.forEach((f) => f(m.data));
        else if (m.ev === "exit") exit(m.code);
        else if (m.ev === "state") stateFn && stateFn(m);
      }
    });
    // Host gone (Claude Code ended, or the host was killed)
    s.on("close", () => { markGone(); if (sock === s) exit(-1); });
    s.on("error", () => {});
    const q = queue; queue = [];
    q.forEach(post);
  }
  if (sock) bind(sock);
  p._bind = bind;
  p._emit = (d) => dataFns.forEach((f) => f(d));
  return p;
}

// node-pty style spawn: starts a host (or finds the one already running) and
// asks it to start the program. Writes made before it connects are queued.
// How the host is started. Its command line deliberately avoids "electron"
// and "ivri": scripts that restart Ivri look for electron.exe with
// ivri in its command line, and must never catch the assistant. So it
// runs on the system Node when there is one, from a copy of the script in
// %LOCALAPPDATA%\IvriAsk, with the pty module path passed in the environment.
function findNode() {
  const dirs = [process.env.ProgramFiles && path.join(process.env.ProgramFiles, "nodejs"), ...(process.env.PATH || "").split(path.delimiter)];
  for (const d of dirs) { if (!d) continue; const f = path.join(d, "node.exe"); try { if (fs.statSync(f).isFile()) return f; } catch {} }
  return null;
}
function hostCommand(pipe, execPath) {
  const env = { ...process.env, IVRI_PTY_MODULE: require.resolve("@lydell/node-pty") };
  delete env.ELECTRON_RUN_AS_NODE;
  const node = execPath ? null : findNode();
  if (!node) return { cmd: execPath || process.execPath, args: [HOST, pipe], env: { ...env, ELECTRON_RUN_AS_NODE: "1" } };
  let script = HOST;
  try {
    const dir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), "IvriAsk");
    fs.mkdirSync(dir, { recursive: true });
    script = path.join(dir, "term-host.js");
    fs.copyFileSync(HOST, script);
  } catch {}
  return { cmd: node, args: [script, pipe], env };
}

function makeSpawn({ pipe, execPath, log } = {}) {
  return function spawn(exe, args, opts = {}) {
    const p = wrap(null);
    (async () => {
      let sock = await connect(pipe);
      if (!sock) {
        const h = hostCommand(pipe, execPath);
        const child = spawnProc(h.cmd, h.args, { detached: true, stdio: "ignore", windowsHide: true, env: h.env });
        child.unref();
        for (let i = 0; i < 60 && !sock; i++) { await new Promise((r) => setTimeout(r, 100)); sock = await connect(pipe); }
      }
      if (!sock) { log && log.warn("terminal host didn't start"); p._bind(fakeClosed()); return; }
      // Already running there (a restart raced the reconnect): show its screen
      p.onState((m) => { if (m.buffer) p._emit(m.buffer); });
      p._bind(sock);
      sock.write(JSON.stringify({ op: "start", exe, args, cwd: opts.cwd, env: opts.env, cols: opts.cols, rows: opts.rows }) + "\n");
    })();
    return p;
  };
}

function fakeClosed() {
  const s = new (require("events"))();
  s.setEncoding = () => {}; s.write = () => {}; s.end = () => {};
  setImmediate(() => s.emit("close"));
  return s;
}

// Reconnects to a terminal left running by the previous Ivri. Resolves to
// { p, buffer } if Claude Code is still running there, else null.
async function attach(pipe) {
  const sock = await connect(pipe);
  if (!sock) return null;
  const p = wrap(sock);
  const st = await new Promise((resolve) => {
    p.onState(resolve);
    sock.write(JSON.stringify({ op: "state" }) + "\n");
    setTimeout(() => resolve(null), 2000);
  });
  p.onState(null);
  if (!st || !st.running) { p.detach(); return null; }
  return { p, buffer: st.buffer || "" };
}

module.exports = { pipeName, makeSpawn, attach, connect, hostCommand };
