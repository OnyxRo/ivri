// App registry: every folder in app/apps/ with a manifest.json is an app.
// This module only reads and checks manifests. It doesn't load services or
// touch Electron, so it can be tested on its own.
const fs = require("fs");
const path = require("path");
const { FULL_APPS } = require("./settings-schema");

const ID = /^[a-z][a-z0-9-]{0,31}$/;
const ICON = /^[a-z0-9-]+$/;
const SLOTS = ["tools", "corner", "bottom", "hidden"];
const RESERVED = ["core", "ivri"];

// What an app may ask for. The platform only hands an app's service the
// parts of the context its manifest lists.
const CAPABILITIES = {
  notify: "Set its notification dot",
  store: "Keep data in its own folder",
  dialog: "Open file pickers",
  external: "Open links and files in other apps",
  clipboard: "Read the clipboard",
  keys: "Send key presses to Windows",
  network: "Talk to services on the internet",
  settings: "Change Ivri settings",
  servers: "Start the background servers Ivri Home uses (Actual, Paperless)",
  schedule: "Run jobs on a schedule (nightly, weekly, monthly or every few minutes)",
};
const FULL_APP_KEYS = FULL_APPS.map(([k]) => k);

function readManifest(dir) {
  const file = path.join(dir, "manifest.json");
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  return JSON.parse(text);
}

// Check a manifest and fill in defaults. Returns { app } or { error }.
function normalize(raw, dir) {
  const folder = path.basename(dir);
  const fail = (msg) => ({ error: `${folder}: ${msg}` });
  if (!raw || typeof raw !== "object") return fail("manifest is not an object");
  const m = raw;
  if (typeof m.id !== "string" || !ID.test(m.id)) return fail("id must be lowercase letters, digits or dashes");
  if (m.id !== folder) return fail(`id "${m.id}" must match its folder name`);
  if (RESERVED.includes(m.id)) return fail(`id "${m.id}" is reserved`);
  if (typeof m.label !== "string" || !m.label.trim() || m.label.length > 24) return fail("label is required (24 characters at most)");
  if (typeof m.icon !== "string" || !ICON.test(m.icon)) return fail("icon must be a Phosphor icon name, like folder-simple");

  // click: a service method the capsule icon runs instead of opening the panel
  // (Bookmarks saves the current page). The hover tab still opens the panel.
  const click = m.click ?? null;
  if (click != null && (typeof click !== "string" || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(click))) return fail("click must be a service method name");
  // dblclick: a service method a double click on the icon (or hover tab) runs;
  // a single click then opens the panel (Bookmarks: double click saves)
  const dblclick = m.dblclick ?? null;
  if (dblclick != null && (typeof dblclick !== "string" || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(dblclick))) return fail("dblclick must be a service method name");
  // state: a service method the overlay asks every few seconds while the
  // capsule is out; it returns { filled } to show the icon filled (Bookmarks
  // fills its icon when the page you're on is already saved)
  const state = m.state ?? null;
  if (state != null && (typeof state !== "string" || !/^[a-zA-Z][a-zA-Z0-9]*$/.test(state))) return fail("state must be a service method name");
  // iconImage: a picture in the app folder to use instead of the Phosphor icon
  const iconImage = m.iconImage ?? null;
  if (iconImage != null) {
    if (typeof iconImage !== "string" || iconImage.includes("..") || path.isAbsolute(iconImage) || !/\.(svg|png)$/i.test(iconImage)) return fail("iconImage must be an .svg or .png in the app folder");
    if (!fs.existsSync(path.join(dir, iconImage))) return fail(`iconImage ${iconImage} not found`);
  }

  const slot = m.slot ?? "tools";
  if (!SLOTS.includes(slot)) return fail(`slot must be one of ${SLOTS.join(", ")}`);
  if (slot !== "hidden" && (typeof m.secondary !== "string" || !m.secondary.trim())) return fail("secondary (the tab text) is required");

  const caps = m.capabilities ?? [];
  if (!Array.isArray(caps)) return fail("capabilities must be a list");
  const unknown = caps.filter((c) => !(c in CAPABILITIES));
  if (unknown.length) return fail(`unknown capabilities: ${unknown.join(", ")}`);

  const fullApps = m.fullApps ?? [];
  if (!Array.isArray(fullApps) || fullApps.some((k) => !FULL_APP_KEYS.includes(k))) {
    return fail(`fullApps must list keys from: ${FULL_APP_KEYS.join(", ")}`);
  }

  const panel = { width: 320, script: "panel.js", style: null, footer: "Esc to close", ...(m.panel || {}) };
  if (typeof panel.width !== "number" || panel.width < 240 || panel.width > 480) return fail("panel.width must be between 240 and 480");
  for (const k of ["script", "style"]) {
    if (panel[k] == null) continue;
    if (typeof panel[k] !== "string" || panel[k].includes("..") || path.isAbsolute(panel[k])) return fail(`panel.${k} must be a file in the app folder`);
    if (!fs.existsSync(path.join(dir, panel[k]))) return fail(`panel.${k} ${panel[k]} not found`);
  }

  const service = m.service === undefined ? (fs.existsSync(path.join(dir, "service.js")) ? "service.js" : null) : m.service;
  if (service != null) {
    if (typeof service !== "string" || service.includes("..") || path.isAbsolute(service)) return fail("service must be a file in the app folder");
    if (!fs.existsSync(path.join(dir, service))) return fail(`service ${service} not found`);
  }

  const settings = {};
  for (const [k, spec] of Object.entries(m.settings || {})) {
    if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(k)) return fail(`setting name ${k} must be letters and digits`);
    if (!spec || typeof spec !== "object" || !spec.type || !("default" in spec)) return fail(`setting ${k} needs a type and a default`);
    settings[`apps.${m.id}.${k}`] = spec;
  }

  return {
    app: {
      id: m.id,
      label: m.label.trim(),
      title: (m.title || m.label).trim(),
      icon: m.icon,
      iconImage,
      click,
      dblclick,
      state,
      secondary: (m.secondary || "").trim(),
      slot,
      order: typeof m.order === "number" ? m.order : 100,
      enabled: m.enabled !== false,
      capabilities: [...new Set(caps)],
      fullApps,
      panel,
      service,
      settings,
      dir,
    },
  };
}

