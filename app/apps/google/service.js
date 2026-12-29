// Google, main process side. Signing in happens in Chrome, the standard way
// for desktop apps: Ivri opens Google's consent page in a Chrome tab and
// listens on a one-time 127.0.0.1 address for the answer. Tokens are kept
// encrypted (Windows DPAPI through Electron safeStorage). Gmail and Google
// Calendar themselves open in Chrome, where you're already signed in.
// Needs a one-time OAuth client ID (Desktop app) from Google Cloud.
const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");
const gmail = require("./gmail");
const mail = require("./mail");
const msgParse = require("./message");
const feeds = require("./feeds");
const codes = require("./codes");
const O = require("./oauth");

const EMAIL_KEY = "apps.google.emailWith";
const ICS_KEY = "apps.google.calendarIcs";
const ID_KEY = "apps.google.clientId";
const SECRET_KEY = "apps.google.clientSecret";
const GMAIL_URL = "https://mail.google.com/mail/u/0/#inbox";
const CAL_URL = "https://calendar.google.com/calendar/u/0/r";
const NET_ERR = /fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i;

// Chrome, so links open as a tab in the browser you're signed in to
function chromePath() {
  const tries = [
    path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
  ];
  return tries.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
}

function create(ctx) {
  const electron = () => require("electron");
  let icsCache = null, pending = null, api = null, palette = null;
  let lastCal = null;
  let calWarned = false; // "calendar fetch failed" is logged once per outage, not on every request // the last calendar Google sent, shown while it can't be reached
  // Inbox threads already read, by id + historyId, so a refresh only asks for what changed
  const threadCache = new Map();
  let lastHistory = null, pollTimer = null;
  let refreshing = null, netBackoff = { until: 0, wait: 0 };
  const ua = () => gmail.chromeUA(process.versions.chrome || "140");

  function openInChrome(url) {
    if (!/^https?:\/\//i.test(url)) throw new Error("Not a web address");
    const chrome = chromePath();
    if (chrome) {
      const { spawn } = require("child_process");
      const p = spawn(chrome, [url], { detached: true, stdio: "ignore" });
      p.on("error", () => electron().shell.openExternal(url).catch(() => {}));
      p.unref();
    } else electron().shell.openExternal(url).catch(() => {});
    return true;
  }

  // ---------- Client ID and tokens ----------
  function client() {
    const id = String(ctx.settings.get(ID_KEY) || "").trim();
    return id ? { clientId: id, clientSecret: String(ctx.settings.get(SECRET_KEY) || "").trim() } : null;
  }
  function readAuth() {
    const raw = ctx.store.read("auth", null);
    if (!raw || !raw.blob) return null;
    try {
      const { safeStorage } = electron();
      const text = raw.enc ? safeStorage.decryptString(Buffer.from(raw.blob, "base64")) : Buffer.from(raw.blob, "base64").toString("utf8");
      return JSON.parse(text);
    } catch (err) { ctx.log.warn("google tokens unreadable", { error: err.message }); return null; }
  }
  function writeAuth(a) {
    if (!a) { ctx.store.write("auth", null); return; }
    const { safeStorage } = electron();
    const enc = safeStorage.isEncryptionAvailable();
    const blob = enc ? safeStorage.encryptString(JSON.stringify(a)).toString("base64") : Buffer.from(JSON.stringify(a)).toString("base64");
    ctx.store.write("auth", { enc, blob });
  }

  async function postForm(form) {
    const res = await fetch(O.TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString() });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error_description || j.error || `Google answered ${res.status}`);
    return j;
  }

  async function accessToken() {
    const a = readAuth();
    const c = client();
    if (!a || !c) return null;
    if (a.access && a.expiry > Date.now() + 60000) return a.access;
    if (!a.refresh) return null;
    // Calls that arrive together share one refresh, and while the network is
    // down (every attempt says fetch failed) refreshes back off from 30
    // seconds up to 5 minutes instead of trying on every 30 second poll.
    if (refreshing) return refreshing;
    if (Date.now() < netBackoff.until) return null;
    refreshing = refreshToken(a, c).finally(() => { refreshing = null; });
    return refreshing;
  }

  async function refreshToken(a, c) {
    try {
      // A network blip (Wi-Fi waking up) gets one more try before giving up
      const j = await postForm(O.refreshForm({ refresh: a.refresh, ...c }))
        .catch(async (err) => { if (!NET_ERR.test(err.message)) throw err; await new Promise((r) => setTimeout(r, 2000)); return postForm(O.refreshForm({ refresh: a.refresh, ...c })); });
      a.access = j.access_token; a.expiry = Date.now() + (j.expires_in || 3600) * 1000;
      writeAuth(a);
      netBackoff = { until: 0, wait: 0 };
      return a.access;
    } catch (err) {
      if (NET_ERR.test(err.message)) {
        const quiet = netBackoff.wait >= 5 * 60 * 1000;
        netBackoff.wait = Math.min(5 * 60 * 1000, netBackoff.wait ? netBackoff.wait * 2 : 30 * 1000);
        netBackoff.until = Date.now() + netBackoff.wait;
        if (!quiet) ctx.log.warn("google refresh failed", { error: err.message, retryInSec: netBackoff.wait / 1000 });
        return null;
      }
      ctx.log.warn("google refresh failed", { error: err.message });
      if (/invalid_grant|expired|revoked/i.test(err.message)) { a.access = null; a.refresh = null; a.lost = err.message; writeAuth(a); ctx.emit("changed", { signedIn: false }); }
      return null;
    }
  }

  async function gget(url, retried = false) {
    const tok = await accessToken();
    if (!tok) return null;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${tok}` } });
    // A token Google stopped taking before its expiry: refresh once and ask again
    if (res.status === 401) { const a = readAuth(); if (a) { a.expiry = 0; writeAuth(a); } return retried ? null : gget(url, true); }
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error((j.error && j.error.message) || `Google answered ${res.status}`); }
    return res.json();
  }

  // POST and DELETE with the signed-in token
  async function gsend(method, url, body) {
    const tok = await accessToken();
    if (!tok) throw new Error(noAnswer());
    const res = await fetch(url, { method, headers: { Authorization: `Bearer ${tok}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 204) return {};
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (j.error && j.error.message) || `Google answered ${res.status}`;
      if (res.status === 403 && /scope|permission/i.test(msg)) throw new Error("Ivri needs permission to change your mail. Sign in to Google again");
      throw new Error(msg);
    }
    return j;
  }
  // gget answers null both when signed out and when signed in but Google is out
  // of reach (no network, so the token couldn't be refreshed). Say which.
  const stillSignedIn = () => !!(client() && readAuth()?.refresh);
  const noAnswer = () => (stillSignedIn() ? "Couldn't reach Google. Check the internet connection" : "Sign in to Google first");
  const emptyMail = () => (stillSignedIn() ? { signedIn: true, count: 0, items: [], error: noAnswer() } : { signedIn: false, count: 0, items: [] });
  const scopeOf = () => { const a = readAuth(); return (a && a.scope) || ""; };
  const ids = (x) => (Array.isArray(x) ? x : [x]).map(String).filter((v) => /^[\w-]+$/.test(v)).slice(0, 100);
  const mailChanged = (why) => { lastHistory = null; ctx.emit("mail", { why }); };

  // Gmail's history id moves whenever the mailbox changes. Checked every
  // 30 seconds (one small request) so Home updates soon after new mail.
  async function pollMail() {
    try {
      if (!readAuth() || !client()) return;
      const p = await gget(`${mail.API}/profile`);
      if (!p) return;
      if (lastHistory && p.historyId !== lastHistory) ctx.emit("mail", { why: "new" });
      lastHistory = p.historyId;
    } catch (err) { ctx.log.debug("gmail poll failed", { error: err.message }); }
  }

  // ---------- Sign-up codes to the catch-all domain ----------
  // Every 10 seconds: when the mailbox changed, look for new mail to any
  // address at your catch-all domain, find the code (codes.js, or Claude when the
  // rules aren't sure), copy it and post it to Notifications. Mail without a
  // code is left alone. The first run only marks what's already there.
  let codesBusy = false, codesHistory = null, codesTimer = null;
  async function checkCodes() {
    if (!codes.DOMAIN || codesBusy || !readAuth() || !client()) return;
    codesBusy = true;
    try {
      const p = await gget(`${mail.API}/profile`);
      if (!p || p.historyId === codesHistory) return;
      const list = await gget(`${mail.API}/messages?` + new URLSearchParams({ q: codes.QUERY, maxResults: "10" }));
      if (!list) return;
      codesHistory = p.historyId;
      const st = ctx.store.read("codes", null);
      const seen = new Set((st && st.seen) || []);
      const fresh = (list.messages || []).filter((m) => m && m.id && !seen.has(m.id)).reverse();
      for (const m of fresh) {
        seen.add(m.id);
        if (st) await codeFrom(m.id).catch((err) => ctx.log.warn("sign-up code check failed", { error: err.message }));
      }
      if (fresh.length || !st) ctx.store.write("codes", { seen: [...seen].slice(-300) });
    } catch (err) { ctx.log.debug("sign-up code poll failed", { error: err.message }); }
    finally { codesBusy = false; }
  }

  async function codeFrom(id) {
    const msg = await gget(`${mail.API}/messages/${id}?format=full`);
    if (!msg) return;
    if (Date.now() - Number(msg.internalDate || 0) > codes.FRESH_MS) return;
    const m = msgParse.parseMessage(msg);
    const alias = codes.aliasOf([...(m.to || []), ...(m.cc || [])]);
    const service = codes.serviceName(m.from);
    const found = codes.findCode(m.subject, m.text);
    let code = found && found.code;
    if (!(found && found.sure) && codes.looksLikeCodeMail(m.subject, m.text)) {
      try {
        const answer = await ctx.call("chat", "once", { system: codes.SYSTEM, prompt: codes.aiPrompt({ subject: m.subject, from: `${m.from.name} <${m.from.addr}>`, text: m.text }), timeoutMs: 60000 });
        code = codes.parseAi(answer);
      } catch (err) { ctx.log.debug("sign-up code: Claude didn't answer", { error: err.message }); }
    }
    if (!code) { ctx.log.info("sign-up mail without a code", { service }); return; }
    try { electron().clipboard.writeText(code); } catch {}
    ctx.log.info("sign-up code found", { service, by: found && found.code === code ? "rules" : "claude" });
    await ctx.call("notify", "post", codes.note({ id, code, service, alias }));
  }

  async function status() {
    const a = readAuth();
    const signedIn = !!(a && a.refresh && client());
    return {
      signedIn, email: (a && a.email) || "", name: (a && a.name) || "",
      canModify: mail.canModify(a && a.scope), canBlock: mail.canBlock(a && a.scope), canContacts: O.canContacts(a && a.scope),
      setup: !!client(), lost: (a && !a.refresh && a.lost) ? "Google signed you out. Sign in again" : "",
      emailWith: ctx.settings.get(EMAIL_KEY), chrome: !!chromePath(), clientFile: !!findClientFile(),
    };
  }

  // A Desktop OAuth client downloaded from Google Cloud ("client_secret_....json")
  function findClientFile() {
    const dir = path.join(os.homedir(), "Downloads");
    try {
      const hits = fs.readdirSync(dir).filter((f) => /^client_secret.*\.json$/i.test(f))
        .map((f) => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((x, y) => y.t - x.t);
      return hits.length ? hits[0].f : null;
    } catch { return null; }
  }

  function stopPending() {
    if (!pending) return;
    clearTimeout(pending.timer);
    try { pending.server.close(); } catch {}
    pending = null;
  }

  async function signIn() {
    const c = client();
    if (!c) {
      const f = findClientFile();
      if (f) { await api.useClientFile(f); return signIn(); }
      throw new Error("Google sign-in needs a one-time setup first. Open Settings, Google");
    }
    stopPending();
    const { verifier, challenge, state } = O.pkce();
    const server = http.createServer();
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const redirect = `http://127.0.0.1:${server.address().port}`;
    const prev = readAuth();
    pending = { server, timer: setTimeout(() => { ctx.log.info("google sign-in timed out"); stopPending(); }, 10 * 60 * 1000) };
    server.on("request", async (req, res) => {
      const r = O.parseCallback(req.url, state);
      if (r.ignore) { res.writeHead(404); res.end(); return; }
      const finish = (ok, msg) => { res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" }); res.end(O.DONE_PAGE(ok, msg)); stopPending(); };
      if (r.error) { finish(false, r.error); ctx.emit("changed", { signedIn: false, error: r.error }); return; }
      try {
        const j = await postForm(O.codeForm({ code: r.code, verifier, redirect, ...c }));
        const a = { access: j.access_token, expiry: Date.now() + (j.expires_in || 3600) * 1000, refresh: j.refresh_token || (prev && prev.refresh), scope: j.scope };
        writeAuth(a);
        netBackoff = { until: 0, wait: 0 };
        try {
          const me = await gget("https://openidconnect.googleapis.com/v1/userinfo");
          if (me) { a.email = me.email || ""; a.name = me.name || ""; writeAuth(a); }
        } catch {}
        ctx.log.info("google signed in", { scopes: (j.scope || "").split(" ").length });
        finish(true, `${a.email ? a.email + " is" : "You're"} connected. You can close this tab and go back to Ivri.`);
        ctx.emit("changed", await status());
      } catch (err) {
        ctx.log.warn("google sign-in failed", { error: err.message });
        finish(false, err.message);
        ctx.emit("changed", { signedIn: false, error: err.message });
      }
    });
    openInChrome(O.authUrl({ clientId: c.clientId, redirect, challenge, state, loginHint: prev && prev.email }));
    return { opened: true };
  }

  return {
    start() {
      pollTimer = setInterval(pollMail, 30 * 1000); setTimeout(pollMail, 5000);
      codesTimer = setInterval(checkCodes, 10 * 1000); setTimeout(checkCodes, 7000);
    },
    stop() { stopPending(); clearInterval(pollTimer); clearInterval(codesTimer); },
    methods: api = {
      status,
      signIn,
      async signOut() {
        const a = readAuth();
        stopPending();
        if (a && (a.refresh || a.access)) {
          try { await fetch("https://oauth2.googleapis.com/revoke?" + new URLSearchParams({ token: a.refresh || a.access }), { method: "POST" }); } catch {}
        }
        writeAuth(null);
        ctx.log.info("google signed out");
        const st = await status();
        ctx.emit("changed", st);
        return st;
      },
      // One-time setup: the client ID (and secret) of a Desktop OAuth client
      setClient(id, secret) {
        const c = O.cleanClient(id, secret);
        ctx.settings.set(ID_KEY, c.clientId);
        ctx.settings.set(SECRET_KEY, c.clientSecret);
        ctx.emit("changed", { setup: true });
        return true;
      },
      async useClientFile(file) {
        const f = file || findClientFile();
        if (!f) throw new Error("No client_secret file in Downloads");
        const c = O.parseClientFile(fs.readFileSync(f, "utf8"));
        return api.setClient(c.clientId, c.clientSecret);
      },
      // The Google Cloud pages for the setup, in Chrome
      openSetup(step = "credentials") {
        const urls = {
          project: "https://console.cloud.google.com/projectcreate",
          apis: "https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,calendar-json.googleapis.com,people.googleapis.com",
          consent: "https://console.cloud.google.com/auth/overview",
          credentials: "https://console.cloud.google.com/auth/clients/create",
        };
        return openInChrome(urls[step] || urls.credentials);
      },
      openGmail: () => openInChrome(GMAIL_URL),
      openCalendar: () => openInChrome(CAL_URL),
      openUrl: (url) => openInChrome(String(url)),
      // Gmail compose to one address, as a Chrome tab
      compose(to, opts = {}) {
        const addr = String(to || "").trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) throw new Error("That email doesn't look right");
        openInChrome(gmail.composeUrl(addr, opts));
        ctx.log.info("gmail compose opened");
        return true;
      },
      emailWith: () => ctx.settings.get(EMAIL_KEY),
      // Whole messages matching a Gmail search, newest first, for the
      // newsletter feeds. Read only. null when not signed in.
      async newsletters(q, max = 30) {
        const n = Math.max(1, Math.min(50, Number(max) || 30));
        const list = await gget(`${mail.API}/messages?` + new URLSearchParams({ q: String(q || ""), maxResults: String(n) }));
        if (!list) return null;
        const msgs = await Promise.all((list.messages || []).map((m) =>
          gget(`${mail.API}/messages/${encodeURIComponent(m.id)}?format=full`).catch(() => null)));
        return msgs.filter(Boolean);
      },
      // Unread mail in the Primary inbox tab only (not Promotions, Social or
      // Updates), counted exactly up to 1000, plus the newest 25 threads
      async unread() {
        try {
          const q = "in:inbox category:primary is:unread";
          let ids = [], page = "";
          for (let i = 0; i < 2; i++) {
            const list = await gget("https://gmail.googleapis.com/gmail/v1/users/me/messages?" + new URLSearchParams({ q, maxResults: "500", ...(page ? { pageToken: page } : {}) }));
            if (!list) return emptyMail();
            ids = ids.concat(list.messages || []);
            page = list.nextPageToken;
            if (!page) break;
          }
          const msgs = await Promise.all(ids.slice(0, 25).map((m) =>
            gget(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`).catch(() => null)));
          return { signedIn: true, count: ids.length, more: !!page, items: msgs.filter(Boolean).map(O.mailRow) };
        } catch (err) {
          ctx.log.debug("gmail api failed", { error: err.message });
          return { signedIn: true, count: 0, items: [], error: err.message };
        }
      },
      // The Primary inbox as tasks: one row per thread, newest first
      async inbox(max = 50) {
        const n = Math.max(1, Math.min(100, Number(max) || 50));
        try {
          const list = await gget(`${mail.API}/threads?` + new URLSearchParams({ labelIds: "INBOX", q: mail.INBOX_Q, maxResults: String(n) }));
          if (!list) return emptyMail();
          const a = readAuth() || {};
          const threads = list.threads || [];
          const rows = await Promise.all(threads.map(async (t) => {
            const hit = threadCache.get(t.id);
            if (hit && hit.h === t.historyId) return hit.row;
            const full = await gget(`${mail.API}/threads/${t.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`).catch(() => null);
            const row = full ? mail.threadRow(full, a.email) : null;
            if (row) threadCache.set(t.id, { h: t.historyId, row });
            return row;
          }));
          if (threadCache.size > 400) for (const k of [...threadCache.keys()].slice(0, threadCache.size - 300)) threadCache.delete(k);
          return {
            signedIn: true, canModify: mail.canModify(a.scope), canBlock: mail.canBlock(a.scope),
            count: Math.max(list.resultSizeEstimate || 0, threads.length), more: !!list.nextPageToken,
            items: rows.filter(Boolean).sort((x, y) => String(y.at).localeCompare(String(x.at))),
          };
        } catch (err) {
          ctx.log.debug("gmail inbox failed", { error: err.message });
          return { signedIn: true, count: 0, items: [], error: err.message };
        }
      },
      // Done: archive. A reply puts the thread back in the inbox (Gmail does that)
      async archive(threadIds) {
        if (!mail.canModify(scopeOf())) throw new Error("Ivri needs permission to archive. Sign in to Google again");
        const list = ids(threadIds);
        await Promise.all(list.map((id) => gsend("POST", `${mail.API}/threads/${id}/modify`, { removeLabelIds: ["INBOX"] })));
        ctx.log.info("gmail archived", { n: list.length });
        mailChanged("archive");
        return list.length;
      },
      // Undo for archive
      async unarchive(threadIds) {
        const list = ids(threadIds);
        await Promise.all(list.map((id) => gsend("POST", `${mail.API}/threads/${id}/modify`, { addLabelIds: ["INBOX"] })));
        mailChanged("unarchive");
        return list.length;
      },
      async markRead(threadIds, read = true) {
        const list = ids(threadIds);
        await Promise.all(list.map((id) => gsend("POST", `${mail.API}/threads/${id}/modify`, read ? { removeLabelIds: ["UNREAD"] } : { addLabelIds: ["UNREAD"] })));
        mailChanged("read");
        return list.length;
      },
      // One thread for the mail reader in Home: every message parsed and its
      // HTML cleaned (message.js), inline cid: images filled in, newest last
      async message(threadId) {
        const [t] = ids(threadId);
        if (!t) throw new Error("No such email");
        // A test copy is never signed in: it reads a made-up thread instead
        const tm = require("../../core/testmode");
        const full = tm.on && t.startsWith("test") ? tm.fakeThread(t) : await gget(`${mail.API}/threads/${encodeURIComponent(t)}?format=full`);
        if (!full) throw new Error(noAnswer());
        const a = readAuth() || {};
        const msgs = (full.messages || []).map((m) => { try { return msgParse.parseMessage(m); } catch { return null; } }).filter(Boolean);
        if (!msgs.length) throw new Error("That email couldn't be read");
        // Inline images: at most 20 and 6 MB in all
        let budget = 6 * 1024 * 1024, count = 0;
        for (const m of msgs) {
          if (m.kind !== "html" || !m.inline.length) { delete m.inline; continue; }
          const map = {};
          for (const im of m.inline) {
            if (count >= 20 || im.size > budget || !m.html.includes(`cid:${im.cid}`)) continue;
            let data = im.data;
            if (!data && im.attachmentId) {
              const j = await gget(`${mail.API}/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(im.attachmentId)}`).catch(() => null);
              data = j && j.data;
            }
            if (!data || !/^image\/(png|gif|jpe?g|webp|bmp)$/.test(im.mimeType)) continue;
            map[im.cid] = `data:${im.mimeType};base64,${msgParse.b64urlBytes(data).toString("base64")}`;
            budget -= im.size || data.length; count++;
          }
          m.html = msgParse.inlineCids(m.html, map);
          delete m.inline;
        }
        for (const m of msgs) for (const att of m.attachments) delete att.data;
        const me = String(a.email || "").toLowerCase();
        return {
          threadId: t, subject: msgs[0].subject, link: mail.threadLink(t), me,
          canModify: mail.canModify(a.scope),
          inbox: (full.messages || []).some((m) => (m.labelIds || []).includes("INBOX")),
          messages: msgs,
        };
      },
      // An attachment saved to Downloads, then opened (or shown in its
      // folder: always for files that would run something when opened)
      async attachment(messageId, attachmentId, filename, mode = "open") {
        const [mid] = ids(messageId);
        const aid = String(attachmentId || "");
        if (!mid || !/^[\w-]+$/.test(aid)) throw new Error("No such attachment");
        const j = await gget(`${mail.API}/messages/${encodeURIComponent(mid)}/attachments/${encodeURIComponent(aid)}`);
        if (!j || !j.data) throw new Error(noAnswer());
        const name = msgParse.cleanFilename(filename || "attachment");
        const dir = electron().app.getPath("downloads");
        const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
        let file = path.join(dir, name);
        for (let n = 2; fs.existsSync(file) && n < 500; n++) file = path.join(dir, `${stem} (${n})${ext}`);
        fs.writeFileSync(file, msgParse.b64urlBytes(j.data));
        ctx.log.info("gmail attachment saved", { mode, risky: msgParse.isRisky(name) });
        if (mode === "open" && !msgParse.isRisky(name)) await ctx.external.openPath(file);
        else ctx.external.reveal(file);
        return { file, opened: mode === "open" && !msgParse.isRisky(name) };
      },
      // A thread as plain text for Claude to turn into a case: each message's
      // headers and text, and the text of small plain-text attachments.
      // Stays on this PC.
      async readForClaude(threadId) {
        const th = await api.message(threadId);
        const out = { threadId: th.threadId, link: th.link, subject: th.subject, messages: [] };
        let room = 60000;
        for (const m of th.messages.slice(-8)) {
          const files = [];
          for (const att of m.attachments) {
            if (!att.textual || !att.attachmentId || att.size > 200000 || files.length >= 3) { files.push({ filename: att.filename, mimeType: att.mimeType }); continue; }
            const j = await gget(`${mail.API}/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(att.attachmentId)}`).catch(() => null);
            const text = j && j.data ? msgParse.b64urlBytes(j.data).toString("utf8").slice(0, 20000) : "";
            files.push({ filename: att.filename, mimeType: att.mimeType, text });
          }
          const text = String(m.text || "").slice(0, Math.max(2000, room));
          room -= text.length;
          out.messages.push({ id: m.id, from: m.from, replyTo: m.replyTo, to: m.to, cc: m.cc, date: m.date, subject: m.subject, text, attachments: files });
        }
        out.messageId = (out.messages.filter((m) => m.from.addr !== th.me).pop() || out.messages[out.messages.length - 1]).id;
        return out;
      },
      // Open one email (its thread) as a Chrome tab
      openThread(id) {
        const [t] = ids(id);
        if (!t) throw new Error("No such email");
        return openInChrome(mail.threadLink(t));
      },
      // Block: a Gmail filter sends their future mail to the trash, and
      // what they already sent leaves the inbox for the trash too
      async block(addrs) {
        if (!mail.canBlock(scopeOf())) throw new Error("Ivri needs permission to block senders. Sign in to Google again");
        const list = [...new Set((Array.isArray(addrs) ? addrs : [addrs]).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean))].slice(0, 25);
        let trashed = 0;
        for (const addr of list) {
          const f = mail.blockFilter(addr);
          try { await gsend("POST", `${mail.API}/settings/filters`, f); }
          catch (err) { if (!/exists/i.test(err.message)) throw err; }
          const hits = await gget(`${mail.API}/threads?` + new URLSearchParams({ q: `from:${addr} in:inbox`, maxResults: "100" }));
          const tids = ((hits && hits.threads) || []).map((t) => t.id);
          await Promise.all(tids.map((id) => gsend("POST", `${mail.API}/threads/${id}/trash`)));
          trashed += tids.length;
        }
        ctx.log.info("gmail blocked", { senders: list.length, trashed });
        mailChanged("block");
        return { blocked: list, trashed };
      },
      async blocked() {
        const j = await gget(`${mail.API}/settings/filters`);
        return j ? mail.blockedFrom(j) : [];
      },
      // Undo for block: drops the filter (the trashed mail stays in Trash for 30 days)
      async unblock(addrs) {
        const want = new Set((Array.isArray(addrs) ? addrs : [addrs]).map((x) => String(x || "").trim().toLowerCase()));
        const hits = (await api.blocked()).filter((b) => want.has(b.addr));
        await Promise.all(hits.map((b) => gsend("DELETE", `${mail.API}/settings/filters/${b.id}`)));
        mailChanged("unblock");
        return hits.length;
      },
      // Save a calendar's iCal address (optional; used when not signed in)
      async setCalendar(url) {
        const u = String(url || "").trim();
        if (u && !feeds.isIcsUrl(u)) throw new Error("Paste the address that starts with https:// or webcal://");
        ctx.settings.set(ICS_KEY, u);
        icsCache = null;
        let res;
        try { res = await api.upcoming(); }
        catch (err) { res = { connected: false, events: [], error: NET_ERR.test(err.message) ? "Couldn't reach that calendar address" : err.message }; }
        ctx.emit("changed", { calendar: res.connected });
        // Settings says "Calendar linked" when this returns, so a dead address throws
        if (u && !res.connected) throw new Error(`Saved, but ${String(res.error || "that address didn't give a calendar").replace(/^\w/, (c) => c.toLowerCase())}`);
        return res;
      },
      // One page of your Google Contacts (People API connections.list), for
      // People's sync. Read only. With a sync token, only what changed since
      // (deleted people come with metadata.deleted). { expired: true } when
      // Google no longer takes the token, so the caller starts a full pull.
      async contactsPage({ syncToken = "", pageToken = "" } = {}, retried = false) {
        if (!O.canContacts(scopeOf())) throw new Error(stillSignedIn() ? "Connect Google Contacts first (People panel)" : "Sign in to Google first");
        const tok = await accessToken();
        if (!tok) throw new Error(noAnswer());
        const q = new URLSearchParams({ personFields: "names,emailAddresses,phoneNumbers,organizations,addresses,birthdays,photos,memberships", pageSize: "1000", requestSyncToken: "true" });
        if (syncToken) q.set("syncToken", String(syncToken));
        if (pageToken) q.set("pageToken", String(pageToken));
        const res = await fetch(`https://people.googleapis.com/v1/people/me/connections?${q}`, { headers: { Authorization: `Bearer ${tok}` } });
        if (res.status === 401 && !retried) { const a = readAuth(); if (a) { a.expiry = 0; writeAuth(a); } return api.contactsPage({ syncToken, pageToken }, true); }
        const j = await res.json().catch(() => ({}));
        const msg = (j.error && j.error.message) || `Google answered ${res.status}`;
        if (res.status === 410 || (syncToken && /EXPIRED_SYNC_TOKEN|sync token.*expired/i.test(JSON.stringify(j.error || {})))) return { expired: true };
        if (res.status === 403 && /SERVICE_DISABLED|has not been used|is disabled/i.test(JSON.stringify(j.error || {}))) throw new Error("Turn on the People API in Google Cloud (Settings, Google, step 2)");
        if (res.status === 403 && /scope|permission/i.test(msg)) throw new Error("Connect Google Contacts first (People panel)");
        if (!res.ok) throw new Error(msg);
        return { connections: j.connections || [], nextPageToken: j.nextPageToken || "", nextSyncToken: j.nextSyncToken || "" };
      },
      // Next events: Google Calendar API when signed in, else the iCal address
      async upcoming(days = 7) {
        const from = new Date(); from.setHours(0, 0, 0, 0);
        const to = new Date(from.getTime() + Math.max(1, Math.min(60, Number(days) || 7)) * 86400000);
        let calError = null;
        try {
          // Every calendar you have switched on in Google Calendar, each in its own color
          const cals = await gget("https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader");
          if (cals) {
            if (!palette) palette = ((await gget("https://www.googleapis.com/calendar/v3/colors").catch(() => null)) || {}).event || {};
            const shown = (cals.items || []).filter((c) => c.selected || c.primary);
            const lists = await Promise.all(shown.map((c) => gget(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(c.id)}/events?` + new URLSearchParams({
              timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "60",
            })).then((j) => ((j && j.items) || []).filter((e) => e.status !== "cancelled").map((e) => O.calEvent(e, c, palette))).catch(() => [])));
            const events = lists.flat().filter((e) => e.allDay || new Date(e.end) >= new Date()).sort((a, b) => a.start.localeCompare(b.start));
            lastCal = { at: Date.now(), days, events: events.slice(0, 80) };
            if (calWarned) { ctx.log.info("calendar reachable again"); calWarned = false; }
            return { connected: true, source: "google", events: lastCal.events };
          }
          if (readAuth()?.refresh) calError = "Couldn't reach Google";
        } catch (err) { calError = err.message; }
        // Signed in but Google didn't answer (offline, asleep, a blip): keep
        // showing the last events, and say so, instead of asking to sign in
        const signedIn = !!(readAuth()?.refresh);
        if (signedIn) {
          if (!calWarned) ctx.log.warn("calendar fetch failed", { error: calError || "no token" });
          calWarned = true;
          const left = lastCal && Date.now() - lastCal.at < 24 * 3600000 ? lastCal.events.filter((e) => e.allDay || new Date(e.end) >= new Date()) : null;
          if (left) return { connected: true, source: "google", stale: true, error: calError || "Couldn't reach Google", events: left };
          if (!String(ctx.settings.get(ICS_KEY) || "").trim()) return { connected: false, signedIn: true, error: calError || "Couldn't reach Google", events: [] };
        }
        const url = String(ctx.settings.get(ICS_KEY) || "").trim().replace(/^webcal:/i, "https:");
        if (!url) return { connected: false, events: [] };
        if (!feeds.isIcsUrl(url)) return { connected: false, events: [], error: "The calendar address should start with https://" };
        const now = Date.now();
        if (!icsCache || icsCache.url !== url || now - icsCache.at > 10 * 60 * 1000) {
          const res = await fetch(url, { headers: { "User-Agent": ua() } });
          if (!res.ok) return { connected: false, events: [], error: `The calendar answered ${res.status}` };
          const text = await res.text();
          // A web page (a sign-in page, the calendar's settings page) instead of an iCal file
          if (!/BEGIN:VCALENDAR/i.test(text)) return { connected: false, events: [], error: "That address gave a web page, not a calendar. Use the secret address in iCal format" };
          icsCache = { url, at: now, text };
        }
        const events = feeds.eventsFromIcs(icsCache.text, from, to).filter((e) => e.allDay || new Date(e.end) >= new Date());
        return { connected: true, source: "ical", events: events.slice(0, 40) };
      },
    },
  };
}

module.exports = create;
module.exports.chromePath = chromePath;
