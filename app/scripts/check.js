// `npm run check`: syntax-check every JS file (node --check) and parse every
// manifest, without starting Electron.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const skip = new Set(["node_modules", ".git"]);
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(js|json)$/.test(e.name) && e.name !== "package-lock.json") files.push(p);
  }
})(root);

let bad = 0;
for (const f of files) {
  const rel = path.relative(root, f);
  try {
    if (f.endsWith(".json")) JSON.parse(fs.readFileSync(f, "utf8"));
    else execFileSync(process.execPath, ["--check", f], { stdio: "pipe" });
  } catch (err) {
    bad++;
    console.error(`FAIL ${rel}\n${String(err.stderr || err.message).trim()}\n`);
  }
}
console.log(`${files.length - bad} of ${files.length} files OK`);
process.exit(bad ? 1 : 0);
