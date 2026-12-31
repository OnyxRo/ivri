// Notifications: glass toasts, the ambient glow, and the bell tab.
//
// Toasts sit where Windows puts its own (bottom right) and use the
// teleprompter's clear lens glass. Calls stay until you answer; everything
// else tucks into the tab after a few seconds. While something waits that you
// haven't seen, the capsule (or the edge handle, when it's tucked) breathes
// with the accent color and a short line sits beside the bell. Opening the
// tab marks everything seen and the glow stops.
(() => {
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const call = (m, ...a) => window.ivri.apps.call("notify", m, ...a);
const on = (ev, fn) => window.ivri.apps.on("notify", ev, fn);
const base = (document.currentScript && document.currentScript.src || "").replace(/panel\.js(\?.*)?$/, "");
const LENS = { radius: 22, bezel: 24, scale: 22, blur: 1.5, saturate: 1.5, brightness: 1.03 };
const ICON = { meeting: "video-camera", renewal: "arrows-clockwise", reminder: "bell-ringing", job: "clock-countdown", bill: "scroll", fix: "wrench", code: "key", page: "eye" };
const SOURCE = { meeting: "Calendar", renewal: "Renewals", reminder: "Reminders", job: "Scheduled jobs", bill: "Beacon", fix: "Claude Code", code: "Sign-up code", page: "Watched pages" };
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

let view = { waiting: [], upcoming: [], history: [], quiet: false };
let tabOpen = false;
let SETTINGS = {};
const loadSettings = () => window.ivri.apps.call("core", "settings").then((s) => { SETTINGS = (s && s.values) || {}; }).catch(() => {});
loadSettings();
window.ivri.apps.on("core", "settings", loadSettings);
const settings = () => SETTINGS;

// ---------- Toast layer ----------
const stack = document.createElement("div");
stack.id = "nt-toasts";
document.body.appendChild(stack);

const left = (n) => Math.max(0, (n.start || 0) - Date.now());
const countdown = (n) => { const s = Math.ceil(left(n) / 1000); return s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "Now"; };

function buttons(n, compact) {
  return n.acts.map(([a, label], i) => {
    if (a === "snooze" && !compact) {
      return `<select class="nt-sel" aria-label="Snooze for"><option value="10">10 min</option><option value="60">1 hour</option><option value="1440">Tomorrow</option></select><button class="nt-btn" data-a="snooze">Snooze</button>`;
    }
    return `<button class="nt-btn${i ? "" : " p"}" data-a="${a}" data-id="${esc(n.id)}"${a === "snooze" ? ' data-m="10"' : ""}>${esc(a === "snooze" ? "Snooze 10 min" : label)}</button>`;
  }).join("");
}

function toast(n) {
  if (stack.querySelector(`[data-id="${CSS.escape(n.id)}"]`)) return;
  const el = document.createElement("div");
  el.className = "nt-toast hit" + (reduced ? "" : " nt-in");
  el.dataset.id = n.id;
  el.setAttribute("role", n.kind === "meeting" ? "alertdialog" : "status");
  const ring = n.kind === "meeting" && n.start
    ? `<div class="nt-ring"><svg width="44" height="44" viewBox="0 0 44 44"><circle cx="22" cy="22" r="19" fill="none" stroke="rgb(255 255 255 / .18)" stroke-width="3"/><circle class="nt-arc" cx="22" cy="22" r="19" fill="none" stroke="#b5abfc" stroke-width="3" stroke-linecap="round" stroke-dasharray="119.4" transform="rotate(-90 22 22)"/></svg><span class="nt-cd">${countdown(n)}</span></div>`
    : "";
  el.innerHTML = `
    <div class="nt-head"><img src="${base}../../renderer/ivri-mark.svg" alt="">Ivri<span class="nt-src">· ${SOURCE[n.kind] || "Ivri"}</span><span class="nt-sp"></span>${esc(clock(n.at))}
      <button class="nt-x" data-a="tuck" title="Put it in the tab" aria-label="Put it in the tab"><i class="ph-light ph-x"></i></button></div>
    <div class="nt-main"><div class="nt-ico"><i class="ph-light ph-${ICON[n.kind] || "bell"}"></i></div>
      <div class="nt-txt"><div class="nt-title">${esc(n.title)}</div><div class="nt-body">${esc(n.body || "")}</div></div>${ring}</div>
    <div class="nt-acts">${buttons(n, false)}</div>`;
  stack.appendChild(el);
  window.LiquidGlass?.attach(el, LENS);
  // At most three on screen; the oldest tucks away
  const live = stack.querySelectorAll(".nt-toast:not(.out)");
  if (live.length > 3) tuck(live[0]);
  const secs = Math.max(3, Number(settings()["apps.notify.toastSeconds"]) || 8);
  const arm = (ms) => { clearTimeout(el._t); if (n.kind !== "meeting") el._t = setTimeout(() => tuck(el), ms); };
  arm(secs * 1000);
  el.addEventListener("mouseenter", () => clearTimeout(el._t));
  el.addEventListener("mouseleave", () => arm(4000));
}

function tuck(el) {
  if (!el || el.classList.contains("out")) return;
  el.classList.add("out");
  setTimeout(() => el.remove(), reduced ? 0 : 280);
  paintGlow();
}

stack.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-a]");
  if (!b) return;
  const el = b.closest(".nt-toast");
  if (b.dataset.a === "tuck") return tuck(el);
  const mins = b.dataset.a === "snooze" ? Number(el.querySelector(".nt-sel")?.value || 10) : undefined;
  tuck(el);
  view = await call("act", el.dataset.id, b.dataset.a, mins).catch(() => view);
  paintGlow();
});

