// Ivri Video, in every page and frame: live playback speed for any <video>
// (S slower, D faster, A or R back to 1x, Z and X or the right arrow skip 5 seconds, V hides or shows the badge),
// a small badge over the video with the speed and a download button, and a
// list of the videos here for the toolbar popup.
(() => {
  // A copy left from before the helper was reloaded stops itself (its
  // chrome.runtime is gone), so the new copy can take over
  const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  if (window.__ivriVideoAlive && window.__ivriVideoAlive()) return;
  window.__ivriVideoAlive = alive;

  const STEP = 0.1, MIN = 0.25, MAX = 16, SKIP = 5;
  const round = (s) => Math.round(s * 100) / 100;
  const clamp = (s) => Math.min(MAX, Math.max(MIN, round(s)));
  // A saved speed below the minimum (left by an older copy that took a
  // player's 0 rate as a choice) starts over at 1x
  const saved = (s, d) => { s = +s; return Number.isFinite(s) && s >= MIN && s <= MAX ? round(s) : d; };
  // A rate a person would pick in a site's own speed menu. Players set 0 or
  // tiny rates while buffering or seeking; those are never a choice.
  const chosen = (s) => Number.isFinite(s) && s >= MIN && s <= MAX;
  const label = (s) => `${s.toFixed(2).replace(/0$/, "").replace(/\.0$/, "")}x`;

  let speed = 1, lastSpeed = 1.5, hidden = false;
  const ours = new WeakMap(); // video -> the rate we last set
  const loadAt = new WeakMap();

  chrome.storage.local.get({ speed: 1, lastSpeed: 1.5, hidden: false }, (s) => {
    speed = saved(s.speed, 1); lastSpeed = saved(s.lastSpeed, 1.5); hidden = !!s.hidden;
    if (speed !== +s.speed || lastSpeed !== +s.lastSpeed) chrome.storage.local.set({ speed, lastSpeed });
    videos().forEach(watch);
  });
  // Another tab changed the speed: new videos here start at it, playing ones keep theirs
  chrome.storage.onChanged.addListener((c) => {
    if (c.speed) speed = saved(c.speed.newValue, 1);
    if (c.lastSpeed) lastSpeed = saved(c.lastSpeed.newValue, 1.5);
    if (c.hidden) { hidden = !!c.hidden.newValue; hidden ? hideBadge() : flash(); }
  });

  const videos = () => Array.from(document.querySelectorAll("video"));
  const visible = (v) => { const r = v.getBoundingClientRect(); return r.width > 40 && r.height > 30 && r.bottom > 0 && r.top < innerHeight; };

  // The video a key or the popup means: the one playing, else the biggest on screen
  function target() {
    const vs = videos().filter(visible);
    const playing = vs.filter((v) => !v.paused && !v.ended);
    const pool = playing.length ? playing : vs;
    return pool.sort((a, b) => area(b) - area(a))[0] || null;
  }
  const area = (v) => { const r = v.getBoundingClientRect(); return r.width * r.height; };

  function apply(v, s) {
    if (!alive()) return;
    ours.set(v, s);
    try { v.playbackRate = s; } catch {}
  }

  function skip(v, by) {
    if (!v || !alive()) return;
    v.currentTime = Math.max(0, v.currentTime + by);
    showFor(v, 1600);
  }

  function setSpeed(s, { save = true, show = true } = {}) {
    if (!alive() || !Number.isFinite(s)) return;
    s = clamp(s);
    if (s !== 1) lastSpeed = s;
    speed = s;
    videos().forEach((v) => apply(v, s));
    if (save) chrome.storage.local.set({ speed: s, lastSpeed });
    if (show) flash();
  }

  function watch(v) {
    if (v.__ivri) return;
    v.__ivri = true;
    const fresh = () => { loadAt.set(v, Date.now()); if (speed !== 1) apply(v, speed); };
    v.addEventListener("loadstart", fresh);
    v.addEventListener("loadedmetadata", fresh);
    v.addEventListener("play", () => { if (v.playbackRate !== speed && Date.now() - (loadAt.get(v) || 0) < 3000) apply(v, speed); });
    // A site resetting the rate as a new video loads gets our speed back. A
    // change a while after (the site's own speed menu) becomes the speed.
    v.addEventListener("ratechange", () => {
      if (v.playbackRate === ours.get(v)) return;
      // 0 while buffering, or a rate no menu offers: leave it to the player
      // and keep the speed you picked for later
      if (!chosen(v.playbackRate)) return;
      if (Date.now() - (loadAt.get(v) || 0) < 3000) apply(v, speed);
      else if (v === target()) setSpeed(v.playbackRate, { show: false });
      else apply(v, speed);
    });
    if (speed !== 1) apply(v, speed);
  }

  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.tagName === "VIDEO") watch(n);
      else if (n.querySelector) n.querySelectorAll("video").forEach(watch);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  videos().forEach(watch);

  // Keys, unless you're typing somewhere
  const typing = (e) => {
    const t = e.composedPath ? e.composedPath()[0] : e.target;
    if (!t || !t.tagName) return false;
    return /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable;
  };
  document.addEventListener("keydown", (e) => {
    if (!alive() || e.ctrlKey || e.altKey || e.metaKey || typing(e)) return;
    const k = e.key === "ArrowRight" ? "x" : e.key.toLowerCase();
    if (!"sdarzxv".includes(k) || k.length !== 1) return;
    const v = target();
    if (!v) return;
    if (k === "s") setSpeed(speed - STEP);
    else if (k === "d") setSpeed(speed + STEP);
    else if (k === "a" || k === "r") setSpeed(speed === 1 ? lastSpeed : 1);
    else if (k === "z") skip(v, -SKIP);
    else if (k === "x") skip(v, SKIP);
    else if (k === "v") { hidden = !hidden; chrome.storage.local.set({ hidden }); hidden ? hideBadge() : flash(); }
    e.preventDefault(); e.stopPropagation();
  }, true);

  // The badge: speed, minus, plus and download, top left of the video
  let host = null, root = null, shownFor = null, fadeT = 0;
  // A download's message belongs to the video it was for, so other videos
  // on the page never show it, and it clears once that download is over
  const notes = new WeakMap();
  const PRESETS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  function el(tag, props = {}, kids = []) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === "text") e.textContent = v; else e.setAttribute(k, v); }
    kids.forEach((c) => e.appendChild(c));
    return e;
  }
  function badge() {
    if (host) return;
    host = document.createElement("ivri-video-badge");
    root = host.attachShadow({ mode: "closed" });
    const style = el("style", { text: `
      :host { all: initial; position: fixed; z-index: 2147483647; display: none; }
      .b { display: flex; align-items: center; gap: 2px; padding: 3px; border-radius: 9px; background: rgba(20,20,22,.78);
        backdrop-filter: blur(8px); color: #fff; font: 500 12px/1 system-ui, "Segoe UI", sans-serif; box-shadow: 0 2px 10px rgba(0,0,0,.25); }
      button { all: unset; cursor: pointer; min-width: 24px; height: 24px; padding: 0 3px; box-sizing: border-box; border-radius: 6px; display: grid; place-items: center; font-size: 15px; }
      button.sp { min-width: 46px; font-size: 12px; font-variant-numeric: tabular-nums; }
      button:hover { background: rgba(255,255,255,.18); }
      .msg { padding: 0 6px; font-weight: 400; display: none; white-space: nowrap; }
      .msg.on { display: block; }` });
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "14"); svg.setAttribute("height", "14"); svg.setAttribute("viewBox", "0 0 256 256"); svg.setAttribute("fill", "currentColor");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M224 144v64a8 8 0 0 1-8 8H40a8 8 0 0 1-8-8v-64a8 8 0 0 1 16 0v56h160v-56a8 8 0 0 1 16 0Zm-101.66 5.66a8 8 0 0 0 11.32 0l40-40a8 8 0 0 0-11.32-11.32L136 124.69V32a8 8 0 0 0-16 0v92.69L93.66 98.34a8 8 0 0 0-11.32 11.32Z");
    svg.appendChild(path);
    const dl = el("button", { "data-a": "download", title: "Download this video" }); dl.appendChild(svg);
    // Fast forward: two arrows, 5 seconds ahead
    const ff = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    ff.setAttribute("width", "15"); ff.setAttribute("height", "15"); ff.setAttribute("viewBox", "0 0 256 256"); ff.setAttribute("fill", "currentColor");
    const ffp = document.createElementNS("http://www.w3.org/2000/svg", "path");
    ffp.setAttribute("d", "M248.4 115.2 157.9 56.4A15.9 15.9 0 0 0 133.3 70v46.8L37.9 56.4A15.9 15.9 0 0 0 13.3 70v116a15.9 15.9 0 0 0 24.6 13.6l95.4-60.4V186a15.9 15.9 0 0 0 24.6 13.6l90.5-58.8a15.1 15.1 0 0 0 0-25.6Z");
    ff.appendChild(ffp);
    const fwd = el("button", { "data-a": "forward", title: "Forward 5 seconds (X or right arrow)" }); fwd.appendChild(ff);
    root.appendChild(style);
    root.appendChild(el("div", { class: "b" }, [
      el("button", { "data-a": "slower", title: "Slower (S)", text: "−" }),
      el("button", { class: "sp", "data-a": "cycle", title: "Click for the next speed (1x, 1.25x, 1.5x ... 3x)" }),
      el("button", { "data-a": "faster", title: "Faster (D)", text: "+" }),
      fwd,
      dl,
      el("span", { class: "msg" }),
    ]));
    root.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      e.preventDefault(); e.stopPropagation();
      const a = b.dataset.a;
      if (a === "slower") setSpeed(speed - STEP);
      else if (a === "faster") setSpeed(speed + STEP);
      else if (a === "forward") skip(shownFor || target(), SKIP);
      else if (a === "cycle") setSpeed(PRESETS.find((p) => p > speed + 0.001) || 1);
      else download(shownFor || target());
    }, true);
    ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick"].forEach((t) => root.addEventListener(t, (e) => e.stopPropagation(), true));
    root.addEventListener("mouseover", () => clearTimeout(fadeT));
    root.addEventListener("mouseout", () => { clearTimeout(fadeT); fadeT = setTimeout(hideBadge, 1500); });
  }

  function place(v) {
    badge();
    const parent = document.fullscreenElement && document.fullscreenElement !== v ? document.fullscreenElement : document.documentElement;
    if (host.parentNode !== parent) parent.appendChild(host);
    const r = v.getBoundingClientRect();
    host.style.left = `${Math.max(0, r.left) + 8}px`;
    host.style.top = `${Math.max(0, r.top) + 8}px`;
    host.style.display = "block";
    root.querySelector(".sp").textContent = label(v.playbackRate || speed);
    const m = root.querySelector(".msg"), note = notes.get(v);
    m.textContent = note ? note.text : "";
    m.classList.toggle("on", !!note);
    shownFor = v;
  }
  function hideBadge() { if (host) host.style.display = "none"; shownFor = null; }
  function showFor(v, ms = 2200) {
    if (hidden || !v || !visible(v)) return;
    place(v);
    clearTimeout(fadeT);
    fadeT = setTimeout(hideBadge, ms);
  }
  function flash() { const v = target(); if (v) showFor(v, 1600); }
  // Show text on v's badge. With ms it clears itself after that long;
  // without, it stays until the next note (a download still running).
  // pop brings the badge up even if the pointer isn't on the video.
  function say(text, ms = 4000, v = shownFor || target(), pop = true) {
    if (!v) return;
    const old = notes.get(v);
    if (old) clearTimeout(old.t);
    const note = { text };
    if (ms) note.t = setTimeout(() => { if (notes.get(v) === note) { notes.delete(v); if (shownFor === v) place(v); } }, ms);
    notes.set(v, note);
    if (pop && !hidden && visible(v)) { place(v); clearTimeout(fadeT); fadeT = setTimeout(hideBadge, ms || 4000); }
    else if (shownFor === v) place(v);
  }

  let moveT = 0;
  document.addEventListener("mousemove", (e) => {
    if (hidden || moveT || !alive()) return;
    moveT = setTimeout(() => { moveT = 0; }, 120);
    const v = videos().find((x) => { const r = x.getBoundingClientRect(); return visible(x) && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
    if (v) showFor(v);
  }, { passive: true, capture: true });
  document.addEventListener("fullscreenchange", () => { if (shownFor) showFor(shownFor); });
  addEventListener("scroll", () => { if (shownFor && host && host.style.display === "block") place(shownFor); }, { passive: true, capture: true });

  // On X a video in the feed belongs to one post: send that post's link (the
  // one on its time stamp), since yt-dlp can't do anything with x.com/home
  function pageFor(v) {
    if (!/(^|\.)(x|twitter)\.com$/i.test(location.hostname)) return location.href;
    const posts = [];
    for (let el = v.closest("article"); el; el = el.parentElement && el.parentElement.closest("article")) posts.push(el);
    for (const post of posts) {
      const a = [...post.querySelectorAll('a[href*="/status/"]')].find((x) => x.querySelector("time") && x.closest("article") === post);
      const m = a && a.href.match(/^(https:\/\/[^/]+\/[^/]+\/status\/\d+)/);
      if (m) return m[1];
    }
    return location.href;
  }

  // What this video is: a file Chrome can save, or a stream Ivri's downloader reads from the page
  function describe(v) {
    const src = v.currentSrc || v.src || (v.querySelector("source[src]") || {}).src || "";
    const file = /^https?:/i.test(src) ? src : null;
    return { file, page: pageFor(v), title: document.title, width: v.videoWidth, height: v.videoHeight,
      duration: Number.isFinite(v.duration) ? Math.round(v.duration) : null, playing: !v.paused && !v.ended, speed: v.playbackRate };
  }

  function download(v) {
    if (!v) return;
    say("Starting download...", 0, v);
    chrome.runtime.sendMessage({ type: "download", video: describe(v) }, (r) => {
      if (chrome.runtime.lastError) return say("The Ivri helper needs a reload (chrome://extensions)", 5000, v);
      if (r && r.ok && r.id) return follow(v, r.id);
      say(r && r.message ? r.message : "Couldn't start the download", 5000, v);
    });
  }

  // Ask Ivri how the download is going until it's saved or fails
  function follow(v, id) {
    let misses = 0;
    const tick = () => {
      if (!alive()) return;
      chrome.runtime.sendMessage({ type: "job", id }, (j) => {
        if (chrome.runtime.lastError || !j || !j.ok) {
          if (++misses >= 5) return say(j && !j.unreachable ? "Ivri lost track of it (see Video in Ivri)" : "Ivri closed before it finished", 6000, v);
          return setTimeout(tick, 2000);
        }
        misses = 0;
        if (j.state === "done") return say("Saved to Downloads", 5000, v);
        if (j.state === "failed") return say(j.error ? `Didn't download: ${j.error}`.slice(0, 120) : "Didn't download", 8000, v);
        const pct = j.fraction != null ? ` ${Math.round(j.fraction * 100)}%` : "";
        say(`Ivri is downloading it${pct}`, 0, v, false);
        setTimeout(tick, 1500);
      });
    };
    say("Ivri is downloading it", 0, v);
    setTimeout(tick, 1000);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === "speed") { if (videos().length) setSpeed(+msg.value); reply({ ok: true }); }
    else if (msg.type === "nudge") { if (videos().length) setSpeed(speed + msg.by); reply({ ok: true }); }
    else if (msg.type === "badge") { hidden = !msg.shown; hidden ? hideBadge() : flash(); reply({ ok: true }); }
  });

  // The Ivri panel's speed buttons: while this page has a video and is on
  // screen, ask Ivri for new commands and tell it what's playing
  let since = null, boot = null, polling = false;
  async function poll() {
    if (!alive() || polling || document.visibilityState !== "visible" || !videos().length) return;
    polling = true;
    const v = target();
    const state = v ? { title: document.title, page: location.href, speed: v.playbackRate, playing: !v.paused && !v.ended, top: window === window.top } : null;
    try {
      const r = await chrome.runtime.sendMessage({ type: "poll", since, state });
      if (r && r.ok) {
        if (r.boot !== boot) { boot = r.boot; since = null; }
        if (since != null) for (const c of r.cmds || []) {
          if (c.type === "speed") setSpeed(+c.value);
          else if (c.type === "nudge") setSpeed(speed + +c.by);
          else if (c.type === "toggle" && v) v.paused ? v.play() : v.pause();
          else if (c.type === "skip" && v) skip(v, +c.by || 0);
        }
        since = r.seq;
      }
    } catch {}
    polling = false;
  }
  setInterval(poll, 700);
  document.addEventListener("visibilitychange", poll);

  // For the popup (run through chrome.scripting)
  window.__ivriVideoList = () => videos().filter((v) => v.readyState > 0 || v.currentSrc).map(describe);
})();
