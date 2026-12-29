// Ctrl+F for Ivri windows . The find bar is its
// own small view laid over the top-right of the window, so searching never
// matches the text typed into the bar. It searches whatever the window is
// showing: an app view inside Home, or the window's own page.
const path = require("path");
const { ipcMain, WebContentsView } = require("electron");

const BAR = { width: 360, height: 52, right: 8, top: 4 };
const bars = new Map(); // bar webContents id -> { target() }
let wired = false;

function isFindKey(input) {
  return input.type === "keyDown" && (input.control || input.meta) && !input.alt && !input.shift && String(input.key).toLowerCase() === "f";
}

function wire() {
  if (wired) return;
  wired = true;
  ipcMain.handle("find:query", (e, { text, forward = true, next = false } = {}) => {
    const b = bars.get(e.sender.id);
    if (!b) return;
    const t = b.target();
    const q = String(text || "");
    if (!q) { t.stopFindInPage("clearSelection"); e.sender.send("find:result", { active: 0, matches: 0 }); return; }
    b.hook(t);
    t.findInPage(q, { forward: forward !== false, findNext: !next });
  });
  ipcMain.handle("find:close", (e) => { const b = bars.get(e.sender.id); if (b) b.close(); });
}

// win: the BrowserWindow. pick: returns the webContents shown inside it (an
// app view), or null to search the window's own page.
function attachFind(win, pick = () => null) {
  wire();
  let view = null;
  let shown = false;
  let searched = null;
  const hooked = new WeakSet();

  const target = () => {
    const t = pick();
    return t && !t.isDestroyed() ? t : win.webContents;
  };

  function place() {
    if (!view || win.isDestroyed()) return;
    const [w] = win.getContentSize();
    view.setBounds({ x: Math.max(0, w - BAR.width - BAR.right), y: BAR.top, width: BAR.width, height: BAR.height });
  }

  function ensureView() {
    if (view) return view;
    view = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, "find-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    view.setBackgroundColor("#00000000");
    view.webContents.loadFile(path.join(__dirname, "..", "renderer", "find-bar.html"));
    view.webContents.on("before-input-event", (e, input) => { if (isFindKey(input)) { e.preventDefault(); open(); } });
    bars.set(view.webContents.id, {
      target,
      close,
      hook(t) {
        searched = t;
        if (hooked.has(t)) return;
        hooked.add(t);
        t.on("found-in-page", (_e, r) => {
          if (view && !view.webContents.isDestroyed() && searched === t) view.webContents.send("find:result", { active: r.activeMatchOrdinal, matches: r.matches });
        });
      },
    });
    return view;
  }

  function open() {
    if (win.isDestroyed()) return;
    const v = ensureView();
    // Re-adding puts it above any app view opened since
    win.contentView.addChildView(v);
    place();
    shown = true;
    v.webContents.focus();
    const send = () => v.webContents.send("find:open");
    if (v.webContents.isLoading()) v.webContents.once("did-finish-load", send); else send();
  }

  function close() {
    if (!shown) return;
    shown = false;
    try { if (searched && !searched.isDestroyed()) searched.stopFindInPage("clearSelection"); } catch {}
    if (view && !win.isDestroyed()) {
      win.contentView.removeChildView(view);
      const t = target();
      if (t && !t.isDestroyed()) t.focus();
    }
  }

  const onKey = (e, input) => {
    if (isFindKey(input)) { e.preventDefault(); open(); }
    else if (shown && input.type === "keyDown" && input.key === "Escape") close();
  };
  win.webContents.on("before-input-event", onKey);
  win.on("resize", place);
  win.on("closed", () => { if (view) { bars.delete(view.webContents.id); try { view.webContents.close(); } catch {} } view = null; });

  return {
    open,
    close,
    // Ctrl+F pressed inside an app view opens the bar too
    watch(wc) { wc.on("before-input-event", onKey); },
    // The view being searched is going away or being hidden
    clear() { close(); },
  };
}

module.exports = { attachFind, isFindKey };