// ---------- Ambient glow ----------
const whisper = document.createElement("button");
whisper.id = "nt-whisper";
whisper.className = "frost hit";
whisper.type = "button";
document.body.appendChild(whisper);
whisper.addEventListener("click", () => window.Ivri?.open("notify"));

function paintGlow() {
  const unseen = view.waiting.filter((n) => !n.seen);
  const glow = unseen.length > 0 && !tabOpen;
  document.body.classList.toggle("nt-glow", glow);
  if (!glow) { whisper.classList.remove("on"); return; }
  // Only while no toast is showing: the toast already says it
  if (stack.querySelector(".nt-toast:not(.out)")) { whisper.classList.remove("on"); return; }
  const n = unseen[0];
  const bell = document.querySelector('.rbtn[data-id="notify"]');
  const tucked = document.body.classList.contains("tucked");
  const ref = tucked ? document.getElementById("handle") : bell;
  if (!ref) return;
  const r = ref.getBoundingClientRect();
  whisper.style.top = Math.round(r.top + r.height / 2 - 15) + "px";
  whisper.style.left = (tucked ? 12 : 60) + "px";
  const more = unseen.length > 1 ? `+${unseen.length - 1} more` : n.kind === "meeting" ? `starts in ${countdown(n)}` : clock(n.at);
  whisper.innerHTML = `<span>${esc(n.title)}</span><span class="m">${esc(more)}</span>`;
  if (!whisper.classList.contains("on")) {
    whisper.classList.add("on");
    // The line fades after a few seconds; the glow stays
    clearTimeout(whisper._t);
    whisper._t = setTimeout(() => whisper.classList.remove("on"), 6000);
  }
}

// ---------- Live updates ----------
// Toasts pop up on the main screen's rail only, not again on a second screen's
const EXTRA_RAIL = new URLSearchParams(location.search).has("extra");
on("show", (n) => { view.waiting = [n, ...view.waiting.filter((w) => w.id !== n.id)]; if (!EXTRA_RAIL) toast(n); paintGlow(); });
on("changed", (v) => {
  view = v;
  // A toast for something already handled (from the tab, say) goes away
  for (const el of stack.querySelectorAll(".nt-toast")) if (!v.waiting.some((n) => n.id === el.dataset.id)) tuck(el);
  paintGlow();
  Tab.draw?.();
});
on("open", () => { if (!EXTRA_RAIL) window.Ivri?.open("notify"); });
window.ivri.apps.on("core", "panel", (p) => { if (p && p.id === "notify") { tabOpen = !!p.open; paintGlow(); } });

// Countdowns for calls on screen
setInterval(() => {
  for (const el of stack.querySelectorAll(".nt-toast")) {
    const n = view.waiting.find((w) => w.id === el.dataset.id);
    if (!n || n.kind !== "meeting" || !n.start) continue;
    const cd = el.querySelector(".nt-cd"); if (cd) cd.textContent = countdown(n);
    const arc = el.querySelector(".nt-arc"); if (arc) arc.setAttribute("stroke-dashoffset", (119.4 * (1 - Math.min(1, left(n) / 300000))).toFixed(1));
  }
  document.querySelectorAll(".nt-tab [data-cd]").forEach((s) => { const n = view.waiting.find((w) => w.id === s.dataset.cd); if (n) s.textContent = countdown(n); });
}, 250);

// After a restart: calls still waiting come back on screen, the rest just glow
call("state").then((v) => {
  view = v;
  v.waiting.filter((n) => n.kind === "meeting" && n.start && n.start > Date.now() - 60000).forEach(toast);
  paintGlow();
}).catch(() => {});

