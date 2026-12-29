// Ivri Home in Alt+Tab while it's the wallpaper. The wallpaper itself lives
// inside the desktop, so Windows never lists it. This is an invisible
// stand-in window ("Ivri Home") that sits minimized; Alt+Tab and the
// taskbar list it like any app. Picking it shows the desktop, which is Home.
const { app, BrowserWindow } = require("electron");

function createHomeTab({ log, icon, screen, showDesktop }) {
  let tab = null;
  let quitting = false;
  let busy = false;
  app.on("before-quit", () => { quitting = true; });

  // Picked from Alt+Tab or the taskbar: step aside and show the desktop
  // (the helper minimizes this stand-in along with the other windows)
  function picked() {
    if (busy || !tab || tab.isDestroyed()) return;
    busy = true;
    log.info("home tab picked");
    showDesktop();
    setTimeout(() => {
      if (tab && !tab.isDestroyed() && !tab.isMinimized()) tab.minimize();
      busy = false;
    }, 600);
  }

  // It must stay minimized: a restored stand-in gets activated whenever another
  // window closes, and every activation would send you to the desktop
  setInterval(() => {
    if (!busy && tab && !tab.isDestroyed() && tab.isVisible() && !tab.isMinimized()) {
      busy = true;
      tab.minimize();
      setTimeout(() => { busy = false; }, 300);
    }
  }, 5000).unref();

  function open() {
    if (tab && !tab.isDestroyed()) return tab;
    const b = screen.getPrimaryDisplay().workArea;
    tab = new BrowserWindow({
      ...b, title: "Ivri Home", icon, show: false, frame: false, skipTaskbar: false,
      resizable: false, maximizable: false, fullscreenable: false, backgroundColor: "#000000",
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    tab.setMenu(null);
    // Nothing to see: the real Home is the desktop behind it
    tab.setOpacity(0);
    tab.setIgnoreMouseEvents(true);
    tab.loadURL("data:text/html;charset=utf-8,<title>Ivri Home</title>");
    tab.on("page-title-updated", (e) => e.preventDefault());
    tab.on("restore", picked);
    tab.on("focus", () => { if (!tab.isMinimized()) picked(); });
    tab.on("close", (e) => {
      // Closing it from Alt+Tab or the taskbar just puts it back
      if (quitting) return;
      e.preventDefault();
      tab.minimize();
    });
    tab.on("closed", () => { tab = null; });
    tab.minimize();
    log.info("home tab ready");
    return tab;
  }

  function close() {
    if (!tab || tab.isDestroyed()) { tab = null; return; }
    const t = tab;
    tab = null;
    t.removeAllListeners("close");
    t.destroy();
  }

  return { open, close, window: () => tab };
}

module.exports = { createHomeTab };
