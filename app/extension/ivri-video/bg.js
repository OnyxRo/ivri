// Ivri Video, the background side: notices video files a page loads (any
// MP4 or WebM, even when the player hides it), saves files with Chrome's own
// downloader (so signed-in pages work), and hands streams like YouTube to
// Ivri, which downloads them with yt-dlp. Records a tab for videos with no
// link to download.
const IVRI = "http://127.0.0.1:47822";
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv)(\?|#|$)/i;
const SKIP_HOSTS = /(^|\.)(googlevideo\.com|youtube\.com|ytimg\.com)$/i; // YouTube serves pieces; Ivri reads the page instead
const MIN_BYTES = 300 * 1024;

const key = (tabId) => `media:${tabId}`;

async function remember(tabId, item) {
  if (tabId < 0) return;
  const k = key(tabId);
  const list = (await chrome.storage.session.get(k))[k] || [];
  const plain = item.url.split("#")[0];
  const had = list.find((x) => x.url.split("#")[0] === plain);
  if (had) { if (item.bytes && !had.bytes) { had.bytes = item.bytes; await chrome.storage.session.set({ [k]: list }); } return; }
  list.unshift(item);
  await chrome.storage.session.set({ [k]: list.slice(0, 25) });
  chrome.action.setBadgeText({ tabId, text: String(Math.min(list.length, 25)) });
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#5b6cff" });
}

function header(h, name) {
  const x = (h || []).find((y) => y.name.toLowerCase() === name);
  return x ? x.value : "";
}

chrome.webRequest.onResponseStarted.addListener((d) => {
  if (d.tabId < 0 || !/^https?:/.test(d.url)) return;
  let host = "";
  try { host = new URL(d.url).hostname; } catch { return; }
  if (SKIP_HOSTS.test(host)) return;
  const type = header(d.responseHeaders, "content-type").toLowerCase();
  const isVideo = type.startsWith("video/") || (VIDEO_EXT.test(d.url) && !/mpegurl|dash|text|json|html/.test(type));
  if (!isVideo || /mp2t|iso.segment/.test(type)) return;
  const range = header(d.responseHeaders, "content-range").match(/\/(\d+)$/);
  const bytes = range ? +range[1] : +header(d.responseHeaders, "content-length") || 0;
  if (bytes && bytes < MIN_BYTES) return;
  remember(d.tabId, { url: d.url, type: type || "video", bytes, at: Date.now() });
}, { urls: ["<all_urls>"] }, ["responseHeaders"]);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url) { chrome.storage.session.remove(key(tabId)); chrome.action.setBadgeText({ tabId, text: "" }); }
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(key(tabId)));

function nameFor(title, url) {
  let ext = "mp4";
  try { const m = new URL(url).pathname.match(/\.(mp4|m4v|webm|mov|mkv)$/i); if (m) ext = m[1].toLowerCase(); } catch {}
  const t = String(title || "").replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);
  return t ? `${t}.${ext}` : undefined;
}

async function saveFile(url, title) {
  try {
    await chrome.downloads.download({ url, filename: nameFor(title, url), conflictAction: "uniquify" });
    return { ok: true, message: "Saving to Downloads" };
  } catch (e) {
    return { ok: false, message: `Chrome couldn't save it: ${e.message}` };
  }
}

// Sites that need you signed in. Ivri's downloader can't read Chrome's
// cookie file, so their cookies go along with the download (to Ivri on this
// computer only) and Ivri deletes its copy when the download ends
const SIGN_IN_SITES = /(^|\.)(x\.com|twitter\.com|instagram\.com)$/i;
async function signInFor(page) {
  let host = "";
  try { host = new URL(page).hostname; } catch { return null; }
  if (!SIGN_IN_SITES.test(host) || !chrome.cookies) return null;
  const base = host.split(".").slice(-2).join(".");
  try {
    const list = await chrome.cookies.getAll({ domain: base });
    return list.map(({ domain, hostOnly, path, secure, expirationDate, name, value }) => ({ domain, hostOnly, path, secure, expirationDate, name, value }));
  } catch { return null; }
}

async function toIvri(page, title) {
  try {
    const cookies = await signInFor(page);
    const r = await fetch(`${IVRI}/v1/download`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: page, title, cookies }) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, id: j.id || null, message: "Ivri is downloading it" } : { ok: false, message: j.error || "Ivri refused it" };
  } catch {
    return { ok: false, message: "Open Ivri to download this one" };
  }
}

