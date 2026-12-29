// Ivri overlay renderer: floating capsule, pull-out tabs, panels, the
// and the live screen backdrop that the liquid glass refracts.
// The tools come from the app registry (see renderer/apps.js and
// ARCHITECTURE.md); nothing here knows what a particular panel does.
(async () => {
const $ = (id) => document.getElementById(id);
const rail = $("rail"), tab = $("tab"), tc = tab.querySelector(".tc"), panel = $("panel");
const video = $("screen"), backdrop = $("backdrop");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const darkTheme = matchMedia("(prefers-color-scheme: dark)");
const env = new URLSearchParams(location.search);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const core = (method, ...args) => window.ivri.apps.call("core", method, ...args);

// ---------- Apps from the registry ----------
let MANIFESTS = [];
try {
  MANIFESTS = await window.IvriApps.load();
} catch (err) {
  console.error("Ivri: couldn't load apps", err);
}
const TOOLS = MANIFESTS.filter((m) => m.slot === "tools");
const CORNER = MANIFESTS.find((m) => m.slot === "corner") || null;
// Below the Ask sparkle (Settings)
const BOTTOM = MANIFESTS.filter((m) => m.slot === "bottom");
const byId = (id) => MANIFESTS.find((m) => m.id === id);
let SETTINGS = { values: {}, secretsSet: {} };
try { SETTINGS = await core("settings"); } catch {}
let FULL_APPS = [];
try { FULL_APPS = await core("fullApps"); } catch {}

const S = { hover: null, panel: null, tucked: true, locked: null };
// A panel stays open when you click elsewhere while the lock in its header is
// on. A lock lasts until the panel closes. A sticky panel (Ask) opens locked,
// unless you left it unlocked last time.
const stays = (id) => !!id && S.locked === id;
const unlockKey = (id) => `ivri.unlocked.${id}`;
const opensLocked = (id) => !!byId(id)?.panel.sticky && localStorage.getItem(unlockKey(id)) !== "1";
function toggleLock() {
  const id = S.panel;
  if (!id) return;
  S.locked = S.locked === id ? null : id;
  if (byId(id)?.panel.sticky) {
    if (S.locked) localStorage.removeItem(unlockKey(id));
    else localStorage.setItem(unlockKey(id), "1");
  }
  paintLock();
}

// ---------- Rail ----------
const btns = {};
function railButton(t) {
  const b = document.createElement("button");
  b.className = "rbtn"; b.type = "button"; b.dataset.id = t.id; b.setAttribute("aria-label", t.label);
  b.innerHTML = t.iconImage ? `<img class="rimg" src="${esc(t.iconImage)}" alt="">` : `<i class="ph-light ph-${t.icon}"></i>`;
  b.addEventListener("pointerenter", () => hoverTool(t.id));
  // Apps with a click action (smry reloads) run it right away; the hover tab
  // still opens their panel if they have one. Apps with a double-click action
  // (Bookmarks saves) open the panel on a single click.
  b.addEventListener("click", (e) => {
    if (t.id === "chat") return sparkleClick();
    if (t.dblclick) return clickOrDouble(e, t, () => togglePanel(t.id));
    return t.click ? runAction(t) : togglePanel(t.id);
  });
  btns[t.id] = b;
  return b;
}
TOOLS.forEach((t) => { const li = document.createElement("li"); li.appendChild(railButton(t)); $("tools").appendChild(li); });
if (CORNER) $("corner").appendChild(railButton(CORNER));
BOTTOM.forEach((t) => $("corner").appendChild(railButton(t)));
// The mountain above the tools opens Ivri Home
$("homeBtn").addEventListener("click", () => window.ivri.apps.emit("core", "home", {}));
// 290px holds the mark, four tools and the corner button; each extra tool adds a row
const RAIL_H = 290 + (TOOLS.length - 4) * 44 - (CORNER ? 0 : 44) + BOTTOM.length * 44;
rail.style.height = RAIL_H + "px";

// ---------- Geometry ----------
const RAIL_EDGE = 52, PANEL_LEFT = 60, GAP = 8;
const handle = $("handle");
function layout() {
  const top = Math.round((innerHeight - RAIL_H) / 2);
  rail.style.top = top + "px";
  handle.style.top = top + RAIL_H / 2 - 28 + "px";
}

// ---------- Tuck away ----------
// At rest only a thin handle shows at the screen edge. Pushing the pointer to
// the left edge near it slides the capsule out; it tucks back in once the
// pointer has been away for a moment and no panel is open.
document.body.classList.add("tucked");
let tuckTimer = null;
function reveal() {
  clearTimeout(tuckTimer);
  if (!S.tucked) return;
  S.tucked = false;
  document.body.classList.remove("tucked");
  if (typeof refreshStates === "function") refreshStates();
}
function tuck() {
  if (S.panel || S.tucked) return;
  hideTab(true);
  S.tucked = true;
  document.body.classList.add("tucked");
}
// Where the capsule sits when it's out, ignoring the slide transform
function railHome() {
  const l = rail.offsetLeft, t = rail.offsetTop;
  return { left: l, top: t, right: l + rail.offsetWidth, bottom: t + rail.offsetHeight };
}
function rect(el) { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }
// An extra rail (a second screen's) docks on its own screen: its slide says which display it's on
const EXTRA = env.has("extra");
const isDocked = (m) => !!(m && m.panel.dock && SETTINGS.values["ask.dock"] !== false);
let myDisplay = null;
const readDisplay = () => { if (EXTRA && window.ivri) window.ivri.display().then((d) => { myDisplay = d && d.id; }).catch(() => {}); };
readDisplay();
const slideMsg = (p) => ({ ...p, display: EXTRA ? myDisplay : null });
function panelBox(id) {
  const m = byId(id);
  // Docked (Ask): its share of the screen, right of the capsule. The strip
  // main reserves ends exactly at its right edge, so the next window touches it.
  if (isDocked(m)) {
    return { left: PANEL_LEFT, top: GAP, w: Math.round(innerWidth * m.panel.dock), h: innerHeight - GAP * 2 };
  }
  const w = m?.panel.width || 320;
  return { left: PANEL_LEFT, top: GAP, w, h: innerHeight - GAP * 2 };
}
const F = 10; // fillet size where the tab meets the capsule
function tabPath(w, h, close = true) {
  const f = F, r = 10;
  return `M0,0 Q0,${f} ${f},${f} L${w - r},${f} Q${w},${f} ${w},${f + r} L${w},${f + h - r} Q${w},${f + h} ${w - r},${f + h} L${f},${f + h} Q0,${f + h} 0,${f * 2 + h}` + (close ? " Z" : "");
}

// ---------- Hover tab ----------
let hideTimer = null;
function hoverTool(id) {
  clearTimeout(hideTimer);
  if (S.panel || S.hover === id) return;
  const first = !S.hover;
  S.hover = id;
  Object.values(btns).forEach((b) => b.classList.toggle("is-hot", b.dataset.id === id));
  placeTab(byId(id), first);
  capture.active();
}

function placeTab(t, first) {
  tc.innerHTML = `<div class="tab-label"><b>${esc(t.label)}</b><span>${esc(t.secondary)}</span><i class="ph-light ph-caret-right"></i></div>`;
  tc.style.top = F + "px";
  if (!first) { tc.classList.add("swap"); requestAnimationFrame(() => tc.classList.remove("swap")); }
  tab.classList.add("is-shown");
  const w = Math.ceil(tc.firstElementChild.offsetWidth), h = Math.ceil(tc.firstElementChild.offsetHeight);
  const b = rect(btns[t.id]);
  const top = Math.max(4, Math.min(innerHeight - h - 2 * F - 4, b.y + b.h / 2 - h / 2 - F));
  Object.assign(tab.style, { left: RAIL_EDGE - 1 + "px", top: top + "px", width: w + "px", height: h + 2 * F + "px", clipPath: `path("${tabPath(w, h)}")` });
  tab.querySelectorAll("path").forEach((p) => { p.style.d = `path("${tabPath(w, h, false)}")`; });
  tab.dataset.body = JSON.stringify({ x: RAIL_EDGE, y: top + F, w, h });
  if (first) {
    tab.animate(reduced
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [
          { transform: "translateX(-40%) scaleX(0.25) scaleY(0.55)", opacity: 0.2 },
          { transform: "translateX(1%) scaleX(1.06) scaleY(0.96)", opacity: 1, offset: 0.62 },
          { transform: "none", opacity: 1 },
        ], { duration: reduced ? 140 : 440, easing: "cubic-bezier(.2,.8,.2,1)" });
    tc.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], { duration: 360 });
  }
}

