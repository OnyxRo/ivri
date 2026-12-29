// Where Claude Code keeps a folder's chats, to continue the last one
const path = require("path");
const fs = require("fs");
const os = require("os");

// Claude Code keeps each folder's sessions in ~/.claude/projects/<folder with
// every character that isn't a letter or digit turned into a dash>.
function ccProjectDir(cwd, home = os.homedir()) {
  return path.join(home, ".claude", "projects", String(cwd).replace(/[^A-Za-z0-9]/g, "-"));
}

function hasPreviousChat(cwd, home) {
  try { return fs.readdirSync(ccProjectDir(cwd, home)).some((f) => f.endsWith(".jsonl")); } catch { return false; }
}

module.exports = { ccProjectDir, hasPreviousChat };
