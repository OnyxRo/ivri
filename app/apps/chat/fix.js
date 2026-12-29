// Resolve: hand a failed job (or any error notice) to Claude Code and let it
// fix the cause while you carry on.
//
// This is the headless Claude Code on this PC, run in the Ivri repo with tools
// on, told what broke and asked for a one line answer. `once.js` is the same
// idea with no tools, for a question. The answer comes back as another
// notification, so nothing has to stay open while it works.
const path = require("path");
const { parseOnceOutput } = require("./once");

// The Ivri checkout this copy runs from (app/apps/chat -> repo root)
const REPO = path.join(__dirname, "..", "..", "..");

function fixArgs({ model } = {}) {
  const args = ["-p", "--output-format", "json", "--permission-mode", "bypassPermissions",
                "--strict-mcp-config", "--no-session-persistence"];
  if (model && model !== "default") args.push("--model", model);
  return args;
}

// Everything Claude Code is told. It loads the repo's own CLAUDE.md on top.
function fixPrompt({ title, body, jobId, at } = {}) {
  const when = at ? new Date(at).toLocaleString() : "just now";
  return [
    "You are running inside Ivri with nobody watching. Something failed and the owner pressed Resolve on the notification about it.",
    "",
    `What failed: ${title || "something in Ivri"}`,
    body ? `Details: ${body}` : "",
    jobId ? `Scheduled job: ${jobId}` : "",
    `When: ${when}`,
    "",
    "Find the cause and fix it in this repo. The log is at %APPDATA%\\ivri\\logs\\ivri.log.",
    "Make the smallest change that fixes it, run `node --test \"test/*.test.js\"` from app\\, and commit and push to main once the tests pass.",
    "Do not restart Ivri, do not stop any running process, and do not start a long data job.",
    "If the cause is outside the code (no internet, a sign-in that ran out, a paid service, the hardware), change nothing.",
    "",
    "Answer in one or two plain sentences: what broke, and what you changed or what the owner has to do.",
  ].filter(Boolean).join("\n");
}

// A title for the notification that reports back
function fixResult({ title, text, error }) {
  const what = String(title || "The error").replace(/ didn't work$/, "");
  if (error) return { title: `${what}: Claude Code couldn't fix it`, body: String(error).slice(0, 300) };
  return { title: `${what}: Claude Code had a look`, body: String(text || "").replace(/\s+/g, " ").trim().slice(0, 300) };
}

// spawn(exe, args, opts) like child_process.spawn; kill(child) ends it
function runFix({ exe, prompt, model, spawn, kill, cwd = REPO, timeoutMs = 20 * 60 * 1000 }) {
  return new Promise((resolve, reject) => {
    if (!exe) { reject(new Error("Claude Code isn't installed on this PC")); return; }
    let out = "", err = "", done = false, child;
    try { child = spawn(exe, fixArgs({ model }), { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); }
    catch (e) { reject(new Error(`Couldn't start Claude Code (${e.message})`)); return; }
    const finish = (fn) => { if (done) return; done = true; clearTimeout(timer); fn(); };
    const timer = setTimeout(() => finish(() => {
      try { kill(child); } catch {}
      reject(new Error("Claude Code was still working after 20 minutes and was stopped"));
    }), timeoutMs);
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
    return child;
  });
}

module.exports = { REPO, fixArgs, fixPrompt, fixResult, runFix };