function hideTab(instant) {
  if (!S.hover) return;
  S.hover = null;
  Object.values(btns).forEach((b) => b.classList.remove("is-hot"));
  capture.active();
  if (instant) { tab.classList.remove("is-shown"); return; }
  const a = tab.animate(reduced
    ? [{ opacity: 1 }, { opacity: 0 }]
    : [{ transform: "none", opacity: 1 }, { transform: "translateX(-30%) scaleX(0.3) scaleY(0.8)", opacity: 0 }],
    { duration: 170, easing: "cubic-bezier(.4,0,1,1)" });
  a.onfinish = () => { if (!S.hover) tab.classList.remove("is-shown"); };
}
function scheduleHide() { clearTimeout(hideTimer); hideTimer = setTimeout(() => hideTab(), 180); }
rail.addEventListener("pointerleave", scheduleHide);
rail.addEventListener("pointerenter", () => clearTimeout(hideTimer));
tab.addEventListener("pointerenter", () => clearTimeout(hideTimer));
tab.addEventListener("pointerleave", scheduleHide);
tab.addEventListener("click", (e) => {
  if (!S.hover) return;
  const m = byId(S.hover);
  if (m && m.dblclick) { const id = S.hover; return clickOrDouble(e, m, () => openPanel(id)); }
  if (m && m.click && !m.panel.script) return runAction(m);
  openPanel(S.hover);
});

// A single click waits a moment in case a second one follows: a double click
// runs the app's double-click action, a single click runs single()
const DOUBLE_MS = 260;
let pendingSingle = null;
function clickOrDouble(e, m, single) {
  clearTimeout(pendingSingle);
  pendingSingle = null;
  if (e.detail >= 2) return runAction(m, m.dblclick);
  pendingSingle = setTimeout(() => { pendingSingle = null; single(); }, DOUBLE_MS);
}

// Run an app's click action and say how it went, on the tab if it's out
async function runAction(m, method = m.click) {
  const b = btns[m.id];
  let r;
  try { r = await window.ivri.apps.call(m.id, method); } catch (err) { r = { ok: false, message: err.message }; }
  if (!r || typeof r !== "object") r = { ok: true };
  if (r.ok) flashIcon(m.id);
  else if (b) { b.classList.remove("nope"); void b.offsetWidth; b.classList.add("nope"); }
  if (r.message) tabSay(m.id, r.message);
}
function tabSay(id, text) {
  if (S.hover !== id) return;
  const span = tc.querySelector(".tab-label span");
  if (!span) return;
  span.textContent = text;
  clearTimeout(tabSay._t);
  // Re-measure so the tab grows to fit the message, then go back after a moment
  placeTab({ ...byId(id), secondary: text }, false);
  tabSay._t = setTimeout(() => { if (S.hover === id) placeTab(byId(id), false); }, 2200);
}

