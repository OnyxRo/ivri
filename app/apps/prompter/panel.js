// Teleprompter panel and reading view.
//
// The panel picks the text: paste it, open a .txt/.md/.docx file, or pick a
// saved script. Start puts the reading view up in the overlay window (hidden
// from screen capture), near the top center of the screen, closest to a
// webcam. The reading view stays up when the panel closes.
//
// Keys while reading: Space pauses and resumes, Up and Down change speed,
// Left and Right jump a paragraph, Esc closes.
//
// Listen reads the script aloud with Piper (apps/speech), a paragraph at a
// time, moving the view along. Follow my voice scrolls to where you are as
// a dictation app hears you, instead of at a fixed speed (README.md).
(() => {
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const call = (m, ...a) => window.ivri.apps.call("prompter", m, ...a);
const base = (document.currentScript && document.currentScript.src || "").replace(/panel\.js(\?.*)?$/, "");
let L = window.PrompterLib;
const libReady = L ? Promise.resolve(L) : new Promise((resolve, reject) => {
  const s = document.createElement("script");
  s.src = base + "lib.js";
  s.onload = () => resolve(L = window.PrompterLib);
  s.onerror = () => reject(new Error("Couldn't load the teleprompter"));
  document.body.appendChild(s);
});

// ---------- Reading view ----------
const Reader = (() => {
  let el = null, prefs = null, paras = [], words = 0, title = "";
  let pos = 0, target = null, playing = false, last = 0, raf = 0;
  let elapsed = 0, countdown = 0, countTimer = 0, saveTimer = 0;
  let lastMax = 0; // the scroll length last painted, to keep your place when the layout changes
  let sWords = [], spokenIdx = 0, follow = false, beat = 0; // following your voice
  let listening = false, stopAudio = null;                  // Listen
  const q = (s) => el.querySelector(s);

  function build() {
    el = document.createElement("div");
    el.id = "prompter";
    el.className = "pr hit rim";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Teleprompter");
    el.innerHTML = `
      <div class="pr-bar">
        <span class="pr-title"></span>
        <span class="pr-time" aria-live="off"></span>
        <span class="pr-ctl">
          <button data-a="play" title="Pause or resume (Space)"><i class="ph-light ph-pause"></i></button>
          <span class="pr-grp" title="Speed (Up and Down)"><button data-a="slower" aria-label="Slower"><i class="ph-light ph-minus"></i></button><span class="pr-v" data-v="speed"></span><button data-a="faster" aria-label="Faster"><i class="ph-light ph-plus"></i></button></span>
          <span class="pr-grp" title="Text size"><button data-a="smaller" aria-label="Smaller text"><i class="ph-light ph-text-aa"></i><small>−</small></button><button data-a="bigger" aria-label="Bigger text"><i class="ph-light ph-text-aa"></i><small>+</small></button></span>
          <span class="pr-grp" title="Line width"><button data-a="narrower" aria-label="Narrower lines"><i class="ph-light ph-arrows-in-line-horizontal"></i></button><button data-a="wider" aria-label="Wider lines"><i class="ph-light ph-arrows-out-line-horizontal"></i></button></span>
          <button data-a="mirror" title="Mirror the text, for a glass prompter"><i class="ph-light ph-flip-horizontal"></i></button>
          <button data-a="line" title="Reading line"><i class="ph-light ph-line-segment"></i></button>
          <button data-a="listen" title="Listen: read it aloud with Piper"><i class="ph-light ph-speaker-high"></i></button>
          <span class="pr-grp pr-wpm" title="Words a minute, for the time left"><input data-a="wpm" type="number" min="60" max="300" step="10" aria-label="Words a minute"><small>wpm</small></span>
          <button data-a="restart" title="Back to the start"><i class="ph-light ph-skip-back"></i></button>
          <button data-a="close" title="Close (Esc)"><i class="ph-light ph-x"></i></button>
        </span>
      </div>
      <div class="pr-view"><div class="pr-text"></div><div class="pr-line"></div><div class="pr-count"></div></div>
      <div class="pr-resize" title="Drag to resize"></div>`;
    document.body.appendChild(el);
    // Same lens glass as the big panels, light and clear; a text shadow keeps the words readable
    window.LiquidGlass?.attach(el, { radius: 22, bezel: 24, scale: 22, blur: 1.5, saturate: 1.5, brightness: 1.03 });

    // Buttons
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-a]");
      if (!b) return;
      act(b.dataset.a);
    });
    q('[data-a="wpm"]').addEventListener("change", (e) => { set({ wpm: +e.target.value }); e.target.blur(); });
    // Wheel scrolls by hand
    q(".pr-view").addEventListener("wheel", (e) => { e.preventDefault(); target = null; pos = clampPos(pos + e.deltaY); if (follow) spokenIdx = wordAt(pos); paint(); }, { passive: false });
    // What a dictation app hears while Follow my voice is on (main.js sends it here instead of to Ask)
    window.ivri.apps.on("prompter", "heard", ({ state, text } = {}) => {
      if (!follow || !isOpen() || (state !== "partial" && state !== "final")) return;
      const j = L.matchSpoken(sWords, text, spokenIdx);
      if (j == null || j === spokenIdx) return;
      spokenIdx = j;
      target = clampPos(posOfWord(j));
      kick();
    });
    drag(q(".pr-bar"), (dx, dy, start) => { place({ x: start.x + dx, y: start.y + dy }); }, true);
    drag(q(".pr-resize"), (dx, dy, start) => { place({ w: start.w + dx, h: start.h + dy }); }, false);
    new ResizeObserver(() => { if (isOpen()) paint(); }).observe(q(".pr-view"));
  }

  // Pointer drag on `handle`; fn(dx, dy, startBox). The bar ignores drags that start on a control.
  function drag(handle, fn, skipControls) {
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (skipControls && e.target.closest("button, input"))) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), start = { x: r.left, y: r.top, w: r.width, h: r.height };
      const x0 = e.clientX, y0 = e.clientY;
      handle.setPointerCapture(e.pointerId);
      el.classList.add("is-moving");
      // The overlay only takes the mouse over .hit surfaces; cover the screen
      // while dragging so a fast move can't slip off the view
      const shield = document.createElement("div");
      shield.className = "pr-shield hit";
      document.body.appendChild(shield);
      const move = (ev) => fn(ev.clientX - x0, ev.clientY - y0, start);
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        el.classList.remove("is-moving");
        shield.remove();
        const b = el.getBoundingClientRect();
        set({ x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) }, true);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
  }

  function place(p) {
    const cur = el.getBoundingClientRect();
    const box = L.placeView({ ...prefs, x: cur.left, y: cur.top, w: cur.width, h: cur.height, ...p }, { w: innerWidth, h: innerHeight });
    Object.assign(el.style, { left: box.x + "px", top: box.y + "px", width: box.w + "px", height: box.h + "px" });
  }

  // Change settings; saved a moment later so dragging doesn't write on every move
  function set(patch, now) {
    prefs = L.cleanPrefs({ ...prefs, ...patch });
    style();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => call("setPrefs", prefs).catch(() => {}), now ? 0 : 400);
  }

  function style() {
    const t = q(".pr-text");
    t.style.fontSize = prefs.fontSize + "px";
    t.style.maxWidth = prefs.lineWidth + "ch";
    el.classList.toggle("is-mirror", prefs.mirror);
    el.classList.toggle("no-line", !prefs.line);
    q('[data-a="mirror"]').classList.toggle("on", prefs.mirror);
    q('[data-a="line"]').classList.toggle("on", prefs.line);
    q('[data-v="speed"]').textContent = prefs.speed;
    const w = q('[data-a="wpm"]'); if (document.activeElement !== w) w.value = prefs.wpm;
    paint();
  }

  // The reading line sits a third of the way down; text starts on it
  const lineY = () => Math.round(q(".pr-view").clientHeight * 0.32);
  // The end: the last line on the reading line
  const contentH = () => { const t = q(".pr-text"), cs = getComputedStyle(t); return t.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom); };
  const maxPos = () => Math.max(0, contentH() - Math.round(prefs.fontSize * 1.35));
  const clampPos = (p) => Math.min(maxPos(), Math.max(0, p));
  const tops = () => [...q(".pr-text").children].map((p) => p.offsetTop - lineY());
  // Scroll position that puts script word j's line on the reading line
  function posOfWord(j) {
    const w = sWords[j], p = w && q(".pr-text").children[w.para];
    if (!p) return pos;
    const lh = prefs.fontSize * 1.35;
    return p.offsetTop - lineY() + Math.max(0, Math.floor((w.at * p.offsetHeight) / lh) * lh);
  }
  // The first script word of the paragraph at scroll position y
  function wordAt(y) {
    const t = tops();
    let para = 0;
    for (let k = 0; k < t.length; k++) if (t[k] <= y + 1) para = k;
    const i = sWords.findIndex((w) => w.para === para);
    return i < 0 ? 0 : i;
  }
  // Pixels a second: speed steps scale with the text size
  const pxPerSec = () => prefs.speed * prefs.fontSize * 0.09;

  function paint() {
    if (!el) return;
    const t = q(".pr-text");
    t.style.paddingTop = lineY() + "px";
    t.style.paddingBottom = q(".pr-view").clientHeight + "px";
    // Bigger text, wider lines or a resized window move everything: keep your place
    const max = maxPos();
    if (lastMax && max !== lastMax) { pos = Math.min(max, pos * (max / lastMax)); if (target != null) target = Math.min(max, target * (max / lastMax)); }
    lastMax = max;
    t.style.transform = `translateY(${-pos}px)`;
    q(".pr-line").style.top = lineY() + "px";
    const progress = max ? pos / max : 0;
    const left = L.readSeconds(Math.round(words * (1 - progress)), prefs.wpm);
    q(".pr-time").textContent = `${L.clock(elapsed / 1000)} elapsed, ${L.clock(left)} left`;
    q('[data-a="play"] i').className = `ph-light ph-${playing ? "pause" : "play"}`;
    q('[data-a="listen"]').classList.toggle("on", listening);
    el.classList.toggle("is-paused", !playing && !countdown);
  }

  function frame(t) {
    raf = 0;
    const dt = last ? Math.min(100, t - last) : 0;
    last = t;
    if (target != null) {
      // Paragraph jumps glide there
      const d = target - pos;
      pos = Math.abs(d) < 1 ? target : pos + d * Math.min(1, dt / 120);
      if (pos === target) target = null;
    } else if (playing) {
      pos = clampPos(pos + (pxPerSec() * dt) / 1000);
    }
    if (playing) elapsed += dt;
    if (playing && pos >= maxPos() && target == null) playing = false; // reached the end
    paint();
    if (playing || target != null) raf = requestAnimationFrame(frame);
    else last = 0;
  }
  const kick = () => { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } };

  function startCountdown() {
    clearInterval(countTimer);
    countdown = prefs.countdown;
    const c = q(".pr-count");
    if (!countdown) { c.textContent = ""; return play(true); }
    c.textContent = countdown;
    el.classList.add("is-counting");
    countTimer = setInterval(() => {
      countdown--;
      if (countdown > 0) { c.textContent = countdown; return; }
      clearInterval(countTimer);
      el.classList.remove("is-counting");
      c.textContent = "";
      play(true);
    }, 1000);
    paint();
  }
  function stopCountdown() { clearInterval(countTimer); countdown = 0; el.classList.remove("is-counting"); q(".pr-count").textContent = ""; }

  function play(on) {
    playing = on;
    if (on && pos >= maxPos()) pos = 0;
    paint();
    if (on) kick();
  }

  function act(a) {
    switch (a) {
      case "play": case "toggle":
        if (countdown) { stopCountdown(); paint(); return; }
        return play(!playing);
      case "faster": return set({ speed: prefs.speed + 1 });
      case "slower": return set({ speed: prefs.speed - 1 });
      case "bigger": return set({ fontSize: prefs.fontSize + 4 });
      case "smaller": return set({ fontSize: prefs.fontSize - 4 });
      case "wider": return set({ lineWidth: prefs.lineWidth + 4 });
      case "narrower": return set({ lineWidth: prefs.lineWidth - 4 });
      case "mirror": return set({ mirror: !prefs.mirror });
      case "line": return set({ line: !prefs.line });
      case "next": case "prev":
        target = clampPos(L.jumpTarget(tops(), target ?? pos, a === "next" ? 1 : -1));
        return kick();
      case "restart": stopCountdown(); playing = false; pos = 0; elapsed = 0; target = null; spokenIdx = 0; paint(); return follow ? undefined : startCountdown();
      case "follow": return setFollow(!follow);
      case "listen": return listening ? stopListening() : listen();
      case "close": return close();
    }
  }

  function onKey(e) {
    if (!isOpen()) return;
    if (e.target && e.target.closest && e.target.closest("input, textarea, select, .xterm") && e.key !== "Escape") return;
    const map = { " ": "toggle", ArrowUp: "faster", ArrowDown: "slower", ArrowRight: "next", ArrowLeft: "prev", Escape: "close" };
    const a = map[e.key];
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    act(a);
  }

  const isOpen = () => !!(el && el.classList.contains("is-open"));

  // Follow my voice: tells main.js to send a dictation app's live words here, renewed
  // every 30 seconds so a closed or reloaded view can't keep them from Ask
  function setFollow(on) {
    follow = on;
    clearInterval(beat);
    const tell = () => window.ivri.apps.emit("prompter", "follow", { on: follow });
    tell();
    if (on) {
      stopCountdown(); stopListening();
      playing = false;
      spokenIdx = wordAt(pos);
      beat = setInterval(tell, 30000);
    }
    paint();
  }

  // Listen: paragraph by paragraph from the one on the reading line, the
  // next one read while this one plays
  const speak = (text) => window.ivri.apps.call("speech", "speak", text);
  function playWav(b64) {
    return new Promise((resolve) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      const audio = new Audio(url);
      const done = () => { URL.revokeObjectURL(url); stopAudio = null; resolve(); };
      stopAudio = () => { try { audio.pause(); } catch {} done(); };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(done);
    });
  }
  async function listen() {
    if (follow) setFollow(false);
    stopCountdown();
    playing = false;
    listening = true;
    paint();
    const t = tops();
    let i = 0;
    for (let k = 0; k < t.length; k++) if (t[k] <= pos + 1) i = k;
    const title = q(".pr-title"), name = title.textContent;
    // Long paragraphs go in pieces the speech app can read whole
    const pieces = L.speakPieces(paras).filter((p) => p.para >= i);
    let k = 0;
    let next = pieces.length ? speak(pieces[0].text) : null;
    next?.catch(() => {});
    // The first time Piper downloads (about 85 MB); say so if it's slow
    const slow = setTimeout(() => { title.textContent = "Getting the voice ready..."; }, 1500);
    try {
      for (; k < pieces.length && listening; k++) {
        const b64 = await next;
        clearTimeout(slow);
        title.textContent = name;
        next = k + 1 < pieces.length ? speak(pieces[k + 1].text) : null;
        next?.catch(() => {});
        if (!listening) break;
        // A paragraph's first piece moves the view to it
        if (!k || pieces[k - 1].para !== pieces[k].para) { target = clampPos(t[pieces[k].para] ?? pos); kick(); }
        if (b64) await playWav(b64);
      }
    } catch (err) {
      clearTimeout(slow);
      title.textContent = String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
      setTimeout(() => { title.textContent = name; }, 5000);
    }
    clearTimeout(slow);
    listening = false;
    paint();
  }
  function stopListening() {
    listening = false;
    stopAudio?.();
    if (el) paint();
  }

  async function open(script) {
    await libReady;
    if (!el) { build(); document.addEventListener("keydown", onKey, true); }
    prefs = L.cleanPrefs(await call("prefs").catch(() => ({})));
    title = script.title || L.titleFrom(script.text);
    paras = L.paragraphs(script.text);
    words = L.wordCount(script.text);
    sWords = L.scriptWords(paras);
    spokenIdx = 0;
    q(".pr-title").textContent = title;
    q(".pr-text").innerHTML = paras.map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
    const box = L.placeView(prefs, { w: innerWidth, h: innerHeight });
    Object.assign(el.style, { left: box.x + "px", top: box.y + "px", width: box.w + "px", height: box.h + "px" });
    pos = 0; elapsed = 0; target = null; playing = false; lastMax = 0;
    el.classList.add("is-open");
    style();
    // Keys come to the overlay window while the view is up
    setTimeout(() => window.ivri?.focus?.(), 60);
    if (follow) setFollow(true); else startCountdown();
  }

  function close() {
    if (!el) return;
    stopCountdown();
    stopListening();
    if (follow) setFollow(false);
    playing = false; target = null;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    el.classList.remove("is-open");
    window.ivri?.release?.();
  }

  return { open, close, isOpen, _act: act };
})();
window.IvriPrompter = Reader;

