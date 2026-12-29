// Keeps Ask's Claude Code running across Ivri restarts.
//
// The chat service starts this script as its own detached process (Electron
// run as plain Node) and talks to it over a named pipe. The pseudo terminal
// with Claude Code lives here, so restarting or updating Ivri leaves the
// assistant alone: the new Ivri connects again and replays the screen.
//
// Protocol: one JSON message per line.
//   to the host:   { op: "start", exe, args, cwd, env, cols, rows }
//                  { op: "write", data } { op: "resize", cols, rows } { op: "kill" } { op: "state" }
//   from the host: { ev: "state", running, buffer } { ev: "data", data } { ev: "exit", code }
// The host ends when Claude Code ends, or after IDLE_MS with no Ivri
// connected (so a Claude Code nobody can see doesn't run forever).
const net = require("net");

const PIPE = process.argv[2];
// The pty module's path comes in the environment, so the host's command line
// doesn't mention ivri (see term-client.js hostCommand)
const PTY_MODULE = process.env.IVRI_PTY_MODULE || process.argv[3] || "@lydell/node-pty";
const TERM_MAX = 400000;
const IDLE_MS = 30 * 60 * 1000;

let pty = null;
let buffer = "";
let idleTimer = null;
const clients = new Set();

function send(sock, msg) { try { sock.write(JSON.stringify(msg) + "\n"); } catch {} }
function broadcast(msg) { for (const s of clients) send(s, msg); }

function armIdle() {
  clearTimeout(idleTimer);
  if (clients.size === 0) idleTimer = setTimeout(() => { try { pty && pty.kill(); } catch {} process.exit(0); }, IDLE_MS);
}

function handle(sock, msg) {
  switch (msg.op) {
    case "start": {
      if (pty) return send(sock, { ev: "state", running: true, buffer });
      const { spawn } = require(PTY_MODULE);
      try {
        pty = spawn(msg.exe, msg.args || [], { name: "xterm-256color", cols: msg.cols || 80, rows: msg.rows || 24, cwd: msg.cwd, env: msg.env });
      } catch (err) {
        send(sock, { ev: "exit", code: -1, error: err.message });
        return setTimeout(() => process.exit(1), 200);
      }
      pty.onData((d) => { buffer = (buffer + d).slice(-TERM_MAX); broadcast({ ev: "data", data: d }); });
      pty.onExit(({ exitCode }) => {
        pty = null;
        broadcast({ ev: "exit", code: exitCode });
        // Let the message reach Ivri. A session started in the meantime keeps the host.
        setTimeout(() => { if (!pty) process.exit(0); }, 300);
      });
      return send(sock, { ev: "state", running: true, buffer: "" });
    }
    case "write": if (pty && typeof msg.data === "string") pty.write(msg.data); return;
    case "resize": if (pty && msg.cols > 0 && msg.rows > 0) { try { pty.resize(msg.cols | 0, msg.rows | 0); } catch {} } return;
    case "kill": if (pty) { try { pty.kill(); } catch {} } else process.exit(0); return;
    case "state": return send(sock, { ev: "state", running: !!pty, buffer });
  }
}

const server = net.createServer((sock) => {
  clients.add(sock);
  armIdle();
  let rest = "";
  sock.setEncoding("utf8");
  sock.on("data", (chunk) => {
    rest += chunk;
    let i;
    while ((i = rest.indexOf("\n")) >= 0) {
      const line = rest.slice(0, i); rest = rest.slice(i + 1);
      if (!line.trim()) continue;
      try { handle(sock, JSON.parse(line)); } catch {}
    }
  });
  const gone = () => { clients.delete(sock); armIdle(); };
  sock.on("close", gone);
  sock.on("error", gone);
});
// A second host for the same pipe (two Ivri copies racing) just leaves
server.on("error", () => process.exit(0));
server.listen(PIPE, armIdle);