// ---------- Notification dots ----------
// 6px accent dot, one 600ms scale pulse when it arrives, no counts, cleared
// when the panel opens. State lives in main (core/notify.js).
function showDot(id, on, pulse) {
  const b = btns[id];
  if (!b) return;
  let dot = b.querySelector(".dot");
  if (!on) { dot?.remove(); return; }
  if (!dot) { dot = document.createElement("span"); dot.className = "dot"; b.appendChild(dot); }
  if (pulse && !reduced) dot.animate([{ transform: "scale(1)" }, { transform: "scale(1.8)" }, { transform: "scale(1)" }], { duration: 600, easing: "cubic-bezier(.3,.7,.4,1)" });
}
window.ivri.apps.on("core", "dot", ({ id, on, pulse }) => {
  if (on && S.panel === id) { core("clearDot", id); return; }
  showDot(id, on, pulse);
});
core("dots").then((ids) => ids.forEach((id) => showDot(id, true, false))).catch(() => {});

// The capsule icon fills with accent for 1.2s (after saving a bookmark, say)
// The icon swaps to its filled weight for that moment, then back to whatever
// its lasting state is (filled when the page is saved, light otherwise).
function flashIcon(id) {
  const b = btns[id];
  if (!b) return;
  b.classList.add("flash");
  paintIcon(id, true);
  clearTimeout(b._flash);
  b._flash = setTimeout(() => { b.classList.remove("flash"); paintIcon(id); }, 1200);
}
const iconFilled = {}; // lasting state per app, from its manifest "state" method
function paintIcon(id, force) {
  const b = btns[id];
  const i = b && b.querySelector("i");
  if (!i) return;
  const fill = force || iconFilled[id];
  const active = b.classList.contains("is-active");
  i.classList.toggle("ph-fill", !!fill);
  i.classList.toggle("ph", !fill && active);
  i.classList.toggle("ph-light", !fill && !active);
  b.classList.toggle("filled", !!fill);
}
// While the capsule is out, ask apps with a "state" method how their icon
// should look (Bookmarks: is the page you're on already saved?)
const STATEFUL = MANIFESTS.filter((m) => m.state);
async function refreshStates() {
  for (const m of STATEFUL) {
    try {
      const r = await window.ivri.apps.call(m.id, m.state);
      iconFilled[m.id] = !!(r && r.filled);
    } catch { iconFilled[m.id] = false; }
    if (!btns[m.id]?.classList.contains("flash")) paintIcon(m.id);
  }
}
if (STATEFUL.length) setInterval(() => { if (!S.tucked) refreshStates(); }, 3000);

// ---------- Panels ----------
// slot.mounted is { id, def, handle, body, ctx, offs }
const MAIN = { el: panel, mounted: null };

function panelHTML(m) {
  const links = m.fullApps.map((k) => FULL_APPS.find((f) => f.key === k)).filter((f) => f && f.url);
  const full = links.length
    ? `<button class="ibtn" data-full="${esc(links[0].key)}" aria-label="Open ${esc(links[0].label)}" title="Open ${esc(links[0].label)}"><i class="ph-light ph-arrow-square-out"></i></button>`
    : "";
  const more = links.slice(1).map((f) => `<button class="link" data-full="${esc(f.key)}">Open ${esc(f.label)}</button>`).join("");
  const lock = `<button class="ibtn p-lock" data-lock aria-pressed="false" aria-label="Keep open" title="Keep open when you click elsewhere"><i class="ph-light ph-lock-simple-open"></i></button>`;
  return `<div class="p-head"><h2>${esc(m.title)}</h2><div class="p-extra"></div>${full}${lock}<button class="ibtn" data-close aria-label="Close"><i class="ph-light ph-x"></i></button></div>` +
    `<div class="p-body"></div>` +
    (m.panel.footer != null || more ? `<div class="p-foot"><span>${esc(m.panel.footer || "")}</span><span class="p-foot-acts">${more}</span></div>` : "");
}

function makeContext(m, options, slot) {
  const offs = [];
  const head = slot.el.querySelector(".p-head"), foot = slot.el.querySelector(".p-foot");
  const ctx = {
    id: m.id,
    manifest: m,
    options: options || {},
    headEl: head,
    footerEl: foot,
    settings: () => SETTINGS.values,
    call: (method, ...args) => window.ivri.apps.call(m.id, method, ...args),
    // "event" for this app's own events, "<ns>:event" for another namespace
    on: (event, fn) => {
      const [ns, name] = event.includes(":") ? event.split(":") : [m.id, event];
      const off = window.ivri.apps.on(ns, name, fn);
      offs.push(off);
      return off;
    },
    emit: (event, payload) => window.ivri.apps.emit(m.id, event, payload),
    headExtra: (html) => { head.querySelector(".p-extra").innerHTML = html; },
    // Change the panel title, for example "People (816)"
    setTitle: (text) => { const h = head.querySelector("h2"); if (h) h.textContent = text; },
    // Replaces what the app put in its footer before, so calling it again doesn't add a second set
    footer: (html) => {
      if (!foot) return;
      let own = foot.querySelector(".p-foot-own");
      if (!own) { own = document.createElement("span"); own.className = "p-foot-own"; own.style.display = "contents"; foot.querySelector(".p-foot-acts").prepend(own); }
      own.innerHTML = html;
    },
    beforeDialog: () => { dialogOpen = true; },
    afterDialog: () => { dialogOpen = false; focusAskedAt = performance.now(); window.ivri?.focus(); },
    close: () => closePanel(),
    openApp: (id, opts) => openPanel(id, opts),
    openFullApp: (key) => core("openFullApp", key),
    flashIcon: () => flashIcon(m.id),
    log: (level, msg, data) => core("log", level, `${m.id}: ${msg}`, data).catch(() => {}),
  };
  return { ctx, offs };
}

