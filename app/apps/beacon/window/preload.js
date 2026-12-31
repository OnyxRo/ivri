// Bridge for the Beacon Hill Data window
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("beacon", {
  q: (method, args) => ipcRenderer.invoke("beacon:query", method, args),
  tracked: () => ipcRenderer.invoke("beacon:tracked"),
  track: (id, on, note) => ipcRenderer.invoke("beacon:track", id, on, note),
  external: (url) => ipcRenderer.invoke("beacon:external", url),
  photos: (codes) => ipcRenderer.invoke("beacon:photos", codes),
  myReps: () => ipcRenderer.invoke("beacon:myreps"),
  setMyReps: (next) => ipcRenderer.invoke("beacon:set-myreps", next),
  exportFile: (name, text) => ipcRenderer.invoke("beacon:export", name, text),
  reveal: (file) => ipcRenderer.invoke("beacon:reveal", file),
  onGoto: (fn) => ipcRenderer.on("beacon:goto", (_e, t) => fn(t)),
  // My Network: People contacts on the network map, and opening one in People
  myNetwork: (args) => ipcRenderer.invoke("beacon:my-network", args),
  openContact: (id) => ipcRenderer.invoke("beacon:open-contact", id),
  // The data itself: is it here, get it, how big it is (getdata.js)
  data: (what) => ipcRenderer.invoke("beacon:data", what),
  dataSize: () => ipcRenderer.invoke("beacon:data-size"),
  geocode: (text) => ipcRenderer.invoke("beacon:geocode", text),
  copy: (text) => ipcRenderer.invoke("beacon:copy", text),
  // "google" (Google Calendar in the browser), "ics" (save a file) or "testimony"
  hearingAction: (id, action) => ipcRenderer.invoke("beacon:hearing-action", id, action),
});

// Public data tabs (elections, budgets, Boston, Congress...) run on their own
// worker over every Datasette database. The tab scripts call window.atlasHost.
contextBridge.exposeInMainWorld("atlasHost", {
  q: (method, args) => ipcRenderer.invoke("beacon:pd-query", method, args),
  info: () => ipcRenderer.invoke("beacon:pd-info"),
  tabs: () => ipcRenderer.invoke("beacon:pd-tabs"),
  external: (url) => ipcRenderer.invoke("beacon:external", url),
});
