// Google sign-in the way desktop apps do it: open Google's consent page in
// Chrome, get the answer back on a one-time 127.0.0.1 address, swap the code
// for tokens (OAuth 2.0 for installed apps, with PKCE). Pure helpers here;
// the service does the network and the local listener.
const crypto = require("crypto");

const SCOPES = [
  "openid", "email", "profile",
  // modify: archive, mark read, trash (Tasks treats the inbox as a to-do list);
  // settings.basic: the filter behind "Block sender"
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.settings.basic",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/contacts.readonly",
];
const CONTACTS = "https://www.googleapis.com/auth/contacts.readonly";
// People's Google Contacts sync needs this one; sign-ins from before it was asked for lack it
const canContacts = (scope) => String(scope || "").split(/\s+/).includes(CONTACTS);
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function pkce() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge, state: b64url(crypto.randomBytes(16)) };
}

// The JSON Google gives you for a "Desktop app" OAuth client
function parseClientFile(text) {
  let j;
  try { j = JSON.parse(String(text)); } catch { throw new Error("That isn't a Google client file"); }
  const c = j.installed || j.web || j;
  if (j.web) throw new Error("That client is a web app. Create one of type Desktop app instead");
  const id = String(c.client_id || "").trim();
  if (!/\.apps\.googleusercontent\.com$/.test(id)) throw new Error("No client ID found in that file");
  return { clientId: id, clientSecret: String(c.client_secret || "").trim() };
}

function cleanClient(id, secret) {
  const clientId = String(id || "").trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error("The client ID ends in .apps.googleusercontent.com");
  return { clientId, clientSecret: String(secret || "").trim() };
}

function authUrl({ clientId, redirect, challenge, state, loginHint, scopes = SCOPES }) {
  const q = new URLSearchParams({
    client_id: clientId, redirect_uri: redirect, response_type: "code", scope: scopes.join(" "),
    code_challenge: challenge, code_challenge_method: "S256", state,
    access_type: "offline", prompt: "consent", include_granted_scopes: "true",
  });
  if (loginHint) q.set("login_hint", loginHint);
  return `${AUTH}?${q}`;
}

// What came back on the loopback address
function parseCallback(reqUrl, state) {
  const u = new URL(reqUrl, "http://127.0.0.1");
  if (u.pathname === "/favicon.ico") return { ignore: true };
  const err = u.searchParams.get("error");
  if (err) return { error: err === "access_denied" ? "Sign-in was cancelled" : `Google said: ${err}` };
  if (u.searchParams.get("state") !== state) return { error: "The sign-in answer didn't match. Try again" };
  const code = u.searchParams.get("code");
  return code ? { code } : { error: "Google sent no code. Try again" };
}

function codeForm({ code, verifier, redirect, clientId, clientSecret }) {
  const f = new URLSearchParams({ code, code_verifier: verifier, redirect_uri: redirect, client_id: clientId, grant_type: "authorization_code" });
  if (clientSecret) f.set("client_secret", clientSecret);
  return f;
}
function refreshForm({ refresh, clientId, clientSecret }) {
  const f = new URLSearchParams({ refresh_token: refresh, client_id: clientId, grant_type: "refresh_token" });
  if (clientSecret) f.set("client_secret", clientSecret);
  return f;
}

// A Zoom, Google Meet, Teams or Webex link in an event, if there is one
const MEET_RE = /https:\/\/(?:[\w-]+\.)?(?:zoom\.us\/(?:j|my|w)\/[^\s"<>)]+|meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}[^\s"<>)]*|teams\.microsoft\.com\/l\/meetup-join\/[^\s"<>)]+|[\w-]+\.webex\.com\/[^\s"<>)]+)/i;
function meetLink(e) {
  if (!e) return "";
  if (e.hangoutLink) return e.hangoutLink;
  const ep = ((e.conferenceData && e.conferenceData.entryPoints) || []).find((x) => x.entryPointType === "video" && x.uri);
  if (ep) return ep.uri;
  const m = `${e.location || ""} ${e.description || ""}`.match(MEET_RE);
  return m ? m[0].replace(/[.,;]+$/, "") : "";
}
const meetKind = (url) => /zoom\.us/i.test(url) ? "Zoom" : /meet\.google/i.test(url) ? "Google Meet" : /teams\.microsoft/i.test(url) ? "Teams" : /webex/i.test(url) ? "Webex" : url ? "Video call" : "";

// Gmail message (format=metadata) to a Home card row
function mailRow(msg) {
  const h = Object.fromEntries(((msg.payload && msg.payload.headers) || []).map((x) => [String(x.name).toLowerCase(), x.value]));
  const from = String(h.from || "").replace(/\s*<[^>]+>\s*$/, "").replace(/^"|"$/g, "") || String(h.from || "");
  return {
    id: msg.id, title: h.subject || "(no subject)", from, summary: msg.snippet || "",
    at: msg.internalDate ? new Date(Number(msg.internalDate)).toISOString() : "",
    link: `https://mail.google.com/mail/u/0/#inbox/${msg.threadId || msg.id}`,
  };
}

// Calendar API event to the same shape the iCal reader gives
function calEvent(e, cal = {}, palette = {}) {
  const allDay = !!(e.start && e.start.date);
  const start = allDay ? new Date(e.start.date + "T00:00:00") : new Date(e.start.dateTime);
  const end = allDay ? new Date((e.end && e.end.date) + "T00:00:00") : new Date((e.end && e.end.dateTime) || e.start.dateTime);
  const meet = meetLink(e);
  return {
    id: e.id || "", title: e.summary || "Busy", start: start.toISOString(), end: end.toISOString(), allDay,
    location: e.location || "", url: e.htmlLink || "", meet, meetKind: meetKind(meet),
    color: (e.colorId && palette[e.colorId] && palette[e.colorId].background) || cal.backgroundColor || "",
    calendar: cal.summaryOverride || cal.summary || "",
  };
}

const DONE_PAGE = (ok, msg) => `<!doctype html><meta charset="utf-8"><title>Ivri</title>
<body style="font:15px system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#292b31;background:#eef0f8">
<div style="text-align:center"><div style="font-size:18px;font-weight:600;margin-bottom:8px">${ok ? "Signed in to Ivri" : "Sign-in didn't finish"}</div>
<div style="color:#6b6f84">${String(msg).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))}</div></div></body>`;

module.exports = { meetLink, meetKind, SCOPES, CONTACTS, canContacts, AUTH, TOKEN, pkce, parseClientFile, cleanClient, authUrl, parseCallback, codeForm, refreshForm, mailRow, calEvent, DONE_PAGE };