// Panels with "keepAlive" in their manifest (Ask) keep their content while
// closed: the terminal and the chat stay as they were and keep hearing their
// events, so opening again only has to slide, with nothing to rebuild.
const kept = {}; // id -> { mounted, nodes }
const keepsAlive = (m) => !!(m && m.panel && m.panel.keepAlive);
function park(slot) {
  const cur = slot.mounted;
  if (!cur) return;
  const nodes = [...slot.el.childNodes];
  nodes.forEach((n) => n.remove());
  kept[cur.id] = { mounted: cur, nodes };
  try { cur.handle?.hidden?.(); } catch (err) { console.error(err); }
  window.ivri.apps.emit("core", "panel", { id: cur.id, open: false, reduced });
  slot.mounted = null;
}
// Main pushes other windows aside while a panel is open (overlay.squeeze),
// but not while the teleprompter's reading view is up: it stays where it is
const squeezes = () => !window.IvriPrompter?.isOpen?.();
// Closing or replacing the panel: keep-alive panels are parked, the rest unmount
function letGo(slot) {
  if (!slot.mounted) return;
  if (keepsAlive(byId(slot.mounted.id))) park(slot); else unmount(slot);
}
function restore(id, options, slot = MAIN) {
  const k = kept[id];
  delete kept[id];
  slot.el.replaceChildren(...k.nodes);
  slot.mounted = k.mounted;
  window.ivri.apps.emit("core", "panel", { id, open: true, reduced, squeeze: squeezes() });
  const h = k.mounted.handle;
  try { h?.shown?.(); if (options) h?.receive?.(options); } catch (err) { console.error(err); }
}

function unmount(slot) {
  const cur = slot.mounted;
  if (!cur) return;
  const { def, handle: h, body, ctx, offs, id } = cur;
  try { def.unmount?.(h, body, ctx); } catch (err) { console.error(err); }
  offs.forEach((off) => off());
  window.ivri.apps.emit("core", "panel", { id, open: false, reduced });
  slot.mounted = null;
}

async function mountApp(m, options, slot = MAIN) {
  const body = slot.el.querySelector(".p-body");
  const def = window.IvriApps.get(m.id);
  if (!def) { body.innerHTML = `<p class="empty">${esc(m.label)} didn't load</p>`; return; }
  const { ctx, offs } = makeContext(m, options, slot);
  const rec = { id: m.id, def, body, ctx, offs, handle: null };
  slot.mounted = rec;
  window.ivri.apps.emit("core", "panel", { id: m.id, open: true, reduced, squeeze: squeezes() });
  try {
    // Set on the record itself, so a panel parked before its mount finished keeps its handle
    rec.handle = await def.mount(body, ctx);
  } catch (err) {
    console.error(err);
    body.innerHTML = `<p class="empty">${esc(m.label)} ran into a problem</p>`;
    ctx.log("error", "mount failed", { error: err.message });
  }
}

function setActive() {
  Object.entries(btns).forEach(([k, b]) => {
    const on = k === S.panel;
    b.classList.toggle("is-active", on);
    paintIcon(k);
  });
}