async function ivriUp() {
  try { const r = await fetch(`${IVRI}/v1/hello`); return r.ok; } catch { return false; }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === "offscreen") return false; // for the recorder
  (async () => {
    if (msg.type === "download") {
      const v = msg.video || {};
      reply(v.file ? await saveFile(v.file, v.title) : await toIvri(v.page || (sender.tab && sender.tab.url), v.title));
    } else if (msg.type === "save") reply(await saveFile(msg.url, msg.title));
    else if (msg.type === "ivri") reply(await toIvri(msg.url, msg.title));
    else if (msg.type === "status") reply({ ivri: await ivriUp() });
    else if (msg.type === "job") {
      try { const r = await fetch(`${IVRI}/v1/job?id=${encodeURIComponent(msg.id)}`); reply(await r.json()); }
      catch { reply({ ok: false, unreachable: true }); }
    }
    else if (msg.type === "recStart") reply(await recStart(msg));
    else if (msg.type === "recStop") reply(await recStop());
    else if (msg.type === "recState") {
      const rec = await getRec(), last = (await chrome.storage.session.get(LAST))[LAST] || null;
      let job = null;
      if (!rec && last && last.saving) { try { job = await (await fetch(`${IVRI}/v1/job?id=${encodeURIComponent(last.id)}`)).json(); } catch {} }
      reply({ rec, seconds: rec ? Math.floor((Date.now() - rec.started) / 1000) : 0, last, job });
    }
    else if (msg.type === "recTick") { const rec = await getRec(); if (rec && rec.id === msg.id) paintRec(rec, msg.seconds); reply(null); }
    else if (msg.type === "recEnded") { await recEnded(msg); reply(null); }
    else if (msg.type === "poll") {
      try {
        const r = await fetch(`${IVRI}/v1/poll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ since: msg.since, state: msg.state, tab: sender.tab ? sender.tab.id : null }) });
        reply(r.ok ? await r.json() : { ok: false });
      } catch { reply({ ok: false }); }
    }
    else reply(null);
  })();
  return true;
});

// Recording a tab, for videos with no link to download (a video inside a
// Claude chat, a signed-in page). tabCapture needs you to have clicked the
// helper on that tab: the popup's Record button or the shortcut (Alt+Shift+R)
// gets the stream id, and the offscreen page records it and sends it to
// Ivri, which saves an MP4 in Downloads. The toolbar icon shows the time.
const REC = "rec", LAST = "recLast";
const clock = (s) => { s = Math.max(0, s | 0); const h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0, r = String(s % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`; };
// The icon's badge fits about four characters
const badgeTime = (s) => (s < 600 ? clock(s) : s < 3600 ? `${(s / 60) | 0}m` : `${(s / 3600) | 0}h${(((s % 3600) / 60) | 0) || ""}`);

const getRec = async () => (await chrome.storage.session.get(REC))[REC] || null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["USER_MEDIA"], justification: "Records the tab you asked to record" });
}

function paintRec(rec, seconds) {
  const text = rec ? badgeTime(seconds) : "";
  chrome.action.setBadgeText({ text });
  if (rec) chrome.action.setBadgeText({ tabId: rec.tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: "#e5484d" });
  chrome.action.setTitle({ title: rec ? `Ivri Video: recording ${clock(seconds)} (click to stop)` : "Ivri Video" });
}

async function recStart({ streamId, tabId, title, page }) {
  if (await getRec()) return { ok: false, message: "Already recording another tab" };
  let r, j;
  try {
    r = await fetch(`${IVRI}/v1/record/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, page }) });
    j = await r.json().catch(() => ({}));
  } catch { return { ok: false, message: "Open Ivri to record" }; }
  if (!r.ok) return { ok: false, message: j.error || "Ivri refused it" };
  try {
    await ensureOffscreen();
    const res = await chrome.runtime.sendMessage({ target: "offscreen", type: "start", streamId, id: j.id, maxSeconds: j.maxSeconds });
    if (!res || !res.ok) throw new Error((res && res.message) || "Couldn't record this tab");
  } catch (e) {
    fetch(`${IVRI}/v1/record/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: j.id }) }).catch(() => {});
    return { ok: false, message: e.message };
  }
  const rec = { id: j.id, tabId, title, started: Date.now(), maxSeconds: j.maxSeconds };
  await chrome.storage.session.set({ [REC]: rec, [LAST]: null });
  paintRec(rec, 0);
  return { ok: true, id: j.id };
}

async function recStop() {
  const rec = await getRec();
  if (!rec) return { ok: true };
  try { await chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }); return { ok: true }; }
  catch {
    // The recorder is gone: let Ivri save what it got
    fetch(`${IVRI}/v1/record/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: rec.id }) }).catch(() => {});
    await recEnded({ id: rec.id, saving: true });
    return { ok: true };
  }
}

async function recEnded(msg) {
  const rec = await getRec();
  await chrome.storage.session.set({ [REC]: null, [LAST]: { id: msg.id, error: msg.error || null, saving: !!msg.saving, at: Date.now() } });
  if (rec) chrome.action.setBadgeText({ tabId: rec.tabId, text: "" }).catch(() => {});
  paintRec(null, 0);
  chrome.offscreen.closeDocument().catch(() => {});
}

// The shortcut counts as clicking the helper on this tab, which tabCapture needs
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "record") return;
  if (await getRec()) return recStop();
  if (!tab || !/^https?:/.test(tab.url || "")) return;
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const r = await recStart({ streamId, tabId: tab.id, title: tab.title, page: tab.url });
    if (!r.ok) { chrome.action.setBadgeText({ tabId: tab.id, text: "!" }); chrome.action.setTitle({ tabId: tab.id, title: `Ivri Video: ${r.message}` }); }
  } catch (e) { chrome.action.setTitle({ tabId: tab.id, title: `Ivri Video: couldn't record (${e.message})` }); }
});

// Say hello so the Ivri panel knows the helper is installed
const hello = () => fetch(`${IVRI}/v1/hello?from=extension&v=${chrome.runtime.getManifest().version}`).catch(() => {});
chrome.runtime.onStartup.addListener(hello);
chrome.runtime.onInstalled.addListener(() => { hello(); injectOpenTabs(); });

// Tabs that were open before the helper was installed or reloaded don't get
// the page script on their own
async function injectOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const t of tabs) chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ["content.js"] }).catch(() => {});
}