// ---------- The tab ----------
const Tab = {};
window.IvriApps.define("notify", {
  mount(body, ctx) {
    body.classList.add("nt-tab");
    body.innerHTML = `
      <div class="nt-quiet-note">Quiet is on. Calls still pop up; everything else waits here.</div>
      <div class="list"></div>
      <form class="nt-add">
        <input type="text" class="nt-add-text" placeholder="Remind me to call Maria at 3pm" autocomplete="off" spellcheck="false" aria-label="Reminder, with when">
        <button class="outline-btn" type="submit">Add</button>
      </form>
      <div class="nt-err" hidden></div>`;
    ctx.headExtra(`<button class="ibtn nt-moon" title="Quiet: only calls pop up" aria-label="Quiet"><i class="ph-light ph-moon"></i></button>`);
    const list = body.querySelector(".list"), moon = ctx.headEl.querySelector(".nt-moon"), err = body.querySelector(".nt-err");

    // "Done · 3:12 PM", or just the time when there's nothing before it
    const dotted = (...parts) => parts.filter(Boolean).map(esc).join(" · ");
    const item = (n, mode) => {
      const sub = mode === "waiting"
        ? (n.kind === "meeting" && n.start ? `Starts in <span data-cd="${esc(n.id)}">${countdown(n)}</span>` : dotted(n.body, clock(n.at)))
        : mode === "history" ? dotted(n.outcome, clock(n.doneAt)) : esc(n.body || "");
      const acts = mode === "waiting" ? `<div class="nt-row-acts">${buttons(n, true)}${n.kind === "renewal" ? `<button class="nt-btn" data-a="notsub" data-id="${esc(n.id)}">Not a subscription</button>` : ""}</div>` : "";
      const rm = n.removable ? `<button class="ibtn nt-rm" data-rm="${esc(n.id)}" title="Remove" aria-label="Remove"><i class="ph-light ph-x"></i></button>` : "";
      return `<div class="nt-item ${mode}"><div class="nt-ico"><i class="ph-light ph-${ICON[n.kind] || "bell"}"></i></div>
        <div class="txt"><div class="nm">${esc(n.title)}</div><div class="sc">${sub}</div>${acts}</div>${rm}</div>`;
    };
    const draw = () => {
      moon.classList.toggle("on", !!view.quiet);
      body.classList.toggle("quiet", !!view.quiet);
      // Only the parts with something in them; one calm line when there's nothing at all
      const part = (rows, head, mode) => (rows.length ? head + rows.map((n) => item(n, mode)).join("") : "");
      list.innerHTML =
        part(view.waiting, `<div class="section">Needs you</div>`, "waiting") +
        part(view.upcoming, `<div class="section">Coming up</div>`, "upcoming") +
        part(view.history, `<div class="section nt-sec">Earlier<span><button class="link" data-clear>Clear</button></span></div>`, "history") ||
        `<div class="nt-none"><i class="ph-light ph-bell"></i><div>Nothing needs you</div><p>Calls, reminders and anything that needs an answer show up here.</p></div>`;
    };
    Tab.draw = draw;
    const showErr = (m) => { err.textContent = m || ""; err.hidden = !m; };

    body.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-a]");
      if (b) {
        view = await ctx.call("act", b.dataset.id, b.dataset.a, b.dataset.m ? Number(b.dataset.m) : undefined).catch((x) => { showErr(x.message); return view; });
        return draw();
      }
      const rm = e.target.closest("[data-rm]");
      if (rm) { view = await ctx.call("removeReminder", rm.dataset.rm); return draw(); }
      if (e.target.closest("[data-clear]")) { view = await ctx.call("clearHistory"); return draw(); }
    });
    moon.addEventListener("click", async () => { view = await ctx.call("setQuiet", !view.quiet); draw(); });
    body.querySelector(".nt-add").addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = body.querySelector(".nt-add-text").value;
      try {
        view = await ctx.call("addReminder", text);
        e.target.reset(); showErr(""); draw();
      } catch (x) { showErr(String(x.message || x).replace(/^Error:\s*/, "")); }
    });

    draw();
    ctx.call("seen").then((v) => { view = v; draw(); paintGlow(); }).catch(() => {});
    // The reminder shortcut opens the tab with { add: true }: straight to the box
    const focusAdd = () => setTimeout(() => body.querySelector(".nt-add-text")?.focus(), 60);
    if (ctx.options && ctx.options.add) focusAdd();
    return { unmount() { Tab.draw = null; }, receive(o) { if (o && o.add) focusAdd(); } };
  },
});
})();