// `from` is the rect the panel grows out of; by default the tab or the icon
function openPanel(id, options, from) {
  const m = byId(id);
  if (!m) return;
  if (S.panel === id && MAIN.mounted) {
    // Ask ready to type (its shortcut, or keys typed on Home) also needs the keyboard
    if (options && options.typing) { focusAskedAt = performance.now(); window.ivri?.focus(); }
    if (options) MAIN.mounted.handle?.receive?.(options);
    return;
  }
  S.locked = opensLocked(id) ? id : null;
  if (MAIN.mounted) letGo(MAIN); // also one still sliding back in
  if (S.panel) { S.panel = null; panel.classList.remove("is-open"); }
  stopSlide();
  reveal();
  const box = panelBox(id);
  let o = from;
  if (!o && S.hover === id && tab.dataset.body) o = JSON.parse(tab.dataset.body);
  else if (!o && btns[id]) { const b = rect(btns[id]); o = { x: box.left, y: b.y, w: 0, h: b.h }; }
  else if (!o) o = { x: box.left, y: box.top + 40, w: 0, h: 40 };
  hideTab(true);
  S.panel = id;
  document.body.classList.add("has-panel");
  setActive();
  showDot(id, false);
  core("clearDot", id).catch(() => {});
  Object.assign(panel.style, { left: box.left + "px", top: box.top + "px", width: box.w + "px", height: box.h + "px" });
  panel.getAnimations().forEach((x) => x.cancel()); // a slide back that was still running
  const fresh = !kept[id];
  if (fresh) panel.innerHTML = panelHTML(m);
  else restore(id, options);
  panel.classList.add("is-open");
  if (isDocked(m) && !reduced) slideOut(id);
  else {
    const fromClip = `inset(${o.y - box.top}px ${Math.max(0, box.w - (o.x - box.left + o.w))}px ${Math.max(0, box.top + box.h - (o.y + o.h))}px ${Math.max(0, o.x - box.left)}px round ${from ? 20 : 10}px)`;
    const grow = from ? 240 : 300;
    panel.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ clipPath: fromClip }, { clipPath: "inset(0 round 22px)" }],
      { duration: reduced ? 160 : grow, easing: "cubic-bezier(.2,.8,.2,1)" });
    [...panel.children].forEach((c, i) =>
      c.animate([{ opacity: 0, transform: reduced ? "none" : "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 220, delay: (from ? 60 : 90) + i * 30, fill: "backwards" }));
  }
  if (fresh) {
    panel.querySelector("[data-close]").addEventListener("click", closePanel);
    const lockBtn = panel.querySelector("[data-lock]");
    if (lockBtn) lockBtn.addEventListener("click", toggleLock);
    panel.querySelectorAll("[data-full]").forEach((b) => b.addEventListener("click", () => core("openFullApp", b.dataset.full).catch((err) => console.warn(err.message))));
  }
  paintLock();
  capture.active();
  focusAskedAt = performance.now();
  window.ivri?.focus();
  if (isDocked(m) && reduced) window.ivri.apps.emit("core", "slide", slideMsg({ id, open: true, reduced }));
  const focusFirst = () => {
    if (S.panel !== id) return;
    if (!panel.contains(document.activeElement) || document.activeElement === panel) panel.querySelector(".p-body input, .p-body textarea")?.focus();
  };
  if (!fresh) { focusFirst(); return; }
  // Building a panel's content can take a while (People draws hundreds of
  // rows). Done in the same frame, it stalled the grow before its first frame
  // showed; now the first frame paints, then the content is built. Docked Ask
  // mounts at once, since it waits behind the capsule until it's drawn.
  const start = () => { if (S.panel === id && !MAIN.mounted) mountApp(m, options).then(focusFirst); };
  if (isDocked(m) || reduced) start();
  else requestAnimationFrame(() => setTimeout(start, 0));
}

// Docked Ask slides out from behind the capsule, already loaded, in one
// motion: the whole panel (glass, frame and content) moves together and is
// cut off at the capsule's edge, so it looks like it was waiting behind it.
// Main slides the other windows (Chrome) on the same timing and curve
// (core/dock.js SLIDE), starting when "core:slide" arrives.
const SLIDE = { open: 380, close: 300, wait: 700 };
const slide = { on: false, tx: 0, cut: 0, raf: 0 };
function easeInOut(t) { // cubic-bezier(.4,0,.2,1), the same curve as core/dock.ps1
  let lo = 0, hi = 1, u = t;
  for (let i = 0; i < 20; i++) {
    u = (lo + hi) / 2;
    const x = 3 * (1 - u) * (1 - u) * u * 0.4 + 3 * (1 - u) * u * u * 0.2 + u * u * u;
    if (x < t) lo = u; else hi = u;
  }
  return 3 * (1 - u) * u * u + u * u * u;
}
function placeSlide(tx) {
  // The emerging edge is the capsule's right side
  const cut = Math.max(0, Math.min(panel.offsetWidth, RAIL_EDGE - (panel.offsetLeft + tx)));
  slide.tx = tx; slide.cut = cut;
  panel.style.transform = tx ? `translateX(${tx}px)` : "";
  panel.style.clipPath = cut ? `inset(0 0 0 ${cut}px)` : "";
}
// The lens glass is an SVG displacement filter; recomputing it on every frame
// of a move is too slow here and the slide skipped frames. While moving, the
// panel uses a plain blur with the same tint, and the lens comes back after.
let lensFilter = null;
function lightGlass(on) {
  if (on) {
    if (lensFilter === null) lensFilter = panel.style.backdropFilter;
    panel.style.backdropFilter = "blur(4px) saturate(1.5) brightness(1.04)";
  } else if (lensFilter !== null) {
    panel.style.backdropFilter = lensFilter;
    lensFilter = null;
  }
}
function runSlide(from, to, ms) {
  cancelAnimationFrame(slide.raf);
  slide.on = true;
  lightGlass(true);
  placeSlide(from);
  return new Promise((done) => {
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms);
      placeSlide(from + (to - from) * easeInOut(t));
      if (t < 1) slide.raf = requestAnimationFrame(step);
      else { slide.on = to !== 0; if (!slide.on) { placeSlide(0); lightGlass(false); } done(); }
    };
    slide.raf = requestAnimationFrame(step);
  });
}
function stopSlide() { cancelAnimationFrame(slide.raf); slide.on = false; placeSlide(0); lightGlass(false); }
const hiddenX = () => -(panel.offsetLeft + panel.offsetWidth - RAIL_EDGE);
async function slideOut(id) {
  placeSlide(hiddenX()); // laid out at full size but out of sight while Ask loads
  slide.on = true;
  await null; // openPanel mounts Ask right after starting this
  const h = MAIN.mounted;
  // Wait for Ask to finish drawing (its terminal replays the screen), up to a cap
  const ready = (async () => { while (MAIN.mounted === h && h && !h.handle) await new Promise((r) => setTimeout(r, 16)); await h?.handle?.ready; })();
  await Promise.race([ready.catch(() => {}), new Promise((r) => setTimeout(r, SLIDE.wait))]);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  if (S.panel !== id || MAIN.mounted !== h) return;
  window.ivri.apps.emit("core", "slide", slideMsg({ id, open: true, reduced }));
  capture.active();
  await runSlide(hiddenX(), 0, SLIDE.open);
}

function paintLock() {
  const b = panel.querySelector("[data-lock]");
  if (!b) return;
  const on = !!S.panel && S.locked === S.panel;
  b.classList.toggle("is-on", on);
  b.setAttribute("aria-pressed", String(on));
  b.title = on ? "Locked open. Click to let it close when you click elsewhere" : "Keep open when you click elsewhere";
  b.querySelector("i").className = on ? "ph-fill ph-lock-simple" : "ph-light ph-lock-simple-open";
}

function closePanel() {
  if (!S.panel) return;
  const id = S.panel;
  S.locked = null;
  const docked = isDocked(byId(id));
  const box = panelBox(id);
  S.panel = null;
  document.body.classList.remove("has-panel");
  setActive();
  capture.active();
  window.ivri?.release();
  if (docked) {
    // Slides back behind the capsule with its content still showing; the
    // windows slide back with it
    window.ivri.apps.emit("core", "slide", slideMsg({ id, open: false, reduced }));
    const h = MAIN.mounted;
    const end = () => {
      if (S.panel) return;
      if (MAIN.mounted === h) letGo(MAIN);
      panel.classList.remove("is-open");
      stopSlide();
    };
    if (reduced) { end(); return; }
    runSlide(slide.tx, hiddenX(), SLIDE.close).then(end);
    return;
  }
  letGo(MAIN);
  const a = panel.animate(reduced ? [{ opacity: 1 }, { opacity: 0 }] : [{ clipPath: "inset(0 round 22px)" }, { clipPath: `inset(0 ${box.w}px 0 0 round 22px)` }],
    { duration: 180, easing: "cubic-bezier(.4,0,1,1)" });
  a.onfinish = () => { if (!S.panel) panel.classList.remove("is-open"); };
}

function togglePanel(id) {
  // A sticky panel (Ask) only closes with its X while it's locked
  if (S.panel === id) return byId(id)?.panel.sticky && stays(id) ? undefined : closePanel();
  openPanel(id);
}

