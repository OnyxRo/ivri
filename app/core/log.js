// Structured log: one JSON object per line in userData/logs/ivri.log.
// The file rolls over to ivri.log.1 at 1 MB. Anything that looks like a
// secret (a key named key, token, secret, password or authorization, or a
// string that looks like an Anthropic API key) is replaced before writing.
const fs = require("fs");
const path = require("path");

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /(api.?key|token|secret|password|authorization)/i;
const SECRET_VALUE = /sk-ant-[A-Za-z0-9_-]{8,}/g;

function redact(value, depth = 0) {
  if (depth > 6) return "[deep]";
  if (typeof value === "string") return value.replace(SECRET_VALUE, "[redacted]");
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value instanceof Error) return { message: redact(value.message), name: value.name };
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY.test(k) && v !== "" && v != null && typeof v !== "boolean" ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function createLogger({ file, level = "info", maxBytes = 1024 * 1024, echo = false, scope = "core" } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  let size = 0;
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { size = fs.statSync(file).size; } catch {}
  }

  function write(lvl, scopeName, msg, data) {
    if (LEVELS[lvl] < min) return;
    const entry = { t: new Date().toISOString(), level: lvl, scope: scopeName, msg: redact(String(msg)) };
    if (data !== undefined) entry.data = redact(data);
    const line = JSON.stringify(entry) + "\n";
    if (echo) (lvl === "error" ? console.error : console.log)(`[${scopeName}] ${lvl} ${entry.msg}`, data === undefined ? "" : JSON.stringify(entry.data));
    if (!file) return;
    try {
      if (size + line.length > maxBytes) {
        try { fs.renameSync(file, file + ".1"); } catch {}
        size = 0;
      }
      fs.appendFileSync(file, line);
      size += Buffer.byteLength(line);
    } catch {
      // Logging must never take the app down
    }
  }

  function make(scopeName) {
    return {
      debug: (m, d) => write("debug", scopeName, m, d),
      info: (m, d) => write("info", scopeName, m, d),
      warn: (m, d) => write("warn", scopeName, m, d),
      error: (m, d) => write("error", scopeName, m, d),
      child: (s) => make(s),
      file,
    };
  }
  return make(scope);
}

module.exports = { createLogger, redact };
