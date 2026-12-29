// Video app helpers that don't need Electron: what yt-dlp and ffmpeg are
// asked to do, and how their output is read. Tested in test/video.test.js.
const path = require("path");

const QUALITIES = ["best", "1080", "720", "audio"];
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

// Sites with their own icon in the panel; anything else yt-dlp knows still works
const SITES = [
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, "YouTube", "youtube-logo"],
  [/(^|\.)tiktok\.com$/, "TikTok", "tiktok-logo"],
  [/(^|\.)(twitter|x)\.com$/, "X", "x-logo"],
  [/(^|\.)instagram\.com$/, "Instagram", "instagram-logo"],
  [/(^|\.)reddit\.com$|(^|\.)redd\.it$/, "Reddit", "reddit-logo"],
  [/(^|\.)facebook\.com$|(^|\.)fb\.watch$/, "Facebook", "facebook-logo"],
  [/(^|\.)twitch\.tv$/, "Twitch", "twitch-logo"],
];

function siteOf(url) {
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return null; }
  for (const [rx, name, icon] of SITES) if (rx.test(host)) return { name, icon, host };
  return { name: host, icon: "globe-simple", host };
}

const isWeb = (s) => { try { return /^https?:$/.test(new URL(String(s).trim()).protocol); } catch { return false; } };

// Pages that are known to hold no downloadable video, so the panel says so
// up front instead of after a failed try
function knownNoVideo(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return /(^|\.)(claude\.ai|chatgpt\.com|mail\.google\.com|docs\.google\.com|github\.com)$/.test(h);
  } catch { return false; }
}

const speedLabel = (s) => `${String(s).replace(/^0\./, "0.")}x`;
const validSpeed = (s) => Number.isFinite(+s) && +s >= 0.25 && +s <= 4;

// Sites that often need you signed in. yt-dlp can't read Chrome's own cookie
// file any more (Chrome locks it and encrypts it for Chrome only), so the
// Ivri Video helper sends that site's cookies along with the download instead
const COOKIE_SITES = /(^|\.)(instagram\.com|x\.com|twitter\.com)$/i;
function wantsCookies(url) {
  try { return COOKIE_SITES.test(new URL(url).hostname); } catch { return false; }
}
// yt-dlp couldn't read Chrome's cookies (Chrome locks them while it's open)
const cookieTrouble = (text) => /cookie database|cookies from browser|DPAPI|decrypt|could not find chrome cookies/i.test(String(text || ""));

// Cookies from the helper (chrome.cookies objects) as a Netscape cookies.txt
// for yt-dlp, keeping only the download's own site
function cookieText(list, url) {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { return ""; }
  const base = host.split(".").slice(-2).join(".");
  const clean = (s) => String(s == null ? "" : s).replace(/[\t\r\n]/g, "");
  const rows = (Array.isArray(list) ? list : []).filter((c) => c && c.name && typeof c.domain === "string"
    && (c.domain.replace(/^\./, "").toLowerCase() === base || c.domain.toLowerCase().endsWith("." + base)));
  if (!rows.length) return "";
  return ["# Netscape HTTP Cookie File", ...rows.map((c) => {
    const d = clean(c.domain), dot = d.startsWith(".") || c.hostOnly === false ? "TRUE" : "FALSE";
    return [d, dot, clean(c.path || "/"), c.secure ? "TRUE" : "FALSE", Math.floor(+c.expirationDate || 0), clean(c.name), clean(c.value)].join("\t");
  })].join("\n") + "\n";
}

// An X link that isn't a single post (the home feed, a profile): yt-dlp can't
// tell which video you meant
function xNotAPost(url) {
  try {
    const u = new URL(url);
    return /(^|\.)(x|twitter)\.com$/i.test(u.hostname) && !/\/status(es)?\/\d+/.test(u.pathname);
  } catch { return false; }
}

// The command as you'd type it yourself, shown in the panel
function commandLine(url, { cookies = false, cookieJar = false, quality = "best" } = {}) {
  const parts = ["yt-dlp"];
  if (cookieJar) parts.push("--cookies <your sign-in from Chrome>");
  else if (cookies) parts.push("--cookies-from-browser chrome");
  if (quality === "audio") parts.push("-x --audio-format mp3");
  else if (quality !== "best") parts.push(`-S res:${quality}`);
  parts.push(`"${String(url).replace(/"/g, "%22")}"`);
  return parts.join(" ");
}

