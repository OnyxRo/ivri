// Bridge for the find bar view (renderer/find-bar.html)
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ivriFind", {
  query: (q) => ipcRenderer.invoke("find:query", q),
  close: () => ipcRenderer.invoke("find:close"),
  onOpen: (fn) => ipcRenderer.on("find:open", () => fn()),
  onResult: (fn) => ipcRenderer.on("find:result", (_e, r) => fn(r)),
});
