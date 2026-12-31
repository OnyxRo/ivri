// Runs the Beacon Hill Data queries off the main thread. node:sqlite is
// synchronous, and the bill index takes a few seconds to build.
const { parentPort, workerData } = require("worker_threads");
const { DatabaseSync } = require("node:sqlite");
const { create } = require("./queries");

let q = null;
let openError = null;
try {
  const db = new DatabaseSync(workerData.file, { readOnly: true });
  q = create(db, { file: workerData.file });
} catch (err) {
  openError = err.message;
}

parentPort.on("message", ({ id, method, args }) => {
  try {
    if (!q) throw new Error(openError || "Database not open");
    if (method.startsWith("_") || typeof q[method] !== "function") throw new Error(`Unknown query ${method}`);
    parentPort.postMessage({ id, result: q[method](args || {}) });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message });
  }
});

// Warm the bill index so the first screen is quick
if (q && workerData.kind !== "money") setTimeout(() => { try { q._index(); } catch {} parentPort.postMessage({ ready: true }); }, 0);