// ---------- Panel ----------
window.IvriApps.define("prompter", {
  mount(body, ctx) {
    body.classList.add("prompter");
    let current = { id: null, title: "", text: "" };
    body.innerHTML = `
      <label class="field"><i class="ph-light ph-text-t"></i><input class="pr-name" placeholder="Title (optional)" spellcheck="false"></label>
      <textarea class="pr-edit" placeholder="Paste your remarks, testimony or talking points" spellcheck="true"></textarea>
      <div class="pr-meta"></div>
      <div class="pr-acts">
        <button class="pr-start" title="Start reading"><i class="ph-light ph-play"></i>Start</button>
        <button class="outline-btn pr-open"><i class="ph-light ph-folder-open"></i>Open file</button>
        <button class="outline-btn pr-save">Save</button>
        <button class="outline-btn pr-audio" title="Reads the script aloud into an MP3 in Documents, Read aloud"><i class="ph-light ph-speaker-high"></i>MP3</button>
        <button class="link pr-new">New</button>
      </div>
      <div class="note" aria-live="polite"></div>
      <div class="section">Saved scripts</div>
      <div class="list"></div>`;
    const name = body.querySelector(".pr-name"), edit = body.querySelector(".pr-edit");
    const meta = body.querySelector(".pr-meta"), note = body.querySelector(".note"), list = body.querySelector(".list");
    const say = (t) => { note.textContent = t; note.classList.add("on"); clearTimeout(note._t); note._t = setTimeout(() => note.classList.remove("on"), 2600); };
    const errText = (err) => String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

    function load(s) {
      current = { id: s.id || null, title: s.title || "", text: s.text || "" };
      name.value = current.title;
      edit.value = current.text;
      showMeta();
    }
    async function showMeta() {
      const lib = await libReady;
      const w = lib.wordCount(edit.value);
      const prefs = lib.cleanPrefs(await call("prefs").catch(() => ({})));
      meta.textContent = w ? `${w} words, about ${lib.clock(lib.readSeconds(w, prefs.wpm))} at ${prefs.wpm} words a minute` : "";
    }
    edit.addEventListener("input", showMeta);

    async function drawList() {
      let items = [];
      try { items = await ctx.call("list"); } catch {}
      const lib = await libReady;
      list.innerHTML = items.length ? items.map((s) => `
        <div class="row" role="button" tabindex="0" data-id="${esc(s.id)}">
          <i class="ph-light ph-scroll"></i>
          <span class="txt"><div class="nm">${esc(s.title)}</div><div class="sc">${s.words} words, about ${lib.clock(lib.readSeconds(s.words))}</div></span>
          <span class="acts"><button class="ibtn" data-play="${esc(s.id)}" aria-label="Start ${esc(s.title)}" title="Start"><i class="ph-light ph-play"></i></button>
          <button class="ibtn" data-del="${esc(s.id)}" aria-label="Delete ${esc(s.title)}" title="Delete"><i class="ph-light ph-trash"></i></button></span>
        </div>`).join("") : `<p class="empty">Saved scripts show up here</p>`;
    }

    async function start(script) {
      if (!script.text || !script.text.trim()) return say("Paste or open something to read first");
      ctx.close();
      await Reader.open(script);
    }

    body.querySelector(".pr-start").onclick = () => start({ title: name.value.trim(), text: edit.value });
    body.querySelector(".pr-new").onclick = () => { load({}); edit.focus(); };
    body.querySelector(".pr-save").onclick = async () => {
      try {
        const s = await ctx.call("save", { id: current.id, title: name.value, text: edit.value });
        current.id = s.id; name.value = s.title;
        say("Saved");
      } catch (err) { say(errText(err)); }
    };
    body.querySelector(".pr-audio").onclick = async (e) => {
      const b = e.currentTarget;
      if (!edit.value.trim()) return say("Paste or open something to read first");
      b.disabled = true;
      say("Reading it aloud into an MP3...");
      const off = ctx.on("speech:progress", (p) => { if (p && p.text) { note.textContent = p.text; note.classList.add("on"); clearTimeout(note._t); } });
      try {
        const lib = await libReady;
        const r = await window.ivri.apps.call("speech", "readText", edit.value, name.value.trim() || lib.titleFrom(edit.value));
        if (!r.ok) throw new Error(r.error);
        say(r.note || "Saved to Documents, Read aloud");
        window.ivri.apps.call("speech", "reveal", r.out).catch(() => {});
      } catch (err) { say(errText(err)); }
      finally { off(); b.disabled = false; }
    };
    body.querySelector(".pr-open").onclick = async () => {
      ctx.beforeDialog();
      try {
        const r = await ctx.call("openFile");
        if (r) { load({ title: r.title, text: r.text }); say(`Opened ${r.file}. Save it to keep it here`); }
      } catch (err) { say(errText(err)); }
      finally { ctx.afterDialog(); }
    };
    list.addEventListener("click", async (e) => {
      const del = e.target.closest("[data-del]");
      if (del) { await ctx.call("remove", del.dataset.del).catch(() => {}); if (current.id === del.dataset.del) current.id = null; return; }
      const row = e.target.closest("[data-id]");
      if (!row) return;
      try {
        const s = await ctx.call("get", row.dataset.id);
        if (e.target.closest("[data-play]")) return start(s);
        load(s);
      } catch (err) { say(errText(err)); }
    });
    list.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("[data-id]")) e.target.click(); });
    ctx.on("changed", drawList);
    drawList();
    // Opened with { text } (from Ask, say): load it
    if (ctx.options && ctx.options.text) load({ title: ctx.options.title, text: ctx.options.text });
    return { receive: (o) => { if (o && o.text) load(o); } };
  },
});
})();
