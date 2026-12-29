// Settings panel. Opened from the tray menu (or IVRI_OPEN=settings). Every
// change is saved right away to settings.json in userData.
(() => {
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const core = (method, ...args) => window.ivri.apps.call("core", method, ...args);

window.IvriApps.define("settings", {
  async mount(body, ctx) {
    body.classList.add("settings");
    // The search box stays put; render() only redraws what's under it
    body.innerHTML = `<label class="field settings-search"><i class="ph-light ph-magnifying-glass"></i><input type="search" data-search placeholder="Search settings" autocomplete="off" spellcheck="false"></label><div class="settings-body"></div>`;
    const search = body.querySelector("[data-search]");
    const content = body.querySelector(".settings-body");
    search.oninput = () => filter();
    search.onkeydown = (e) => { if (e.key === "Escape" && search.value) { e.stopPropagation(); search.value = ""; filter(); } };
    let view, fullApps, manifests, chat, google, watch = null, jobs = [], askKey = null;
    const runningNow = new Set(); // Run now pressed, waiting for the result

    async function load() {
      [view, fullApps, manifests] = await Promise.all([core("settings"), core("fullApps"), core("manifests")]);
      jobs = await core("jobs").catch(() => []);
      askKey = await core("status", "typeToOpen.shortcut").catch(() => null);
      chat = await window.ivri.apps.call("chat", "status").catch(() => null);
      google = await window.ivri.apps.call("google", "status").catch(() => null);
      watch = await window.ivri.apps.call("watch", "list").catch(() => null);
    }

    // The Ask shortcut couldn't be set (main.js followAskShortcut)
    const askKeyNote = () => (askKey && askKey.ok === false ? `${esc(askKey.error || "Couldn't set that shortcut")}. Pick another.` : "");
    const toggle = (key, label, on, extra = "") =>
      `<div class="srow"><span>${esc(label)}</span><button class="switch${on ? " on" : ""}" role="switch" aria-checked="${on}" data-key="${esc(key)}" ${extra}><i></i></button></div>`;

    function render() {
      const v = view.values;
      const muted = v["notifications.muted"] || {};
      // Only apps with an icon on the capsule: a hidden app's dot has nowhere to show
      const dotApps = manifests.filter((m) => m.capabilities.includes("notify") && m.slot !== "hidden");
      content.innerHTML = `
        <div class="section">General</div>
        ${toggle("startWithWindows", "Start with Windows", v.startWithWindows)}
        ${toggle("startup.ask", "Open Ask at start", v["startup.ask"])}
        ${toggle("overlay.squeeze", "Panels and Ask push other windows aside instead of covering them", v["overlay.squeeze"] !== false)}
        ${toggle("typeToOpen.enabled", "Typing on Ivri Home or the rail opens Ask", v["typeToOpen.enabled"] !== false)}
        <label class="field" title="Opens Ask ready to type, from any app. Leave empty for none."><i class="ph-light ph-keyboard"></i><input type="text" data-key="typeToOpen.shortcut" value="${esc(v["typeToOpen.shortcut"] || "")}" placeholder="Shortcut that opens Ask ready to type, like Ctrl+Alt+Space" autocomplete="off" spellcheck="false"></label>
        ${askKey && askKey.ok === false ? `<div class="srow" data-ask-key-note><span class="muted">${askKeyNote()}</span></div>` : ""}
        ${toggle("overlay.showInShares", "Show Ivri in screen shares (Meet, WhatsApp) and screenshots", v["overlay.showInShares"])}
        ${toggle("overlay.hideInFullscreen", "Hide the rail while a video, slideshow or game is fullscreen", v["overlay.hideInFullscreen"] !== false)}

        <div class="section">Reminders</div>
        <label class="field" title="Opens Notifications ready to type a reminder. Leave empty for none."><i class="ph-light ph-keyboard"></i><input type="text" data-key="apps.notify.hotkey" value="${esc(v["apps.notify.hotkey"] || "")}" placeholder="Shortcut to add a reminder, like Ctrl+Alt+R" autocomplete="off" spellcheck="false"></label>

        ${watch ? `<div class="section">Watched pages</div>
        <div class="watches">${watchesHtml()}</div>
        ${watchFormHtml()}
        <label class="field" title="The ntfy topic your phone subscribes to. Changes are also pushed there."><i class="ph-light ph-device-mobile"></i><input type="password" data-bsecret="apps.watch.ntfyTopic" placeholder="${view.secretsSet["apps.watch.ntfyTopic"] ? "ntfy topic saved, paste to replace (empty and Enter removes)" : "ntfy topic for phone pushes (optional)"}" autocomplete="off" spellcheck="false"></label>` : ""}

        <div class="section">Claude</div>
        <div class="srow"><span>Claude Code can</span><select data-key="claudeCode.permissionMode">${[["default", "Open and read"], ["acceptEdits", "Also edit files"], ["bypassPermissions", "Anything, no checks"], ["plan", "Only plan"]].map(([k, l]) => `<option value="${k}"${(v["claudeCode.permissionMode"] || "bypassPermissions") === k ? " selected" : ""}>${l}</option>`).join("")}</select></div>
        ${google && google.signedIn ? `<label class="field"><i class="ph-light ph-file-code"></i><input data-key="mcp.googleCredentials" value="${esc(v["mcp.googleCredentials"] || "")}" placeholder="Google key file, for Calendar in Ask" spellcheck="false" autocomplete="off"></label>` : ""}

        ${google ? `<div class="section">Google</div>
        ${google.signedIn
          ? `<div class="srow"><span>${esc(google.email || "Signed in")}</span><button class="link" data-google-out>Sign out</button></div>`
          : google.setup
            ? `<div class="srow"><span class="muted">${esc(google.lost || "Signs in through a Chrome tab")}</span><button class="link" data-google-in>Sign in with Chrome</button></div>`
            : `<div class="gsetup">
                <div class="muted">One-time setup so Ivri can read your mail count and calendar. Google needs your own app key, about five minutes.</div>
                <ol>
                  <li><button class="link" data-gsetup="project">Create a Google Cloud project</button></li>
                  <li><button class="link" data-gsetup="apis">Turn on Gmail, Calendar and People</button></li>
                  <li><button class="link" data-gsetup="consent">Set up the consent screen</button>: External, add yourself as a test user, then Publish app so sign-in doesn't expire weekly</li>
                  <li><button class="link" data-gsetup="credentials">Create an OAuth client</button> of type Desktop app and download its JSON</li>
                </ol>
                ${google.clientFile ? `<div class="srow"><span class="muted">Found a client file in Downloads</span><button class="link" data-gfile>Use it</button></div>` : ""}
                <label class="field"><i class="ph-light ph-identification-card"></i><input data-gid placeholder="Or paste the client ID" spellcheck="false" autocomplete="off"></label>
                <label class="field"><i class="ph-light ph-key"></i><input type="password" data-gsecret placeholder="and the client secret, then Enter" spellcheck="false" autocomplete="off"></label>
              </div>`}
        <div class="srow"><span>Email opens in</span><select data-key="apps.google.emailWith"><option value="gmail"${v["apps.google.emailWith"] !== "default" ? " selected" : ""}>Gmail in Chrome</option><option value="default"${v["apps.google.emailWith"] === "default" ? " selected" : ""}>Windows mail app</option></select></div>
        ${google.signedIn ? "" : `<label class="field"><i class="ph-light ph-calendar-blank"></i><input type="password" data-ics placeholder="${view.secretsSet["apps.google.calendarIcs"] ? "Calendar linked, paste to replace" : "Or a calendar iCal address for Home"}" autocomplete="off" spellcheck="false"></label>`}` : ""}

        <div class="note settings-note" aria-live="polite"></div>
        <div class="srow"><button class="link" data-log>Show log file</button></div>`;
      bind();
      filter();
    }

    // Cameras: each one with a switch. Off in Device Manager is the only way to
    // make apps pick the other one, so Windows asks for permission each flip.
    let cams = null;
    const camsHtml = () => !cams ? `<div class="srow"><span class="muted">Looking for cameras...</span></div>`
      : !cams.length ? `<div class="srow"><span class="muted">No cameras found</span></div>`
      : cams.map((c) => `<div class="srow"><span>${esc(c.name)}${c.on ? "" : ' <span class="muted">(off)</span>'}</span><button class="switch${c.on ? " on" : ""}" role="switch" aria-checked="${c.on}" aria-label="${esc(c.name)} on or off" data-cam="${esc(c.id)}"><i></i></button></div>`).join("")
        + `<div class="job-info muted">Apps use the cameras that are on. Windows asks for permission each time.</div>`;
    async function drawCams(fresh = true) {
      if (fresh) cams = (await core("cameraState").catch(() => ({ cameras: [] }))).cameras;
      const box = content.querySelector(".cams");
      if (!box) return;
      box.innerHTML = camsHtml();
      box.querySelectorAll("[data-cam]").forEach((b) => b.onclick = async () => {
        const on = !b.classList.contains("on");
        try { await core("setCamera", b.dataset.cam, on); note("Click Yes when Windows asks"); }
        catch (err) { note(err.message.replace(/^.*?Error: /, "")); return; }
        // The switch happens after the permission prompt; check a few times
        for (const wait of [4000, 8000, 15000]) setTimeout(() => drawCams().then(filter), wait);
      });
    }

    // Extra search words per setting, so "camera" finds screen sharing and "boot" finds Start with Windows
    const ALSO = {
      "startWithWindows": "boot login startup launch autostart open automatically sign in",
      "startup.ask": "assistant jarvis chat claude launch",
      "overlay.squeeze": "squeeze dock push aside narrow windows chrome cover panel ask assistant jarvis app bar side",
      "overlay.showInShares": "camera webcam video call zoom meet teams screen share record screenshot capture hide privacy stream obs",
      "overlay.hideInFullscreen": "fullscreen full screen video youtube netflix vlc movie game gaming powerpoint slideshow presentation hide rail capsule",
      "apps.notify.hotkey": "shortcut keyboard reminder keys hotkey alarm",
      "jobs": "scheduled job run backup sync bank budget refresh pages",
      "claudeCode.permissionMode": "permissions safety edit files allow access",
      "mcp.googleCalendar": "calendar events schedule google mcp",
      "mcp.googleTasks": "tasks todo google mcp",
      "apps.google.emailWith": "email mail gmail outlook compose",
      "google": "gmail calendar contacts account sign in login oauth",
      "typeToOpen.enabled": "type typing keyboard keys letters assistant jarvis ask chat quick",
      "typeToOpen.shortcut": "shortcut hotkey keyboard keys ctrl alt space assistant jarvis ask chat quick type",
      "log": "logs debug errors troubleshoot file",
      "dot": "notification badge dot alert unread",
      "watches": "watch watched page pages website change changes detection monitor track agenda agendas guidance jobs postings alert ntfy phone push",
      "camera": "camera webcam video brio logitech laptop built in swap switch toggle change pick which call zoom meet",
    };
    const keyOf = (el) => {
      const c = el.matches?.("[data-key],[data-secret],[data-dot],[data-log]") ? el : el.querySelector?.("[data-key],[data-secret],[data-dot],[data-log]");
      if (el.closest?.(".cams")) return "camera";
      if (el.closest?.(".watches,.watch-form")) return "watches";
      if (!c) return el.classList.contains("jobs") || el.classList.contains("job") ? "jobs" : el.classList.contains("gsetup") || el.querySelector?.("[data-google-in],[data-google-out],[data-ics]") ? "google" : "";
      return c.dataset.dot ? "dot" : c.dataset.log !== undefined ? "log" : c.dataset.key || c.dataset.secret || "";
    };

    // Words of a row a search can match: its label, placeholders, choices and its extra words
    const words = (el) => [el.textContent, ...[...el.querySelectorAll("[placeholder]")].map((i) => i.placeholder),
      ...[...el.querySelectorAll("option")].map((o) => o.textContent), ALSO[keyOf(el)] || ""].join(" ").toLowerCase();

    // Close enough: one typo (a wrong, missing, extra or swapped letter) for short words, two for long ones
    function near(a, b) {
      if (Math.abs(a.length - b.length) > 2) return false;
      const max = a.length >= 7 ? 2 : 1;
      let pp = null, prev = Array.from({ length: b.length + 1 }, (_, i) => i);
      for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) {
          cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
          if (pp && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], pp[j - 2] + 1);
        }
        if (Math.min(...cur) > max) return false;
        pp = prev; prev = cur;
      }
      return prev[b.length] <= max;
    }
    // Every word typed has to match a word of the row: start of it, inside it (3+ letters), or a typo away
    function matches(text, q) {
      const tokens = text.split(/[^a-z0-9+]+/).filter(Boolean);
      return q.split(/\s+/).filter(Boolean).every((w) => tokens.some((t) =>
        t.startsWith(w) || (w.length >= 3 && t.includes(w)) || (w.length >= 4 && near(w, t.slice(0, w.length + 1)) ) || (w.length >= 4 && near(w, t))));
    }

    // Shows only the rows matching the search; a section's title matching shows its whole section
    function filter() {
      const q = search.value.trim().toLowerCase();
      let head = null, headHit = false, any = false, shown = 0;
      const close = () => { if (head) head.hidden = !!q && !any; };
      for (const el of content.children) {
        if (el.classList.contains("section")) {
          close(); head = el; headHit = !!q && matches(words(el), q); any = headHit; continue;
        }
        if (el.classList.contains("settings-note")) continue;
        if (el.classList.contains("jobs") || el.classList.contains("cams") || el.classList.contains("watches")) {
          let hit = false;
          for (const j of el.children) { const ok = !q || headHit || matches(words(j), q); j.hidden = !ok; hit = hit || ok; }
          el.hidden = !hit; any = any || hit; if (hit) shown++;
          continue;
        }
        const ok = !q || headHit || matches(words(el), q);
        el.hidden = !ok; any = any || ok; if (ok) shown++;
      }
      close();
      let none = content.querySelector(".settings-none");
      if (q && !shown) {
        if (!none) { none = document.createElement("div"); none.className = "srow muted settings-none"; content.prepend(none); }
        none.hidden = false; none.textContent = `No settings match "${search.value.trim()}"`;
      } else if (none) none.hidden = true;
    }

    // "Today 3:00 AM", "Tomorrow 6:30 AM", "Dec 1, 7:00 AM"
    function when(t) {
      if (!t) return "";
      const d = new Date(t), n = new Date();
      const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
      const diff = Math.round((day(d) - day(n)) / 864e5);
      const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
      if (diff === 0) return `today ${time}`;
      if (diff === 1) return `tomorrow ${time}`;
      if (diff === -1) return `yesterday ${time}`;
      return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
    }
    const secs = (ms) => (ms == null ? "" : ms < 1000 ? "under a second" : ms < 90000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);
    const RESULT = { ok: "Worked", skipped: "Skipped", failed: "Failed" };

    const jobsHtml = () => (jobs.length ? jobs.map(jobRow).join("") : `<div class="srow"><span class="muted">No jobs registered</span></div>`);

    // Only the jobs block, so a field being typed in elsewhere keeps its focus
    async function drawJobs() {
      jobs = await core("jobs").catch(() => jobs);
      const box = body.querySelector(".jobs");
      if (!box) return;
      box.innerHTML = jobsHtml();
      bindJobs();
      filter();
    }

    function bindJobs() {
      body.querySelectorAll("[data-runjob]").forEach((b) => b.onclick = async () => {
        const id = b.dataset.runjob;
        runningNow.add(id); await drawJobs();
        try {
          const r = await core("runJob", id);
          note(r.result === "ok" ? "Done" : r.result === "skipped" ? `Skipped: ${r.message}` : `Failed: ${r.message}`);
        } catch (err) { note(err.message); }
        runningNow.delete(id);
        await drawJobs();
      });
      body.querySelectorAll("[data-job]").forEach((b) => b.onclick = async () => {
        try { await core("setJobEnabled", b.dataset.job, !b.classList.contains("on")); } catch (err) { note(err.message); }
        await drawJobs();
      });
    }

    function jobRow(j) {
      const busy = j.running || runningNow.has(j.id);
      const next = !j.enabled ? "Off" : busy ? "Running now" : j.next && j.next <= Date.now() ? "Due now" : `Next ${when(j.next)}`;
      const last = j.lastRun
        ? `${RESULT[j.lastResult] || j.lastResult} ${when(j.lastRun)}${j.lastDuration != null ? ` in ${secs(j.lastDuration)}` : ""}${j.lastMessage ? `: ${j.lastMessage}` : ""}`
        : "Hasn't run yet";
      return `<div class="job${j.lastResult === "failed" ? " failed" : ""}">
        <div class="srow"><span>${esc(j.label)}</span><button class="switch${j.enabled ? " on" : ""}" role="switch" aria-checked="${j.enabled}" aria-label="${esc(j.label)} on or off" data-job="${esc(j.id)}"><i></i></button></div>
        <div class="job-info muted">${esc(j.schedule)}. ${esc(next)}.</div>
        <div class="job-info muted" title="${esc(j.lastMessage)}">${esc(last)}</div>
        <div class="srow job-acts"><button class="link" data-runjob="${esc(j.id)}"${busy ? " disabled" : ""}>${busy ? "Running..." : "Run now"}</button></div>
      </div>`;
    }

    // ---------- Watched pages (apps/watch) ----------
    const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
    const watchesHtml = () => {
      if (!watch) return "";
      if (!watch.watches.length) {
        return `<div class="srow"><span class="muted">No pages watched yet</span></div>`
          + watch.suggestions.map((s, i) => `<div class="job"><div class="srow"><span>${esc(s.label)}</span><button class="link" data-wsuggest="${i}">Use</button></div><div class="job-info muted">${esc(s.why)}</div></div>`).join("");
      }
      return watch.watches.map(watchRow).join("");
    };
    function watchRow(w) {
      const st = w.status || {};
      const info = [host(w.url), w.every, w.selector ? `part: ${w.selector}` : "", w.keyword ? `only with "${w.keyword}"` : ""].filter(Boolean).join(" · ");
      const line = w.checking ? "Checking..." : !w.enabled ? "Off" : st.fails ? `Couldn't read it ${st.fails === 1 ? "once" : `${st.fails} times in a row`}: ${st.lastError}`
        : st.lastChange ? `Changed ${when(st.lastChange)}: ${st.summary || ""}` : st.lastOk ? `Checked ${when(st.lastOk)}, no change yet` : "Not checked yet";
      return `<div class="job${st.fails ? " failed" : ""}">
        <div class="srow"><span>${esc(w.label)}</span><button class="switch${w.enabled ? " on" : ""}" role="switch" aria-checked="${w.enabled}" aria-label="Watch ${esc(w.label)} on or off" data-wtoggle="${esc(w.id)}"><i></i></button></div>
        <div class="job-info muted" title="${esc(w.url)}">${esc(info)}</div>
        <div class="job-info muted">${esc(line)}</div>
        <div class="srow job-acts watch-acts"><button class="link" data-wopen="${esc(w.id)}">Open</button><button class="link" data-wcheck="${esc(w.id)}"${w.checking ? " disabled" : ""}>Check now</button><button class="link" data-wremove="${esc(w.id)}">Remove</button></div>
      </div>`;
    }
    const watchFormHtml = () => `<div class="watch-form">
        <label class="field"><i class="ph-light ph-link"></i><input data-wf="url" placeholder="Address of a page to watch" autocomplete="off" spellcheck="false"></label>
        <label class="field"><i class="ph-light ph-tag"></i><input data-wf="label" placeholder="Name (optional)" autocomplete="off"></label>
        <label class="field" title="A CSS selector like #content, .agenda or main table. Leave empty for the whole page."><i class="ph-light ph-crosshair"></i><input data-wf="selector" placeholder="Only this part of the page, CSS selector (optional)" autocomplete="off" spellcheck="false"></label>
        <label class="field" title="Separate words with commas. A change without any of them updates quietly."><i class="ph-light ph-funnel"></i><input data-wf="keyword" placeholder="Only when the new text contains (optional)" autocomplete="off"></label>
        <div class="srow"><span>Check</span><select data-wf="interval">${watch.intervals.map((o) => `<option value="${o.minutes}"${o.minutes === 60 ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select></div>
        <div class="srow job-acts"><button class="outline-btn" data-wadd>Watch this page</button></div>
      </div>`;

    async function drawWatches(fresh = true) {
      if (fresh) watch = await window.ivri.apps.call("watch", "list").catch(() => watch);
      const box = body.querySelector(".watches");
      if (!box || !watch) return;
      box.innerHTML = watchesHtml();
      bindWatches();
      filter();
    }
    const wcall = (m, ...a) => window.ivri.apps.call("watch", m, ...a);
    function bindWatches() {
      body.querySelectorAll("[data-wtoggle]").forEach((b) => b.onclick = async () => {
        try { watch = await wcall("update", b.dataset.wtoggle, { enabled: !b.classList.contains("on") }); } catch (err) { note(err.message); }
        drawWatches(false);
      });
      body.querySelectorAll("[data-wopen]").forEach((b) => b.onclick = () => wcall("open", b.dataset.wopen).catch((err) => note(err.message)));
      body.querySelectorAll("[data-wcheck]").forEach((b) => b.onclick = async () => {
        b.disabled = true; b.textContent = "Checking...";
        try { const r = await wcall("checkNow", b.dataset.wcheck); watch = r.view; note(r.message); } catch (err) { note(err.message.replace(/^.*?Error: /, "")); }
        drawWatches(false);
      });
      body.querySelectorAll("[data-wremove]").forEach((b) => b.onclick = async () => {
        try { watch = await wcall("remove", b.dataset.wremove); } catch (err) { note(err.message); }
        drawWatches(false);
      });
      body.querySelectorAll("[data-wsuggest]").forEach((b) => b.onclick = () => {
        const s = watch.suggestions[Number(b.dataset.wsuggest)];
        if (!s) return;
        for (const k of ["url", "label", "selector", "keyword", "interval"]) { const i = body.querySelector(`[data-wf="${k}"]`); if (i) i.value = s[k] ?? ""; }
        note("Filled in below. Watch this page saves it");
        body.querySelector("[data-wadd]")?.focus();
      });
    }

    const note = (t) => { const n = body.querySelector(".settings-note"); if (!n) return; n.textContent = t; n.classList.add("on"); clearTimeout(n._t); n._t = setTimeout(() => n.classList.remove("on"), 2600); };

    async function set(key, value) {
      try { await core("setSetting", key, value); }
      catch (err) { note(err.message.replace(/^Setting [^:]+: /, "")); return false; }
      return true;
    }

    function bind() {
      bindJobs();
      bindWatches();
      const wadd = body.querySelector("[data-wadd]");
      if (wadd) wadd.onclick = async () => {
        const form = {};
        body.querySelectorAll("[data-wf]").forEach((i) => { form[i.dataset.wf] = i.value.trim(); });
        try {
          watch = await wcall("add", form);
          body.querySelectorAll("[data-wf]").forEach((i) => { if (i.tagName === "INPUT") i.value = ""; });
          note("Watching. The first look is the starting point");
        } catch (err) { note(err.message.replace(/^.*?Error: /, "")); }
        drawWatches(false);
      };
      body.querySelectorAll(".switch:not([data-job])").forEach((b) => b.onclick = async () => {
        const on = !b.classList.contains("on");
        if (b.dataset.dot) await core("setMuted", b.dataset.dot, !on);
        else if (!(await set(b.dataset.key, on))) return;
        // One switch for every panel, Ask included
        else if (b.dataset.key === "overlay.squeeze") await set("ask.dock", on);
        await load(); render();
      });
      body.querySelectorAll("select[data-key]").forEach((s) => s.onchange = () => set(s.dataset.key, s.value));
      body.querySelectorAll("input[data-key]").forEach((i) => {
        const save = async () => { if (await set(i.dataset.key, i.value.trim())) i.classList.remove("bad"); else i.classList.add("bad"); };
        i.onchange = save;
        i.onkeydown = (e) => { if (e.key === "Enter") i.blur(); };
      });
      const secret = body.querySelector("[data-secret]");
      if (secret) secret.onkeydown = async (e) => {
        if (e.key !== "Enter" || !secret.value.trim()) return;
        if (await set("claude.apiKey", secret.value.trim())) { note("Key saved"); await load(); render(); }
      };
      body.querySelectorAll("[data-bsecret]").forEach((b) => b.onkeydown = async (e) => {
        if (e.key !== "Enter") return;
        if (await set(b.dataset.bsecret, b.value.trim())) { note(b.value.trim() ? "Saved" : "Removed"); await load(); render(); }
      });
      body.querySelector("[data-forget]")?.addEventListener("click", async () => { await set("claude.apiKey", ""); await load(); render(); });
      body.querySelector("[data-log]").onclick = () => core("revealLog");
      const ics = body.querySelector("[data-ics]");
      if (ics) ics.onkeydown = async (e) => {
        if (e.key !== "Enter" || !ics.value.trim()) return;
        try { await window.ivri.apps.call("google", "setCalendar", ics.value.trim()); note("Calendar linked"); await load(); render(); } catch (err) { note(err.message); }
      };
      body.querySelector("[data-google-in]")?.addEventListener("click", () => window.ivri.apps.call("google", "signIn").then(() => note("Finish signing in in Chrome")).catch((err) => note(err.message)));
      body.querySelectorAll("[data-gsetup]").forEach((b) => b.addEventListener("click", () => window.ivri.apps.call("google", "openSetup", b.dataset.gsetup)));
      body.querySelector("[data-gfile]")?.addEventListener("click", async () => {
        try { await window.ivri.apps.call("google", "useClientFile"); note("Set up. Signing in in Chrome"); await window.ivri.apps.call("google", "signIn"); } catch (err) { note(err.message); }
        await load(); render();
      });
      const gsec = body.querySelector("[data-gsecret]");
      if (gsec) gsec.onkeydown = async (e) => {
        if (e.key !== "Enter") return;
        try { await window.ivri.apps.call("google", "setClient", body.querySelector("[data-gid]").value, gsec.value); note("Set up. Signing in in Chrome"); await window.ivri.apps.call("google", "signIn"); } catch (err) { note(err.message); }
        await load(); render();
      };
      body.querySelector("[data-google-out]")?.addEventListener("click", async () => {
        await window.ivri.apps.call("google", "signOut").catch((err) => note(err.message));
        await load(); render();
      });
    }

    await load();
    render();
    ctx.on("google:changed", async () => { await load(); render(); });
    // A job started or finished (here, on its schedule, or from elsewhere)
    ctx.on("core:jobs", () => drawJobs());
    // The Ask shortcut was set, or another app holds it
    ctx.on("core:status", ({ key, value } = {}) => {
      if (key !== "typeToOpen.shortcut") return;
      askKey = value;
      if (view && (!body.contains(document.activeElement) || document.activeElement === body || document.activeElement === search)) render();
    });
    ctx.on("watch:changed", (v) => { if (v && v.watches) { watch = v; drawWatches(false); } else drawWatches(); });
    ctx.on("core:settings", async () => { if (!body.contains(document.activeElement) || document.activeElement === body || document.activeElement === search) { await load(); render(); } });
  },
});
})();