// Load every app under `appsDir`. Bad manifests are reported in `errors`
// and skipped, so one broken app can't stop the others.
function loadRegistry(appsDir, { only } = {}) {
  const apps = [], errors = [];
  let entries = [];
  try {
    entries = fs.readdirSync(appsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch (err) {
    return { apps, errors: [`apps folder unreadable: ${err.message}`] };
  }
  for (const name of entries) {
    const dir = path.join(appsDir, name);
    if (!fs.existsSync(path.join(dir, "manifest.json"))) continue;
    let raw;
    try {
      raw = readManifest(dir);
    } catch (err) {
      errors.push(`${name}: manifest.json is not valid JSON (${err.message})`);
      continue;
    }
    const r = normalize(raw, dir);
    if (r.error) { errors.push(r.error); continue; }
    if (!r.app.enabled) continue;
    if (only && !only.includes(r.app.id)) continue;
    apps.push(r.app);
  }
  apps.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return { apps, errors };
}

// A docking panel reserves this share of the screen width while open
const dockFraction = (v) => (typeof v === "number" && v >= 0.15 && v <= 0.5 ? v : null);

// What the renderer gets: no file system paths except the panel files,
// given relative to the renderer folder.
function publicManifest(app, rendererDir) {
  const rel = (f) => (f ? path.relative(rendererDir, path.join(app.dir, f)).split(path.sep).join("/") : null);
  return {
    id: app.id, label: app.label, title: app.title, icon: app.icon, iconImage: rel(app.iconImage), click: app.click, dblclick: app.dblclick, state: app.state, secondary: app.secondary,
    slot: app.slot, order: app.order, capabilities: app.capabilities, fullApps: app.fullApps,
    panel: { width: app.panel.width, footer: app.panel.footer, sticky: !!app.panel.sticky, keepAlive: !!app.panel.keepAlive, dock: dockFraction(app.panel.dock), script: rel(app.panel.script), style: rel(app.panel.style) },
  };
}

module.exports = { loadRegistry, normalize, publicManifest, CAPABILITIES, SLOTS, ID };