// yt-dlp arguments for a download into dir. Video comes out as MP4 (H.264
// first, so Windows plays it), audio only as MP3.
// jsRuntime: "node" or "node:<path>", so yt-dlp can solve YouTube's player
// challenges (without one it warns and some formats go missing)
function ytArgs(url, { quality = "best", dir, ffmpegDir, cookies = false, cookieFile = null, jsRuntime = null } = {}) {
  const q = QUALITIES.includes(quality) ? quality : "best";
  const args = ["--no-playlist", "--newline", "--progress", "--no-colors", "--windows-filenames",
    "--encoding", "utf-8",
    "--progress-template", "download:@@%(progress.downloaded_bytes)s/%(progress.total_bytes)s/%(progress.total_bytes_estimate)s",
    "--print", "after_move:@@FILE %(filepath)s",
    "-o", path.join(dir, "%(title).90B [%(id)s].%(ext)s")];
  if (ffmpegDir) args.push("--ffmpeg-location", ffmpegDir);
  if (jsRuntime) args.push("--js-runtimes", jsRuntime);
  if (cookieFile) args.push("--cookies", cookieFile);
  else if (cookies) args.push("--cookies-from-browser", "chrome");
  if (q === "audio") args.push("-f", "ba/b", "-x", "--audio-format", "mp3");
  else {
    const res = q === "best" ? "res" : `res:${q}`;
    args.push("-S", `${res},vcodec:h264,ext:mp4:m4a`, "--merge-output-format", "mp4");
  }
  args.push("--", url);
  return args;
}

// A yt-dlp output line: progress (0 to 1), the finished file, or nothing
function readYtLine(line) {
  const s = String(line).trim();
  if (s.startsWith("@@FILE ")) return { file: s.slice(7).trim() };
  const m = s.match(/^@@(\w+)\/(\w+)\/([\w.]+)$/);
  if (m) {
    const done = +m[1], total = +m[2] || +m[3];
    if (Number.isFinite(done) && total > 0) return { fraction: Math.max(0, Math.min(1, done / total)) };
    return {};
  }
  if (/^\[Merger\]|^\[ExtractAudio\]|^\[VideoConvertor\]/.test(s)) return { stage: "Finishing" };
  return null;
}

// The last ERROR line, in plain words where we can
function ytError(text) {
  const lines = String(text || "").split(/\r?\n/).filter((l) => /ERROR/.test(l));
  const last = (lines.pop() || "").replace(/^.*?ERROR:\s*/, "").replace(/^\[[^\]]+\]\s*[\w-]+:\s*/, "").trim();
  if (!last) return "The download stopped without saying why";
  if (/Unsupported URL/i.test(last)) return "No video found on that page";
  if (/login|sign in|cookies|authentication|private/i.test(last)) return "That video needs a sign-in, so it can't be downloaded";
  if (/not available|unavailable|removed|deleted/i.test(last)) return "That video isn't available";
  if (/getaddrinfo|resolve|network|timed out|connection/i.test(last)) return "Couldn't reach the site. Check the internet connection";
  if (/HTTP Error 403/i.test(last)) return "The site refused the download. Updating the downloader often fixes this";
  return last.length > 140 ? last.slice(0, 137) + "..." : last;
}

// atempo takes 0.5 to 100 per filter, so slower speeds are chained
function atempoChain(speed) {
  const parts = [];
  let s = +speed;
  while (s < 0.5) { parts.push(0.5); s /= 0.5; }
  parts.push(+s.toFixed(4));
  return parts.map((p) => `atempo=${p}`).join(",");
}

const AUDIO_EXT = new Set(["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac", "wma"]);