// Main can open a panel too (tray menu, a dictation app sending speech to Ask)
// The tray, shortcuts and a dictation app open panels on the rail main picks: the one
// already showing that panel, else the screen the mouse is on (display is an
// extra rail's display id, null for the main rail)
// Keys typed on Home come as { typed } and go through type to open's buffer
const openFromMain = (id, options) => (options && options.typed ? typeIntoAsk(String(options.typed)) : openPanel(id, options));
window.ivri.apps.on("core", "open", async ({ id, options, display }) => {
  if (display == null) { if (!EXTRA) openFromMain(id, options); return; }
  if (!EXTRA) return;
  const mine = await window.ivri.display().catch(() => null);
  if (mine && mine.id === display) openFromMain(id, options);
});
window.ivri.apps.on("core", "settings", async () => {
  try { [SETTINGS, FULL_APPS] = await Promise.all([core("settings"), core("fullApps")]); } catch {}
  shade.check();
  share.update();
});

// ---------- Type to open Ask (setting typeToOpen.enabled) ----------
// A character typed while nothing here takes text (no text field, no
// terminal, teleprompter view closed) opens Ask with it in Claude
// Code's prompt. Keys typed before the terminal has focus, here or on Home, wait in a
// buffer and are added in order once it has (renderer/type-to-open.js).
const TTO = window.IvriTypeToOpen;
const ttoBuf = TTO.createBuffer();
let ttoWatch = 0;
const askBox = () => document.querySelector(".chat .xterm-helper-textarea");
function flushTyped() {
  const box = askBox();
  if (!box || document.activeElement !== box) return false;
  clearInterval(ttoWatch); ttoWatch = 0;
  const t = ttoBuf.take();
  if (t) {
    const text = TTO.applyTyped("", t);
    if (text) window.ivri.apps.call("chat", "termSay", { text }).catch((err) => console.error(err));
  }
  return true;
}
function typeIntoAsk(text) {
  ttoBuf.add(text);
  openPanel("chat", { typing: true });
  if (flushTyped()) return;
  // A fresh Ask builds over a frame or two; hand the keys over once its box has focus
  clearInterval(ttoWatch);
  ttoWatch = setInterval(() => { if (flushTyped() || !ttoBuf.active()) { clearInterval(ttoWatch); ttoWatch = 0; } }, 30);
}
document.addEventListener("focusin", (e) => { if (ttoBuf.active() && e.target === askBox()) flushTyped(); });
document.addEventListener("keydown", (e) => {
  if (ttoBuf.active()) {
    // The box has focus but the waiting keys aren't in yet: they go first
    if (e.target === askBox()) { flushTyped(); return; }
    if (!TTO.isTextTarget(e.target) && ttoBuf.key(e)) { e.preventDefault(); return; }
  }
  const ch = TTO.opens(e, {
    enabled: SETTINGS.values["typeToOpen.enabled"] !== false,
    blocked: !CORNER || !!window.IvriPrompter?.isOpen?.(),
  });
  if (!ch) return;
  e.preventDefault();
  typeIntoAsk(ch);
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (e.target && e.target.closest && e.target.closest(".xterm")) return; // Esc belongs to the terminal (Claude Code uses it)
  if (!stays(S.panel)) closePanel();
});
// Clicking anywhere else on the screen closes the panel, unless it's locked
// (Ask starts out that way). Windows can bounce focus right after we
// ask for it, so ignore a blur in the first 600ms.
let focusAskedAt = 0;
let dialogOpen = false; // a file picker is up; it takes focus but the panel should stay
window.ivri?.onBlur(() => {
  if (dialogOpen || performance.now() - focusAskedAt <= 600) return;
  if (!stays(S.panel)) closePanel();
});
// A fullscreen video, slideshow or game took this screen: main hides the
// window, and every panel closes, Ask included (its terminal keeps running)
// The screen capture behind the glass slows to a frame a second meanwhile.
window.ivri?.onFullscreen?.((on) => {
  if (!on) { capture.active(); return; }
  S.locked = null;
  closePanel();
  if (!capture.lean) { capture.mode = "hidden"; capture.track?.applyConstraints({ frameRate: 1 }).catch(() => {}); }
});

// One click opens Ask
function sparkleClick() {
  if (S.panel === CORNER.id) return stays(CORNER.id) ? undefined : closePanel(); // locked Ask stays until its X
  openPanel(CORNER.id);
}

// ---------- Click-through and pointer tracking ----------
// The window ignores the mouse except over .hit surfaces. Mouse moves are
// still forwarded, so we always know where the pointer is.
let interactive = false;
let lastNear = 0; // last time the pointer was close to any glass surface
const NEAR = 64;
// Glass that apps put up outside the panel: the teleprompter's reading view
// (apps/prompter), notification toasts and the line beside the bell (apps/notify)
const EXTRA_GLASS = "#prompter.is-open:not(.is-mirror), .nt-toast:not(.out), #nt-whisper.on";
const extraGlass = () => [...document.querySelectorAll(EXTRA_GLASS)];
function glassRects() {
  const out = [railHome()];
  if (tab.classList.contains("is-shown")) out.push(tab.getBoundingClientRect());
  if (panel.classList.contains("is-open")) out.push(panel.getBoundingClientRect());
  return out;
}
document.addEventListener("mousemove", (e) => {
  const over = !!document.elementFromPoint(e.clientX, e.clientY)?.closest(".hit");
  if (over !== interactive) { interactive = over; window.ivri?.setInteractive(over); }
  const near = [...glassRects(), ...extraGlass().map((el) => el.getBoundingClientRect())].some((r) =>
    e.clientX > r.left - NEAR && e.clientX < r.right + NEAR && e.clientY > r.top - NEAR && e.clientY < r.bottom + NEAR);
  if (near) lastNear = performance.now();
  const x = e.clientX, y = e.clientY;

  // Reveal when the pointer reaches the left edge alongside the capsule
  const home = railHome();
  if (S.tucked) {
    if (x <= 6 && y > home.top - 60 && y < home.bottom + 60) reveal();
    return;
  }
  tuckCheck(x, y);
});

