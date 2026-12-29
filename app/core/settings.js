// Settings store: one JSON file (settings.json in userData), typed defaults,
// validation on every write, and change events.
//
// Keys are dotted ("claude.model"); the file stores them nested
// ({ "claude": { "model": ... } }) so it reads well when edited by hand.
// Keys in the file that the schema doesn't know are kept as they are.
const { EventEmitter } = require("events");
const { readJSON, writeJSON, clone } = require("./fsx");

function getPath(obj, key) {
  let cur = obj;
  for (const part of key.split(".")) {
    if (cur == null || typeof cur !== "object" || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function setPath(obj, key, value) {
  const parts = key.split(".");
  let cur = obj;
  for (const part of parts.slice(0, -1)) {
    if (cur[part] == null || typeof cur[part] !== "object" || Array.isArray(cur[part])) cur[part] = {};
    cur = cur[part];
  }
  cur[parts[parts.length - 1]] = value;
}

function isUrl(v) {
  if (v === "") return true;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

// Returns { ok, value } with light coercion ("true" for a boolean, "42" for a
// number), or { ok: false, error }.
function check(spec, value) {
  switch (spec.type) {
    case "boolean":
      if (typeof value === "boolean") return { ok: true, value };
      if (value === "true" || value === "false") return { ok: true, value: value === "true" };
      return { ok: false, error: "expected true or false" };
    case "string":
      if (typeof value === "string") return { ok: true, value };
      return { ok: false, error: "expected text" };
    case "number": {
      const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
      if (typeof n !== "number" || !Number.isFinite(n)) return { ok: false, error: "expected a number" };
      if (spec.min != null && n < spec.min) return { ok: false, error: `must be at least ${spec.min}` };
      if (spec.max != null && n > spec.max) return { ok: false, error: `must be at most ${spec.max}` };
      return { ok: true, value: n };
    }
    case "enum":
      if (spec.values.includes(value)) return { ok: true, value };
      return { ok: false, error: `expected one of ${spec.values.join(", ")}` };
    case "url": {
      if (typeof value !== "string") return { ok: false, error: "expected a web address" };
      const v = value.trim();
      if (!isUrl(v)) return { ok: false, error: "expected an http or https address" };
      return { ok: true, value: v };
    }
    case "map": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "expected an object" };
      const want = spec.of || "boolean";
      for (const [k, v] of Object.entries(value)) {
        if (typeof v !== want) return { ok: false, error: `${k} should be a ${want}` };
      }
      return { ok: true, value: { ...value } };
    }
  }
  return { ok: false, error: `unknown type ${spec.type}` };
}

function equal(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function createSettings({ file, schema, log } = {}) {
  if (!file) throw new Error("settings: file is required");
  const SPEC = { ...(schema || {}) };
  const events = new EventEmitter();
  events.setMaxListeners(100);
  let raw = {};
  let values = {};

  function valueFor(key) {
    const spec = SPEC[key];
    const stored = getPath(raw, key);
    if (stored === undefined) return clone(spec.default);
    const r = check(spec, stored);
    if (r.ok) return r.value;
    log?.warn("settings: bad stored value, using default", { key, error: r.error });
    return clone(spec.default);
  }

  function load() {
    raw = readJSON(file, {});
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) raw = {};
    values = {};
    for (const key of Object.keys(SPEC)) values[key] = valueFor(key);
  }

  function save() {
    writeJSON(file, raw);
  }

  function spec(key) {
    const s = SPEC[key];
    if (!s) throw new Error(`Unknown setting: ${key}`);
    return s;
  }

  function get(key) {
    spec(key);
    return clone(values[key]);
  }

  // Apply several changes, save once, then emit one "change" per key.
  function setMany(changes) {
    const applied = [];
    for (const [key, value] of Object.entries(changes)) {
      const r = check(spec(key), value);
      if (!r.ok) throw new TypeError(`Setting ${key}: ${r.error}`);
      if (equal(values[key], r.value)) continue;
      applied.push({ key, value: r.value, old: values[key] });
    }
    if (!applied.length) return [];
    for (const { key, value } of applied) {
      values[key] = value;
      setPath(raw, key, clone(value));
    }
    save();
    for (const c of applied) {
      events.emit("change", c);
      events.emit(`change:${c.key}`, c.value, c.old);
    }
    return applied.map((c) => c.key);
  }

  function set(key, value) {
    return setMany({ [key]: value }).length > 0;
  }

  function reset(key) {
    return set(key, clone(spec(key).default));
  }

  // Everything, secrets included. Main process only.
  function all() {
    return clone(values);
  }

  // What the renderer may see: secrets are left out, and `secretsSet` says
  // which of them have a value.
  function publicView() {
    const out = {}, secretsSet = {};
    for (const [key, s] of Object.entries(SPEC)) {
      if (s.secret) secretsSet[key] = !!values[key];
      else out[key] = clone(values[key]);
    }
    return { values: out, secretsSet };
  }

  function describe() {
    return Object.entries(SPEC).map(([key, s]) => ({
      key, type: s.type, label: s.label || key, secret: !!s.secret,
      values: s.values, min: s.min, max: s.max,
      default: s.secret ? undefined : clone(s.default),
    }));
  }

  // Add settings at runtime (apps declare theirs in the manifest)
  function extend(more) {
    for (const [key, s] of Object.entries(more)) {
      if (SPEC[key]) throw new Error(`Setting ${key} is already defined`);
      if (!("default" in s)) throw new Error(`Setting ${key} needs a default`);
      const r = check(s, s.default);
      if (!r.ok) throw new Error(`Setting ${key}: default ${r.error}`);
      SPEC[key] = s;
      values[key] = valueFor(key);
    }
  }

  function onChange(keyOrFn, fn) {
    const name = typeof keyOrFn === "function" ? "change" : `change:${keyOrFn}`;
    const handler = typeof keyOrFn === "function" ? keyOrFn : fn;
    events.on(name, handler);
    return () => events.off(name, handler);
  }

  load();
  return { get, set, setMany, reset, all, publicView, describe, extend, onChange, reload: load, file, has: (k) => k in SPEC };
}

module.exports = { createSettings, check, getPath, setPath };
