// Bridge for the Infrastructure page inside Ivri Home
const { contextBridge, ipcRenderer } = require("electron");

async function call(method, ...args) {
  const r = await ipcRenderer.invoke(`app:infrastructure:${method}`, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}
contextBridge.exposeInMainWorld("infra", Object.fromEntries(["list", "guide", "setUp", "setSwitch"].map((m) => [m, (...a) => call(m, ...a)])));