// Tuck the capsule away once the pointer has been off it for 0.7s and no
// panel is open. Checked on every forwarded mouse move, and also by asking
// main where the pointer is, since forwarded moves can stop after a click.
function tuckCheck(x, y) {
  if (S.tucked) return;
  const keep = S.panel || glassRects().some((r) => x < r.right + 24 && y > r.top - 24 && y < r.bottom + 24);
  if (keep) { clearTimeout(tuckTimer); tuckTimer = null; }
  else if (!tuckTimer) tuckTimer = setTimeout(() => { tuckTimer = null; tuck(); }, 700);
}
setInterval(async () => {
  if (S.tucked || !window.ivri?.cursor) return;
  const p = await window.ivri.cursor().catch(() => null);
  if (!p) return;
  tuckCheck(p.x, p.y);
  // Keep click-through in step with the pointer. While a file is dragged in
  // from Explorer, Windows sends no mouse moves, so this is what lets the
  // panel take the mouse in time for the drop.
  const over = !!document.elementFromPoint(p.x, p.y)?.closest(".hit");
  if (over !== interactive) { interactive = over; window.ivri?.setInteractive(over); }
}, 250);

// ---------- Live backdrop ----------
// Screen frames are copied to a canvas that sits only under the glass. Windows
// draws the cursor into the capture, so a frame is only taken while the
// pointer has been away from every glass surface for a moment. Under the
// pointer the backdrop simply holds still, and no ghost cursor shows up.
const canvas = document.createElement("canvas");
backdrop.appendChild(canvas);
const ctx = canvas.getContext("2d");
const capture = {
  track: null,
  mode: "rest",
  place: { x: 0, y: 0, w: innerWidth, h: innerHeight },
  async start() {
    try {
      const info = window.ivri ? await window.ivri.display() : { bounds: { x: 0, y: 0, width: innerWidth, height: innerHeight }, workArea: { x: 0, y: 0 }, scaleFactor: devicePixelRatio };
      const { bounds, workArea, scaleFactor } = info;
      this.place = { x: bounds.x - workArea.x, y: bounds.y - workArea.y, w: bounds.width, h: bounds.height };
      // While Ivri shows in screen shares the glass is solid and the capture
      // only feeds the dark-capsule check, so a small, slow one does (a full
      // resolution stream costs a few hundred MB of GPU memory)
      this.lean = share.on;
      this.sizeCanvas();
      const k = this.lean ? 0.25 : scaleFactor;
      const stream = await navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: { frameRate: this.lean ? 2 : 5, width: Math.round(bounds.width * k), height: Math.round(bounds.height * k) },
      });
      this.track = stream.getVideoTracks()[0];
      video.srcObject = stream;
      this.track.addEventListener("ended", () => document.documentElement.classList.add("no-capture"));
      // The frame callbacks belong to the video element, not the stream, so a
      // restart (screen change) would leave the old loop running next to the
      // new one; each loop ends once a newer start has begun
      const gen = this.gen = (this.gen || 0) + 1;
      const onFrame = () => {
        if (gen !== this.gen) return;
        if (share.on) { /* the capture includes the overlay itself: draw nothing */ }
        else if (performance.now() - lastNear > 250 || !this.draws) { this.draw(); this.draws = (this.draws || 0) + 1; } else this.held = (this.held || 0) + 1;
        video.requestVideoFrameCallback(onFrame);
      };
      video.requestVideoFrameCallback(onFrame);
    } catch (err) {
      console.warn("Ivri: screen capture unavailable, using solid surfaces", err);
      document.documentElement.classList.add("no-capture");
    }
  },
  async restart() {
    if (!this.track) return; // capture never started (off, or unavailable)
    this.track.stop(); this.track = null; this.draws = 0;
    document.documentElement.classList.remove("no-capture");
    await this.start();
  },
  sizeCanvas() {
    if (this.lean) { canvas.width = canvas.height = 1; return; }
    const k = devicePixelRatio;
    canvas.width = Math.round(innerWidth * k);
    canvas.height = Math.round(innerHeight * k);
  },
  draw() {
    const k = devicePixelRatio, p = this.place;
    ctx.drawImage(video, p.x * k, p.y * k, p.w * k, p.h * k);
  },
  // 5 fps at rest (the capsule only needs a soft frost), 20 fps with a panel open
  setMode(mode) {
    if (mode === this.mode || this.lean) return;
    this.mode = mode;
    this.track?.applyConstraints({ frameRate: { rest: 5, hover: 10, panel: 20 }[mode] }).catch(() => {});
  },
  active() { this.setMode(S.panel ? "panel" : S.hover || extraGlass().length ? "hover" : "rest"); },
};

// ---------- Darker capsule over dark windows ----------
// Twice a second, shrink the backdrop under the capsule to 4x16 pixels and
// average its luminance. Over dark content the capsule (and tab) switch to a
// dark frost so the icons stay visible. Only in the light theme; the dark
// theme's capsule is already dark.
// While Ivri shows in screen shares nothing is drawn to the backdrop (the
// capture includes Ivri itself), so the strip just right of the capsule is
// read straight from the capture instead, and the last answer is kept while
// the hover tab or a panel covers that strip.
const shade = {
  dark: false,
  small: Object.assign(document.createElement("canvas"), { width: 4, height: 16 }),
  timer: null,
  check() {
    const live = share.on ? video.readyState >= 2 && video.videoWidth > 0 : capture.draws > 0;
    const on = SETTINGS.values["capsule.autoDark"] !== false && !darkTheme.matches && live;
    if (!on) { this.set(false); return; }
    if (share.on && (S.panel || tab.classList.contains("is-shown"))) return;
    const k = devicePixelRatio, h = railHome();
    const g = this.small.getContext("2d", { willReadFrequently: true });
    try {
      g.clearRect(0, 0, 4, 16);
      if (share.on) {
        const p = capture.place, sx = video.videoWidth / p.w, sy = video.videoHeight / p.h;
        g.drawImage(video, (h.right + 6 - p.x) * sx, (h.top - p.y) * sy, 16 * sx, (h.bottom - h.top) * sy, 0, 0, 4, 16);
      } else g.drawImage(canvas, h.left * k, h.top * k, (h.right - h.left) * k, (h.bottom - h.top) * k, 0, 0, 4, 16);
      const luma = window.IvriLuma.average(g.getImageData(0, 0, 4, 16).data);
      this.luma = luma;
      this.set(window.IvriLuma.decide(this.dark, luma));
    } catch {
      this.set(false);
    }
  },
  set(dark) {
    if (dark === this.dark) return;
    this.dark = dark;
    document.body.classList.toggle("over-dark", dark);
  },
  start() { this.timer = setInterval(() => this.check(), 500); },
};
darkTheme.addEventListener("change", () => shade.check());

