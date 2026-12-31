// Bridge for Ivri Home (home/index.html) running inside the Ivri app.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ivriHome", {
  openApp: (id, sub) => ipcRenderer.invoke("home:open-app", id, sub),
  installed: (id) => ipcRenderer.invoke("home:installed", id),
  closeApp: () => ipcRenderer.invoke("home:close-app"),
  popOut: () => ipcRenderer.invoke("home:pop-out"),
  reloadApp: () => ipcRenderer.invoke("home:reload-app"),
  restart: () => ipcRenderer.invoke("home:restart"),
  openBeacon: (target) => ipcRenderer.invoke("beacon:open", target),
  onStatus: (fn) => ipcRenderer.on("home:status", (_e, msg) => fn(msg)),
  call: (app, method, ...args) => ipcRenderer.invoke("home:call", app, method, ...args),
  openPanel: (id) => ipcRenderer.invoke("home:panel", id),
  typeToAsk: (text) => ipcRenderer.send("home:type-to-ask", text),
  winApps: () => ipcRenderer.invoke("home:win-apps"),
  launch: (id) => ipcRenderer.invoke("home:launch", id),
  external: (url) => ipcRenderer.invoke("home:external", url),
  quickAssist: () => ipcRenderer.invoke("home:quick-assist"),
  copy: (text) => ipcRenderer.invoke("home:copy", text),
  onEvent: (fn) => ipcRenderer.on("home:event", (_e, name, payload) => fn(name, payload)),
});
