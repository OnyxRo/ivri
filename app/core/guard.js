// Keeps the UI from vanishing on its own.
//
// - A page that crashes (out of memory is common on this machine) reloads
//   itself, at most a few times a minute so a broken page can't loop.
// - A page that stays frozen for 20s is restarted the same way.
// - A GPU process crash can leave the transparent overlay blank, so the
//   overlay reloads after one.
// - Errors in the main process are logged instead of killing Ivri.
// - The overlay can't be closed by Alt+F4 or a stray close(): only Quit
//   (tray) or a restart closes it.

const RELOADS_PER_MINUTE = 3;

// Pure: should a page that died for `reason` be reloaded, given the times
// (ms) of its recent reloads? Returns { reload, recent } with the trimmed list.
function shouldReload(reason, recent, now) {
  const kept = (recent || []).filter((t) => now - t < 60000);
  if (reason === "clean-exit" || reason === "killed-by-ivri") return { reload: false, recent: kept };
  if (kept.length >= RELOADS_PER_MINUTE) return { reload: false, recent: kept };
  return { reload: true, recent: [...kept, now] };
}

function createGuard({ app, log, getOverlay, now = Date.now }) {
  const history = new WeakMap();
  let quitting = false;
  app.on("before-quit", () => { quitting = true; });

  function revive(wc, reason, what) {
    if (!wc || wc.isDestroyed()) return;
    const step = shouldReload(reason, history.get(wc), now());
    history.set(wc, step.recent);
    if (!step.reload) { log.error("page down, not reloading", { what, reason, reloads: step.recent.length }); return; }
    log.warn("page down, reloading", { what, reason });
    setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 800);
  }

  // Every page Ivri creates: windows, Home's app views, hidden helpers
  app.on("web-contents-created", (_e, wc) => {
    const what = () => { try { return wc.getTitle() || wc.getURL().split(/[?#]/)[0].split("/").slice(-2).join("/"); } catch { return "page"; } };
    wc.on("render-process-gone", (_ev, d) => { if (!quitting) revive(wc, d.reason, what()); });
    let frozen = null;
    wc.on("unresponsive", () => {
      log.warn("page not responding", { what: what() });
      clearTimeout(frozen);
      frozen = setTimeout(() => {
        if (wc.isDestroyed() || quitting) return;
        log.warn("page frozen for 20s, restarting it", { what: what() });
        try { wc.forcefullyCrashRenderer(); } catch {}
        revive(wc, "frozen", what());
      }, 20000);
    });
    wc.on("responsive", () => { clearTimeout(frozen); frozen = null; });
  });

  app.on("child-process-gone", (_e, d) => {
    if (quitting) return;
    log.warn("helper process gone", { type: d.type, reason: d.reason, name: d.name });
    if (d.type === "GPU") {
      const w = getOverlay();
      if (w && !w.isDestroyed()) setTimeout(() => { if (!w.isDestroyed()) w.webContents.reload(); }, 1500);
    }
  });

  process.on("uncaughtException", (err) => log.error("main process error", { error: err && err.stack || String(err) }));
  process.on("unhandledRejection", (err) => log.error("main process rejection", { error: err && err.stack || String(err) }));

  // The overlay window only closes when Ivri quits
  function protect(win) {
    win.on("close", (e) => {
      if (quitting) return;
      e.preventDefault();
      log.info("kept the overlay open (close without quit)");
    });
  }

  // Every 15s: the overlay exists, is on top, and is showing unless the user hid it
  function watch({ isHiddenByUser, recreate }) {
    const t = setInterval(() => {
      if (quitting) return;
      const w = getOverlay();
      if (!w || w.isDestroyed()) { log.warn("overlay window missing, making a new one"); recreate(); return; }
      if (w.webContents.isCrashed()) { revive(w.webContents, "crashed", "overlay"); return; }
      if (!w.isVisible() && !isHiddenByUser()) { log.warn("overlay was hidden, showing it again"); w.showInactive(); }
      if (!w.isAlwaysOnTop()) w.setAlwaysOnTop(true, "pop-up-menu");
    }, 15000);
    t.unref?.();
    return () => clearInterval(t);
  }

  return { protect, watch, isQuitting: () => quitting };
}

module.exports = { createGuard, shouldReload, RELOADS_PER_MINUTE };
