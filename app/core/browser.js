// The browser tab you're on, for any app that needs it (Bookmarks saves it,
// Ask's Page scope mentions it). Works with Chrome and Edge:
// browser-tab.ps1 finds whichever of them you used last and reads its address
// bar through UI Automation, and browser-nav.ps1 sends that tab somewhere new.
// The cleanup of what the address bar shows is plain JS and tested.
const path = require("path");
const { execFile } = require("child_process");
const testmode = require("./testmode");

const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

// What the address bar shows, turned into a real address.
//   "C:/Users/me/a b.pdf"          -> "file:///C:/Users/me/a%20b.pdf"
//   "example.com/2026/09/..."  -> "https://example.com/2026/09/..."
//   "https://..." "file:///..." "edge://settings" stay as they are
// Returns null for anything that isn't an address (a half typed search).
function normalizeAddress(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  // A Windows path, which is how Chrome and Edge show local files
  if (/^[a-zA-Z]:[\\/]/.test(s)) {
    const parts = s.replace(/\\/g, "/").split("/");
    const drive = parts.shift().toUpperCase();
    return "file:///" + [drive, ...parts.map((p) => encodeURIComponent(safeDecode(p)))].join("/");
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  if (/^(about|data|view-source|mailto):/i.test(s)) return s;
  // A bare host and path: the browser hid "https://"
  if (/^localhost(:\d+)?([/?#]|$)/i.test(s) || /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(s)) return "https://" + s;
  return null;
}

// "Article - Google Chrome", "Article - Personal - Microsoft Edge" -> "Article"
function cleanTitle(title) {
  return String(title || "")
    .replace(/\s+and \d+ more pages?\b.*$/i, "")
    .replace(/\s+[-–]\s+(Google Chrome|Microsoft\u200b?\s?Edge)\s*$/u, "")
    .replace(/\s+[-–]\s+(Personal|Work|Profile \d+)\s*$/i, "")
    .trim();
}

const isWebAddress = (u) => /^https?:\/\//i.test(String(u || ""));
const isFileAddress = (u) => /^file:\/\//i.test(String(u || ""));

function runPs(script, args = [], timeout = 8000) {
  return new Promise((resolve) => {
    execFile("powershell.exe", [...PS, path.join(__dirname, script), ...args], { windowsHide: true, timeout }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || "").trim(), error: err ? String(stderr || err.message).trim() : null });
    });
  });
}

// The tab you're on: { url, title, browser, hwnd }, or null.
// IVRI_NO_BROWSER_TAB=1 turns this off (tests set it so a real window doesn't leak in).
async function activeTab() {
  // Test mode: a made-up tab, never the real browser
  if (testmode.on) return testmode.activeTab();
  if (process.platform !== "win32" || process.env.IVRI_NO_BROWSER_TAB === "1") return null;
  const r = await runPs("browser-tab.ps1");
  if (!r.ok || !r.stdout) return null;
  let j;
  try { j = JSON.parse(r.stdout); } catch { return null; }
  const url = normalizeAddress(j.raw);
  if (!url) return null;
  return { url, title: cleanTitle(j.title), browser: j.browser === "msedge" ? "edge" : "chrome", hwnd: j.hwnd };
}

// Point that tab at a new address. Resolves { ok, error }.
async function navigate(hwnd, url) {
  if (testmode.on) { testmode.record.opened.push({ how: "navigate", target: String(url) }); return { ok: true }; }
  if (process.platform !== "win32") return { ok: false, error: "Only works on Windows" };
  const r = await runPs("browser-nav.ps1", ["-Hwnd", String(hwnd), "-Url", url]);
  return r.ok ? { ok: true } : { ok: false, error: r.error || "Couldn't change the page" };
}

module.exports = { normalizeAddress, cleanTitle, isWebAddress, isFileAddress, activeTab, navigate };
