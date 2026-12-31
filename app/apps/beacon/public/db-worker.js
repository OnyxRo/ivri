// Runs Public Data queries off the main thread (node:sqlite is synchronous).
const { parentPort, workerData } = require("worker_threads");
const { openAll, loadTabs, makeRunner } = require("./db");

let d = null, run = null, openError = null;
try {
  d = openAll(workerData.dir);
  run = makeRunner(d, loadTabs());
} catch (err) {
  openError = err.message;
}

parentPort.on("message", ({ id, method, args }) => {
  try {
    if (method === "_info") {
      parentPort.postMessage({ id, result: { dir: workerData.dir, present: d ? d.present : [], missing: d ? d.missing : [], error: openError } });
      return;
    }
    if (!run) throw new Error(openError || "Databases not open");
    parentPort.postMessage({ id, result: run(method, args) });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message });
  }
});
parentPort.postMessage({ ready: true });
