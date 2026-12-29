// Small file helpers shared by the settings store, the data store and the log.
// Pure Node, no Electron, so they run under `node --test`.
const fs = require("fs");
const path = require("path");

// Write a file so readers never see half of it: write a temp file next to
// the target, flush it, then rename over the target. Rename is atomic on the
// same volume on Windows (MoveFileEx with replace) and on POSIX.
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.tmp`;
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    // Windows can refuse the rename for a moment while another process (an
    // antivirus scan, an editor) holds the target open. Retry briefly.
    let done = false;
    for (let i = 0; i < 5 && !done; i++) {
      const until = Date.now() + 20 * (i + 1);
      while (Date.now() < until) { /* short spin, this is rare */ }
      try { fs.renameSync(tmp, file); done = true; } catch {}
    }
    if (!done) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err;
    }
  }
}

// Read JSON, returning `fallback` when the file is missing. A corrupt file is
// moved aside (file.corrupt-<time>) so it can be inspected, and the fallback
// is returned.
function readJSON(file, fallback) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return clone(fallback);
    throw err;
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch {}
    return clone(fallback);
  }
}

function writeJSON(file, data) {
  writeAtomic(file, JSON.stringify(data, null, 2) + "\n");
}

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

module.exports = { writeAtomic, readJSON, writeJSON, clone };
