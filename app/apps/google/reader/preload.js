// Bridge for the mail reader, shown inside Ivri Home (core/home.js LOCAL).
// Everything goes through Home's allow list (HOME_CALLS), the same calls
// Home's own page may make.
const { contextBridge, ipcRenderer } = require("electron");
const { framePage } = require("../message");

const call = (app, method, ...args) => ipcRenderer.invoke("home:call", app, method, ...args);

contextBridge.exposeInMainWorld("mail", {
  message: (threadId) => call("google", "message", threadId),
  attachment: (messageId, attachmentId, filename, mode) => call("google", "attachment", messageId, attachmentId, filename, mode),
  archive: (threadId) => call("google", "archive", [threadId]),
  unarchive: (threadId) => call("google", "unarchive", [threadId]),
  markRead: (threadId) => call("google", "markRead", [threadId], true),
  compose: (to, opts) => call("google", "compose", to, opts),
  openInGmail: (threadId) => call("google", "openThread", threadId),
  // Home switches to another of its tools
  enter: (id, sub) => ipcRenderer.invoke("home:enter", id, sub),
  // The page for the sandboxed body frame (message.js: no scripts, images by choice)
  framePage: (html, images) => framePage(String(html || ""), { images: !!images }),
  // Another email to show, when Home opens the reader on a different one
  onShow: (fn) => ipcRenderer.on("local:show", (_e, id) => fn(String(id || ""))),
});
