// One question to the Claude Code installed on this PC, one answer back,
// nothing kept: `claude -p` with the prompt on stdin, JSON output, no tools,
// no MCP servers and no saved session. Used by other apps (sign-up codes,
// an email into a case) through the chat app's `once` method.
const os = require("os");
const fs = require("fs");
const path = require("path");

function onceArgs({ system, model } = {}) {
  const args = ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--no-session-persistence"];
  if (system) args.push("--system-prompt", system);
  if (model && model !== "default") args.push("--model", model);
  return args;
}

// `--output-format json` prints one result object. The test stand-in (and
// stream-json, if it ever comes back that way) prints one event per line.
function parseOnceOutput(stdout) {
  const s = String(stdout || "").trim();
  if (!s) return { text: "", isError: true, error: "Claude Code gave no answer" };
  try {
    const j = JSON.parse(s);
    if (j && typeof j === "object" && !Array.isArray(j)) {
      return { text: typeof j.result === "string" ? j.result : "", isError: !!j.is_error, error: j.is_error ? (j.result || "Claude Code stopped with an error") : "" };
    }
  } catch {}
  let text = "", result = null, isError = false;
  for (const line of s.split("\n")) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || typeof e !== "object") continue;
    if (e.type === "stream_event" && e.event && e.event.delta && e.event.delta.type === "text_delta") text += e.event.delta.text;
    if (e.type === "assistant" && e.message && Array.isArray(e.message.content)) text += e.message.content.filter((c) => c.type === "text").map((c) => c.text).join("");
    if (e.type === "result") { result = typeof e.result === "string" ? e.result : ""; isError = !!e.is_error; }
  }
  const out = result || text;
  if (isError) return { text: "", isError: true, error: out || "Claude Code stopped with an error" };
  return out ? { text: out, isError: false, error: "" } : { text: "", isError: true, error: "Claude Code gave no answer" };
}

// A folder of its own with nothing in it, so no project notes load
function onceFolder() {
  const dir = path.join(os.tmpdir(), "ivri-claude-once");
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}

// spawn(exe, args, opts) like child_process.spawn; kill(child) ends it and its children
function askOnce({ exe, prompt, system, model, spawn, kill, timeoutMs = 180000, cwd = onceFolder() }) {
  return new Promise((resolve, reject) => {
    if (!exe) { reject(new Error("Claude Code isn't installed on this PC. Install it, or switch Ask to the Claude API in Settings")); return; }
    let out = "", err = "", done = false;
    let child;
    try { child = spawn(exe, onceArgs({ system, model }), { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); }
    catch (e) { reject(new Error(`Couldn't start Claude Code (${e.message})`)); return; }
    const finish = (fn) => { if (done) return; done = true; clearTimeout(timer); fn(); };
    const timer = setTimeout(() => finish(() => { try { kill(child); } catch {} reject(new Error("Claude took too long to answer. Try again")); }), timeoutMs);
    child.stdout.on("data", (d) => { out += d; if (out.length > 2e6) out = out.slice(-2e6); });
    child.stderr.on("data", (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    child.on("error", (e) => finish(() => reject(new Error(`Couldn't run Claude Code (${e.message})`))));
    child.on("close", (code) => finish(() => {
      const r = parseOnceOutput(out);
      if (!r.isError) return resolve(r.text);
      const tail = err.trim().split("\n").map((l) => l.trim()).filter(Boolean).slice(-1)[0];
      reject(new Error(r.error !== "Claude Code gave no answer" ? r.error : tail || `Claude Code exited (${code})`));
    }));
    if (child.stdin.on) child.stdin.on("error", () => {});
    child.stdin.end(String(prompt));
  });
}

module.exports = { onceArgs, parseOnceOutput, askOnce, onceFolder };
