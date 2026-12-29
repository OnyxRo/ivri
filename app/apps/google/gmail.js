// Gmail and Google sign-in addresses. Pure functions, no Electron.

const GMAIL = "https://mail.google.com/mail/";

// Gmail's full-window compose, addressed to one person
function composeUrl(to, { subject = "", body = "" } = {}) {
  const q = new URLSearchParams({ view: "cm", fs: "1", to: String(to || "").trim() });
  if (subject) q.set("su", subject);
  if (body) q.set("body", body);
  return GMAIL + "?" + q.toString();
}

const signInUrl = (next = GMAIL) => "https://accounts.google.com/ServiceLogin?" + new URLSearchParams({ continue: next }).toString();

// Pages that stay inside the Google window (sign-in can hop across several
// Google hosts); anything else opens in the normal browser
function isGoogleAuthOrMail(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:") return false;
  return u.hostname === "google.com" || u.hostname.endsWith(".google.com") || u.hostname === "accounts.youtube.com";
}

// Google blocks sign-in from browsers it doesn't recognise. Electron's own
// user agent names Electron, so present the plain Chrome string it's built on.
const chromeUA = (chromeVersion) =>
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${String(chromeVersion).split(".")[0]}.0.0.0 Safari/537.36`;

// accounts.google.com/ListAccounts answers ["gaia.l.a.r", [[..., name, email, ...], ...]]
function parseAccounts(text) {
  let data;
  try { data = JSON.parse(String(text).replace(/^\)\]\}'\s*/, "")); } catch { return []; }
  const rows = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
  return rows
    .filter((r) => Array.isArray(r) && typeof r[3] === "string" && r[3].includes("@"))
    .map((r) => ({ name: typeof r[2] === "string" ? r[2] : "", email: r[3] }));
}

module.exports = { GMAIL, composeUrl, signInUrl, isGoogleAuthOrMail, chromeUA, parseAccounts };
