#!/usr/bin/env node
// Opens a web page or a file in Chrome for Claude Code (the Claude Code tab in
// Ask uses it instead of Start-Process chrome):
//
//   node app/scripts/open.js https://example.com
//   node app/scripts/open.js "C:\Users\you\Documents\report.html"
//   node app/scripts/open.js --where      (which screen Ask was last opened on)
//
// When Ask was last opened on a screen other than the main one and Settings,
// "Pages Claude Code opens go to the screen Ask is on" is on (the default),
// the page opens in a new Chrome window on Ask's screen (core/open-on-screen.ps1).
// Otherwise it opens in Chrome as usual. main.js writes Ask's screen to
// data\core\ask-screen.json each time Ask opens.
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { userDataDir } = require("../apps/notify/inbox");

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } }

function askScreen(userData) {
  return readJson(path.join(userData, "data", "core", "ask-screen.json"));
}

function enabled(userData) {
  const s = readJson(path.join(userData, "settings.json")) || {};
  const v = s["ask.tabsOnAskScreen"] !== undefined ? s["ask.tabsOnAskScreen"] : s.ask && s.ask.tabsOnAskScreen;
  return v !== false;
}

// A local path becomes an absolute one, so Chrome finds it from any folder
function target(arg) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(arg) || /^(mailto|about|chrome):/i.test(arg)) return arg;
  const p = path.resolve(arg);
  if (!fs.existsSync(p)) throw new Error(`No such file: ${p}`);
  return p;
}

// Where the page should go: { index, count } for a screen other than the main one, or null
function placement(userData) {
  if (!enabled(userData)) return null;
  const a = askScreen(userData);
  if (!a || a.primary !== false || !(a.count > 1)) return null;
  return { index: a.index, count: a.count };
}

function main(argv) {
  const args = argv.slice(2);
  const userData = userDataDir();
  if (!args.length || args.includes("--help")) {
    console.log('Usage: node open.js <web address or file>\n       node open.js --where');
    process.exit(args.length ? 0 : 1);
  }
  if (args.includes("--where")) {
    const a = askScreen(userData);
    if (!a) console.log("Ask hasn't been opened since this was added; pages open in Chrome as usual");
    else console.log(`Ask was last opened on screen ${a.index + 1} of ${a.count} (${a.primary ? "the main display" : "not the main display"}); `
      + (placement(userData) ? "pages go there" : "pages open in Chrome as usual"));
    return;
  }
  const t = target(args[0]);
  const where = placement(userData);
  const ps = path.join(__dirname, "..", "core", "open-on-screen.ps1");
  if (where) {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps, "-Target", t,
      "-Index", String(where.index), "-Count", String(where.count)], { encoding: "utf8", windowsHide: true });
    if (r.status === 0) { console.log((r.stdout || "").trim() || "opened"); return; }
    console.error((r.stderr || r.stdout || "").trim());
  }
  // As usual: Chrome, or whatever Windows opens it with
  spawn("cmd.exe", ["/c", "start", "", "chrome", t], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  console.log("opened in Chrome");
}

if (require.main === module) {
  try { main(process.argv); } catch (err) { console.error(err.message); process.exit(1); }
}
module.exports = { placement, target, enabled };