// Clip the backdrop to the exact glass shapes, so a held frame never shows
// outside the glass.
function roundRect(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  return `M${x + r},${y} H${x + w - r} A${r},${r} 0 0 1 ${x + w},${y + r} V${y + h - r} A${r},${r} 0 0 1 ${x + w - r},${y + h} H${x + r} A${r},${r} 0 0 1 ${x},${y + h - r} V${y + r} A${r},${r} 0 0 1 ${x + r},${y} Z`;
}
function tabShapeAt(x, y, w, h) {
  const f = F, r = 10;
  return `M${x},${y} Q${x},${y + f} ${x + f},${y + f} L${x + w - r},${y + f} Q${x + w},${y + f} ${x + w},${y + f + r} L${x + w},${y + f + h - r} Q${x + w},${y + f + h} ${x + w - r},${y + f + h} L${x + f},${y + f + h} Q${x},${y + f + h} ${x},${y + 2 * f + h} Z`;
}
let lastClip = "";
let lastPrompter = false;
// Shown in screen shares: the overlay is capturable, so the glass goes solid.
// The teleprompter's reading view always stays out of capture.
const share = {
  on: false,
  update() {
    const on = SETTINGS.values["overlay.showInShares"] !== false && !lastPrompter;
    if (on === this.on) return;
    this.on = on;
    document.documentElement.classList.toggle("shareable", on);
    window.ivri?.setShareable(on);
    // Full size capture for the glass, or the small one for the dark check
    if (capture.track && capture.lean !== on) capture.restart();
    // Out of shares again (the reading view opened): the backdrop drew nothing
    // while shareable, and Windows only sends a new frame when the screen
    // changes, so on a still screen the glass had nothing behind it. Draw the
    // latest frame now, and again once the capture leaves Ivri out.
    if (!on) for (const ms of [0, 150, 500]) setTimeout(() => { if (!this.on && video.readyState >= 2) capture.draw(); }, ms);
  },
};
function syncClip() {
  const parts = [];
  const rr = rail.getBoundingClientRect();
  parts.push(roundRect(rr.left, rr.top, rr.width, rr.height, 22));
  if (tab.classList.contains("is-shown") && tab.dataset.body) {
    const b = JSON.parse(tab.dataset.body);
    parts.push(tabShapeAt(RAIL_EDGE - 1, b.y - F, b.w, b.h));
  }
  if (panel.classList.contains("is-open")) {
    if (!slide.on) parts.push(roundRect(panel.offsetLeft, panel.offsetTop, panel.offsetWidth, panel.offsetHeight, 22));
    else {
      // Mid-slide: the glass moves with the panel and is cut at the capsule's edge
      const x = panel.offsetLeft + slide.tx + slide.cut, w = panel.offsetWidth - slide.cut;
      if (w > 1) parts.push(roundRect(x, panel.offsetTop, w, panel.offsetHeight, Math.min(22, w / 2)));
    }
  }
  const extras = extraGlass();
  for (const el of extras) {
    const r = el.getBoundingClientRect();
    parts.push(roundRect(r.left, r.top, r.width, r.height, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 22));
  }
  if (!!extras.length !== lastPrompter) { lastPrompter = !!extras.length; capture.active(); share.update(); }
  const clip = `path("${parts.join(" ")}")`;
  if (clip !== lastClip) { backdrop.style.clipPath = clip; lastClip = clip; }
  requestAnimationFrame(syncClip);
}

// ---------- Start ----------
layout();
addEventListener("resize", () => { layout(); capture.sizeCanvas(); });
// The overlay moved to another screen (or the screen changed): lay out again
// and capture the new screen for the glass
window.ivri?.onDisplayChanged(() => { layout(); capture.restart(); readDisplay(); });
// The capsule and tab stay frosted. Only the big panels get the lens glass.
LiquidGlass.attach(panel, { radius: 22, bezel: 24, scale: 22, blur: 4, saturate: 1.5 });
share.update();
capture.start();
shade.start();
requestAnimationFrame(syncClip);

// Debug and test handle (IVRI_EVAL scripts use it)
window.Ivri = {
  state: () => ({ ...S, mounted: MAIN.mounted && MAIN.mounted.id, overDark: shade.dark, luma: shade.luma }),
  open: openPanel, close: closePanel, flashIcon,
  panel: () => MAIN.mounted && MAIN.mounted.handle,
  apps: () => MANIFESTS.map((m) => m.id),
};

if (env.has("debug")) setInterval(() => console.log("state", JSON.stringify({ hover: S.hover, panel: S.panel, overDark: shade.dark, luma: shade.luma, tab: tab.className, panelCls: panel.className, video: [video.readyState, video.videoWidth, video.videoHeight], mode: capture.mode, draws: capture.draws, held: capture.held, clip: backdrop.style.clipPath.slice(0, 80), bf: rail.style.backdropFilter, noCapture: document.documentElement.classList.contains("no-capture") })), 1500);
// Debug hooks for screenshots: index.html?hover=files or ?open=people
if (env.get("hover")) setTimeout(() => { reveal(); hoverTool(env.get("hover")); }, 600);
if (env.get("open")) setTimeout(() => { reveal(); openPanel(env.get("open")); }, 600);
})();
