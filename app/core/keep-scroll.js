// Reload a page and put you back where you were: the window's scroll plus
// every scrolled box inside it (apps like Actual and Paperless scroll an
// inner panel, not the page). Single-page apps draw their lists a moment
// after loading, so restoring retries for a few seconds until each box is
// tall enough, and stops as soon as you scroll or type yourself.

// Runs in the page: remember each scrolled element by a tag/nth-of-type path
const SAVE = `(() => {
  const pathOf = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      let i = 1;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === n.tagName) i++;
      parts.unshift(n.tagName.toLowerCase() + ":nth-of-type(" + i + ")");
    }
    return "html > " + parts.join(" > ");
  };
  const boxes = [];
  for (const el of document.querySelectorAll("body *")) {
    if (el.scrollTop > 0 || el.scrollLeft > 0) boxes.push({ sel: pathOf(el), top: el.scrollTop, left: el.scrollLeft });
  }
  return { x: window.scrollX, y: window.scrollY, boxes };
})()`;

// Runs in the page: put what it can back, report whether everything landed
const restoreScript = (state) => `(() => {
  const s = ${JSON.stringify(state)};
  // You scrolled yourself since the reload: stop moving things
  if (!window.__ivriKeepScroll) {
    window.__ivriKeepScroll = { touched: false };
    const mark = () => { window.__ivriKeepScroll.touched = true; };
    for (const ev of ["wheel", "mousedown", "touchstart"]) window.addEventListener(ev, mark, { capture: true, passive: true, once: true });
  }
  if (window.__ivriKeepScroll.touched) return true;
  const near = (a, b) => Math.abs(a - b) < 2;
  let done = true;
  if (s.x || s.y) {
    window.scrollTo(s.x, s.y);
    if (!near(window.scrollY, s.y) || !near(window.scrollX, s.x)) done = false;
  }
  for (const b of s.boxes) {
    const el = document.querySelector(b.sel);
    if (!el) { done = false; continue; }
    el.scrollTop = b.top; el.scrollLeft = b.left;
    if (!near(el.scrollTop, b.top) || !near(el.scrollLeft, b.left)) done = false;
  }
  return done;
})()`;

async function reloadKeepingScroll(wc, { log, tryMs = 8000 } = {}) {
  if (!wc || wc.isDestroyed()) return;
  let state = null;
  try { state = await wc.executeJavaScript(SAVE, true); } catch {}
  wc.reload();
  if (!state || (!state.x && !state.y && !state.boxes.length)) return;

  let stopped = false;
  const stop = () => { stopped = true; };
  // You typed after the reload: leave the page alone (scrolling and clicks
  // are caught inside the page by restoreScript)
  const onInput = (_e, input) => { if (input.type === "keyDown") stop(); };
  wc.once("did-finish-load", async () => {
    wc.on("before-input-event", onInput);
    const until = Date.now() + tryMs;
    while (!stopped && !wc.isDestroyed() && Date.now() < until) {
      let ok = false;
      try { ok = await wc.executeJavaScript(restoreScript(state), true); } catch {}
      if (ok) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!wc.isDestroyed()) wc.removeListener("before-input-event", onInput);
    if (log) log.info("reloaded keeping scroll", { boxes: state.boxes.length, y: state.y });
  });
}

// Ctrl+R (or F5) on a page: reload it in place instead of Electron's default
function isReloadKey(input) {
  if (input.type !== "keyDown") return false;
  const k = String(input.key).toLowerCase();
  return (k === "r" && (input.control || input.meta) && !input.shift && !input.alt) || (k === "f5" && !input.control);
}

module.exports = { reloadKeepingScroll, isReloadKey, SAVE, restoreScript };