// "clip.mp4" at 2x → "clip (2x).mp4" next to it; ffmpeg arguments to make it
function speedJob(file, speed) {
  const ext = path.extname(file).slice(1).toLowerCase();
  const audioOnly = AUDIO_EXT.has(ext);
  const outExt = audioOnly ? (ext === "wav" || ext === "flac" ? ext : "mp3") : "mp4";
  const base = path.basename(file, path.extname(file)).replace(/ \((?:\d+(?:\.\d+)?)x\)$/, "");
  const out = path.join(path.dirname(file), `${base} (${speedLabel(speed)}).${outExt}`);
  const a = atempoChain(speed);
  const args = ["-hide_banner", "-y", "-i", file];
  if (audioOnly) args.push("-vn", "-filter:a", a);
  else args.push("-filter:v", `setpts=PTS/${speed}`, "-filter:a", a, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart");
  return { out, args, audioOnly };
}

// Links straight to a video file, downloaded as they are instead of through yt-dlp
const FILE_EXT = /\.(mp4|m4v|webm|mov|mkv|avi|mp3|m4a)$/i;
function isFileLink(url) {
  try { return FILE_EXT.test(new URL(url).pathname); } catch { return false; }
}
const isMediaType = (t) => /^(video|audio)\//i.test(String(t || ""));
const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
const TYPE_EXT = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-matroska": "mkv", "audio/mpeg": "mp3", "audio/mp4": "m4a" };

// A safe file name from the server's name, else the link's, else the type
function fileNameFor(url, disposition, type) {
  let name = "";
  const d = String(disposition || "");
  const star = d.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i), plain = d.match(/filename\s*=\s*"?([^";]+)"?/i);
  try { name = decodeURIComponent((star && star[1]) || (plain && plain[1]) || ""); } catch { name = (plain && plain[1]) || ""; }
  if (!name) { try { name = decodeURIComponent(new URL(url).pathname.split("/").pop() || ""); } catch {} }
  name = name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "video";
  if (!/\.[a-z0-9]{2,4}$/i.test(name)) name += "." + (TYPE_EXT[String(type || "").split(";")[0].trim().toLowerCase()] || "mp4");
  return name;
}

// "clip.mp4", then "clip (2).mp4" if that's taken
function uniquePath(dir, name, exists = require("fs").existsSync) {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name), n = 2;
  while (exists(p) || exists(p + ".part")) p = path.join(dir, `${stem} (${n++})${ext}`);
  return p;
}

// Recording a tab, for videos with no link to download (a video inside a
// Claude chat or another signed-in page). The Chrome helper records the tab
// with chrome.tabCapture and sends the WebM in one-second pieces; Ivri
// writes them to a temporary file and turns it into an MP4 in Downloads.
const RECORD_MAX_SECONDS = 60 * 60;
const RECORD_MAX_BYTES = 4 * 1024 ** 3;
const RECORD_CHUNK_MAX = 16 * 1024 * 1024;
const RECORD_STALE_MS = 45 * 1000; // no piece for this long: the helper is gone, save what came

// 83 -> "1:23", 3725 -> "1:02:05"
function clock(seconds) {
  const s = Math.max(0, Math.floor(+seconds || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

// "Claude - My chat (recorded 2026-12-14 15.04).mp4"
function recordName(title, when = new Date()) {
  const t = String(title || "").replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80).replace(/[. ]+$/, "");
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())} ${p(when.getHours())}.${p(when.getMinutes())}`;
  return `${t || "Tab recording"} (recorded ${stamp}).mp4`;
}

// Is this piece of a recording the next one, and within the limits? A
// string says why not; "again" is a piece already written (a retry)
function chunkCheck(rec, seq, size, now = Date.now()) {
  if (!Number.isInteger(seq) || seq < 0) return "bad piece number";
  if (seq < rec.seq) return "again";
  if (seq > rec.seq) return "a piece of the recording went missing";
  if (!size) return "empty piece";
  if (size > RECORD_CHUNK_MAX) return "piece too big";
  if (rec.bytes + size > RECORD_MAX_BYTES) return "limit";
  if (now - rec.started > (RECORD_MAX_SECONDS + 30) * 1000) return "limit";
  return null;
}

// ffmpeg arguments for the WebM from Chrome to an MP4 Windows plays. Chrome's
// recording has a variable frame rate and can be an odd size, which H.264
// with yuv420p refuses, so it's made 30 fps and rounded down to even
function recordArgs(input, out) {
  return ["-hide_banner", "-y", "-fflags", "+genpts", "-i", input,
    "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-r", "30",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out];
}

module.exports = { RECORD_MAX_SECONDS, RECORD_MAX_BYTES, RECORD_CHUNK_MAX, RECORD_STALE_MS, clock, recordName, chunkCheck, recordArgs, wantsCookies, cookieTrouble, cookieText, xNotAPost,commandLine, isFileLink, isMediaType, BROWSER_UA, fileNameFor, uniquePath, QUALITIES, SPEEDS, siteOf, isWeb, knownNoVideo, speedLabel, validSpeed, ytArgs, readYtLine, ytError, atempoChain, speedJob };
