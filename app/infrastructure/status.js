// Works out what in catalog.js is ready on this PC. No Electron, so the page
// (apps/infrastructure) and the command line (scripts/infra.js) share it.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { CATALOG } = require("./catalog");

const expand = (p, env) => p.replace(/%(\w+)%/g, (_, k) => env[k] || "");

// Is there a program by this name on PATH, or in ~/.local/bin?
function onPath(name, env) {
  const home = env.USERPROFILE || os.homedir();
  const dirs = [...String(env.Path || env.PATH || "").split(path.delimiter), path.join(home, ".local", "bin")];
  return dirs.some((d) => d && ["", ".exe", ".cmd"].some((x) => { try { return fs.statSync(path.join(d, name + x)).isFile(); } catch { return false; } }));
}

// MCP servers added to Claude Code for every folder (~/.claude.json)
function mcpServers(env) {
  try { return Object.keys(JSON.parse(fs.readFileSync(path.join(env.USERPROFILE || os.homedir(), ".claude.json"), "utf8")).mcpServers || {}); } catch { return []; }
}

// -> { state: "ready" | "builtin" | "missing" | "unknown", note }
function check(item, { env = process.env, get = () => undefined, servers = mcpServers(env) } = {}) {
  const c = item.check;
  if (c.builtin) return { state: "builtin", note: "Built in" };
  if (c.manual) return { state: "unknown", note: c.manual };
  if (c.command && !onPath(c.command, env)) return { state: "missing", note: "Not installed" };
  if (c.mcp && !servers.includes(c.mcp)) return { state: "missing", note: "Installed, not connected to Claude Code" };
  if (c.path && !fs.existsSync(expand(c.path, env))) return { state: "missing", note: "Not installed" };
  if (c.file && !(get(c.file) && fs.existsSync(get(c.file)))) return { state: "missing", note: "Needs your Google app key" };
  if (c.setting && !get(c.setting)) return { state: "missing", note: "Switched off" };
  return { state: "ready", note: "Ready" };
}

function list(opts = {}) {
  const servers = mcpServers(opts.env || process.env);
  return CATALOG.map((g) => ({ name: g.name, icon: g.icon, items: g.items.map(({ check: _c, ...i }) => ({ ...i, ...check({ check: _c }, { servers, ...opts }) })) }));
}

const find = (id) => CATALOG.flatMap((g) => g.items).find((i) => i.id === id) || null;
const guidePath = (item) => path.join(__dirname, "guides", `${item.guide || item.id}.md`);

// The guide with this PC's real folders filled in
function guide(id) {
  const item = find(id);
  if (!item) throw new Error(`No such thing: ${id}`);
  return fs.readFileSync(guidePath(item), "utf8").replace(/\r\n/g, "\n")
    .replaceAll("<kit>", path.join(__dirname, "kits", item.kit || "")).replaceAll("<app>", path.join(__dirname, ".."));
}

module.exports = { list, find, guide, guidePath, check };
