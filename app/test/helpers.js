// Shared test helpers: temp folders and fake Electron pieces.
const fs = require("fs");
const os = require("os");
const path = require("path");

function tmpdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Enough of ipcMain for the platform: handle/removeHandler/on, plus invoke()
// and send() so tests can play the renderer.
function fakeIpc() {
  const handlers = new Map(), listeners = new Map();
  return {
    handle(ch, fn) {
      if (handlers.has(ch)) throw new Error(`Attempted to register a second handler for '${ch}'`);
      handlers.set(ch, fn);
    },
    removeHandler(ch) { handlers.delete(ch); },
    on(ch, fn) { listeners.set(ch, [...(listeners.get(ch) || []), fn]); },
    async invoke(ch, ...args) {
      const fn = handlers.get(ch);
      if (!fn) throw new Error(`No handler for ${ch}`);
      return fn({}, ...args);
    },
    send(ch, ...args) { for (const fn of listeners.get(ch) || []) fn({}, ...args); },
    channels: () => [...handlers.keys()].sort(),
  };
}

function fakeWindow() {
  const sent = [];
  return { sent, isDestroyed: () => false, webContents: { send: (ch, msg) => sent.push({ ch, msg }) } };
}

function fakeShell() {
  const opened = [];
  return {
    opened,
    openExternal: async (url) => { opened.push(url); },
    openPath: async (p) => { opened.push(p); return ""; },
    showItemInFolder: (p) => { opened.push(`reveal:${p}`); },
  };
}

module.exports = { tmpdir, fakeIpc, fakeWindow, fakeShell };
