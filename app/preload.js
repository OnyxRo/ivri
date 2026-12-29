// The bridge between the overlay page and the main process. The page gets
// window.ivri and nothing else from Node or Electron.
//
// App calls follow one convention (see core/ipc.js, which this mirrors;
// a sandboxed preload can't require local files):
//   ivri.apps.call(id, method, ...args)  ->  invoke "app:<id>:<method>"
//   ivri.apps.on(id, event, fn)          <-  main emits "<id>:<event>"
//   ivri.apps.emit(id, event, payload)   ->  main bus "<id>:<event>"
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const ID = /^[a-z][a-z0-9-]{0,31}$/;
const METHOD = /^[a-z][a-zA-Z0-9]{0,47}$/;
const EVENT = /^[a-z][a-zA-Z0-9.-]*$/;

// One listener for every main -> renderer event, fanned out here
const listeners = new Map(); // "<id>:<event>" -> Set(fn)
ipcRenderer.on("ivri:event", (_e, msg) => {
  if (!msg || typeof msg.name !== "string") return;
  const ns = msg.name.slice(0, msg.name.indexOf(":"));
  for (const key of [msg.name, `${ns}:*`]) {
    const set = listeners.get(key);
    if (set) for (const fn of [...set]) { try { fn(msg.payload, msg.name); } catch (err) { console.error(err); } }
  }
});

async function call(id, method, ...args) {
  if (!ID.test(id) && id !== "core") throw new Error(`Bad app id: ${id}`);
  if (!METHOD.test(method)) throw new Error(`Bad method name: ${method}`);
  const reply = await ipcRenderer.invoke(`app:${id}:${method}`, ...args);
  if (reply && reply.ok) return reply.value;
  throw new Error(reply && reply.error ? reply.error : "No reply");
}

function on(id, event, fn) {
  if (!ID.test(id)) throw new Error(`Bad app id: ${id}`);
  if (event !== "*" && !EVENT.test(event)) throw new Error(`Bad event name: ${event}`);
  const key = `${id}:${event}`;
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(fn);
  return () => listeners.get(key)?.delete(fn);
}

function emit(id, event, payload) {
  if (!ID.test(id) || !EVENT.test(event)) throw new Error(`Bad event: ${id}:${event}`);
  ipcRenderer.send("ivri:emit", `${id}:${event}`, payload);
}

contextBridge.exposeInMainWorld("ivri", {
  display: () => ipcRenderer.invoke("ivri:display"),
  cursor: () => ipcRenderer.invoke("ivri:cursor"),
  setInteractive: (on) => ipcRenderer.send("ivri:interactive", !!on),
  focus: () => ipcRenderer.send("ivri:focus"),
  release: () => ipcRenderer.send("ivri:release"),
  setShareable: (on) => ipcRenderer.send("ivri:shareable", !!on),
  onBlur: (fn) => ipcRenderer.on("ivri:blur", fn),
  onDisplayChanged: (fn) => ipcRenderer.on("ivri:display-changed", fn),
  // A fullscreen app took this rail's screen (true) or let it go (false)
  onFullscreen: (fn) => ipcRenderer.on("ivri:fullscreen", (_e, on) => fn(!!on)),
  pathForFile: (fileObj) => webUtils.getPathForFile(fileObj),
  apps: { call, on, emit },
  // Kept so existing debug scripts (IVRI_EVAL) that used ivri.files still work
  files: {
    pick: (filters) => call("files", "pick", filters),
    targets: (file) => call("files", "targets", file),
    convert: (file, ext) => call("files", "convert", file, ext),
    reveal: (file) => call("files", "reveal", file),
    open: (file) => call("files", "open", file),
    view: (file) => call("files", "view", file),
    pathFor: (fileObj) => webUtils.getPathForFile(fileObj),
  },
});
