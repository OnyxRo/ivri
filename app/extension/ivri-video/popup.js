// Ivri Video toolbar popup: speed for this tab's video, and every video on
// the page with a way to download it, and recording this tab.
const $ = (s) => document.querySelector(s);
const PRESETS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const label = (s) => `${(+s).toFixed(2).replace(/0$/, "").replace(/\.0$/, "")}x`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const time = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");
const size = (b) => (b ? (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`) : "");
let tab = null, speed = 1;

function paintSpeed() {
  $(".cur").textContent = label(speed);
  $(".presets").querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.s === speed));
}

async function setSpeed(s) {
  speed = Math.min(16, Math.max(0.25, Math.round(s * 100) / 100));
  paintSpeed();
  await chrome.storage.local.set({ speed, ...(speed !== 1 ? { lastSpeed: speed } : {}) });
  if (tab) chrome.tabs.sendMessage(tab.id, { type: "speed", value: speed }).catch(() => {});
}

// The badge on the video, so a stray V press isn't a dead end
let shown = true;
function paintBadge() {
  const b = $(".badge");
  b.textContent = shown ? "Shown" : "Hidden";
  b.classList.toggle("on", shown);
  b.setAttribute("aria-pressed", String(shown));
}
$(".badge").onclick = async () => {
  shown = !shown;
  paintBadge();
  await chrome.storage.local.set({ hidden: !shown });
  if (tab) chrome.tabs.sendMessage(tab.id, { type: "badge", shown }).catch(() => {});
};

$(".presets").innerHTML = PRESETS.map((s) => `<button data-s="${s}">${label(s)}</button>`).join("");
$(".presets").onclick = (e) => { const b = e.target.closest("[data-s]"); if (b) setSpeed(+b.dataset.s); };
$(".speed").onclick = (e) => { const b = e.target.closest("[data-n]"); if (b) setSpeed(speed + +b.dataset.n); };

function send(msg, el) {
  const m = el.closest("section").querySelector(".msg") || el.closest("section").appendChild(Object.assign(document.createElement("div"), { className: "msg" }));
  m.textContent = "Starting...";
  chrome.runtime.sendMessage(msg, (r) => { m.textContent = (r && r.message) || "Couldn't start the download"; });
}

async function load() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const st = await chrome.storage.local.get({ speed: 1, hidden: false });
  speed = +st.speed || 1;
  paintSpeed();
  shown = !st.hidden;
  paintBadge();

  chrome.runtime.sendMessage({ type: "status" }, (r) => {
    const el = $(".status");
    el.textContent = r && r.ivri ? "Ivri connected" : "Ivri isn't running";
    el.classList.toggle("up", !!(r && r.ivri));
  });

  if (!tab || !/^https?:/.test(tab.url || "")) { $(".list").innerHTML = `<p class="hint">Open a web page with a video.</p>`; return; }
  let found = [];
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => (window.__ivriVideoList ? window.__ivriVideoList() : []) });
    found = res.flatMap((r) => r.result || []);
  } catch {}
  const playing = found.find((v) => v.playing);
  if (playing) { speed = playing.speed; paintSpeed(); }
  const k = `media:${tab.id}`;
  const seen = (await chrome.storage.session.get(k))[k] || [];

  const rows = [], files = new Set(), streams = new Set();
  for (const v of found) {
    const dims = v.width ? `${v.width}×${v.height}` : "";
    if (v.file) {
      if (files.has(v.file)) continue;
      files.add(v.file.split("#")[0]);
      rows.push({ name: v.title || "Video", sub: ["Video file", dims, time(v.duration)].filter(Boolean).join(" · "), act: "save", url: v.file, title: v.title });
    } else if (!streams.has(v.page)) {
      streams.add(v.page);
      rows.push({ name: v.title || "Video", sub: ["Stream, downloaded by Ivri", dims, time(v.duration)].filter(Boolean).join(" · "), act: "ivri", url: v.page, title: v.title });
    }
  }
  for (const m of seen) {
    if (files.has(m.url.split("#")[0])) continue;
    files.add(m.url.split("#")[0]);
    let name = "Video file";
    try { name = decodeURIComponent(new URL(m.url).pathname.split("/").pop()) || name; } catch {}
    rows.push({ name, sub: ["Loaded by the page", m.type, size(m.bytes)].filter(Boolean).join(" · "), act: "save", url: m.url, title: tab.title });
  }
  if (!rows.length) rows.push({ name: "No video found yet", sub: "Play it first, or let Ivri try the page (works on about 1,800 sites)", act: "ivri", url: tab.url, title: tab.title });

  $(".list").innerHTML = rows.map((r, i) => `<div class="row"><div class="t"><div class="n" title="${esc(r.url)}">${esc(r.name)}</div><div class="s">${esc(r.sub)}</div></div><button data-i="${i}">${r.act === "save" ? "Save" : "Ivri"}</button></div>`).join("");
  $(".list").onclick = (e) => {
    const b = e.target.closest("[data-i]"); if (!b) return;
    const r = rows[+b.dataset.i];
    send({ type: r.act, url: r.url, title: r.title }, b);
  };
}

// Recording: the button starts or stops it, the line beside it says how it's going
const clock = (s) => { s = Math.max(0, s | 0); const h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0, r = String(s % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`; };
let recNote = "";
function paintRec(st) {
  const btn = $(".rec-btn"), line = $(".rec-state");
  const live = !!(st && st.rec);
  btn.textContent = live ? "Stop" : "Record";
  btn.classList.toggle("on", live);
  btn.disabled = !live && !(tab && /^https?:/.test(tab.url || ""));
  line.classList.toggle("live", live);
  if (live) { line.textContent = `Recording ${clock(st.seconds)}${st.rec.tabId !== (tab && tab.id) ? " (another tab)" : ""}`; return; }
  const last = st && st.last, job = st && st.job;
  let text = recNote;
  if (last && Date.now() - last.at < 10 * 60 * 1000) {
    if (job && job.ok && job.state === "working") text = `Making the MP4${job.fraction != null ? ` ${Math.round(job.fraction * 100)}%` : ""}`;
    else if (job && job.ok && job.state === "done") text = /\.webm$/i.test(job.name || "") ? "Saved to Downloads (as WebM)" : "Saved to Downloads";
    else if (job && job.ok && job.state === "failed") text = job.error || "Not saved";
    else if (last.error) text = last.error;
    else if (!last.saving) text = "Ivri closed before it was saved";
  }
  line.textContent = text;
}
async function refreshRec() {
  const st = await chrome.runtime.sendMessage({ type: "recState" }).catch(() => null);
  paintRec(st);
}
$(".rec-btn").onclick = async () => {
  const btn = $(".rec-btn");
  btn.disabled = true;
  recNote = "";
  if (btn.classList.contains("on")) await chrome.runtime.sendMessage({ type: "recStop" }).catch(() => null);
  else {
    try {
      // Has to happen here: clicking the helper is what lets it capture this tab
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      const r = await chrome.runtime.sendMessage({ type: "recStart", streamId, tabId: tab.id, title: tab.title, page: tab.url });
      if (!r || !r.ok) recNote = (r && r.message) || "Couldn't start recording";
    } catch (e) { recNote = `Couldn't record this tab: ${e.message}`; }
  }
  btn.disabled = false;
  refreshRec();
};

load().then(refreshRec);
setInterval(refreshRec, 1000);
