#!/usr/bin/env node
// What the assistant can use on this PC, for the assistant itself:
//
//   node app/scripts/infra.js             every tool and whether it's ready
//   node app/scripts/infra.js show <id>   how to install and use one
//   node app/scripts/infra.js start       the rules to read first
//
// The same list is the Infrastructure page in Ivri Home.
const fs = require("fs");
const os = require("os");
const path = require("path");
const S = require("../infrastructure/status");

function settings() {
  const dir = process.env.IVRI_USER_DATA || path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "ivri");
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")); } catch {}
  const { SCHEMA } = require("../core/settings-schema");
  return (key) => { const v = key.split(".").reduce((o, k) => (o == null ? o : o[k]), raw); return v !== undefined ? v : raw[key] !== undefined ? raw[key] : SCHEMA[key] && SCHEMA[key].default; };
}

const [cmd, id] = process.argv.slice(2);
if (cmd === "show" && id) {
  try { console.log(S.guide(id)); } catch (err) { console.error(err.message); process.exit(1); }
} else if (cmd === "start") {
  console.log(fs.readFileSync(path.join(__dirname, "..", "infrastructure", "START-HERE.md"), "utf8"));
} else if (!cmd || cmd === "list") {
  for (const g of S.list({ get: settings() })) {
    console.log(g.name);
    for (const i of g.items) console.log(`  ${i.id.padEnd(18)}${(i.state === "ready" || i.state === "builtin" ? "ready" : i.note).padEnd(42)}${i.what}`);
  }
  console.log("\nHow to install or use one: node infra.js show <id>. Rules to read first: node infra.js start");
} else { console.error("Usage: node infra.js [list | show <id> | start]"); process.exit(1); }
