// Settings panel. Opened from the tray menu (or IVRI_OPEN=settings). Every
// change is saved right away to settings.json in userData. Only what someone
// would come here to change is listed; the rest of core/settings-schema.js
// keeps its default (or what settings.json says).
(() => {
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const core = (method, ...args) => window.ivri.apps.call("core", method, ...args);

window.IvriApps.define("settings", {
  async mount(body, ctx) {
    body.classList.add("settings");
    body.innerHTML = `<div class="settings-body"></div>`;
    const content = body.querySelector(".settings-body");
    let view, google, watch = null, askKey = null;

    async function load() {
      view = await core("settings");
      askKey = await core("status", "typeToOpen.shortcut").catch(() => null);
      google = await window.ivri.apps.call("google", "status").catch(() => null);
      watch = await window.ivri.apps.call("watch", "list").catch(() => null);
    }

    // The Ask shortcut couldn't be set (main.js followAskShortcut)
    const askKeyNote = () => (askKey && askKey.ok === false ? `${esc(askKey.error || "Couldn't set that shortcut")}. Pick another.` : "");
    const toggle = (key, label, on) =>
      `<div class="srow"><span>${esc(label)}</span><button class="switch${on ? " on" : ""}" role="switch" aria-checked="${on}" data-key="${esc(key)}"><i></i></button></div>`;

    function render() {
      const v = view.values;
      content.innerHTML = `
        <div class="section">General</div>
        ${toggle("startWithWindows", "Start with Windows", v.startWithWindows)}
        <label class="field" title="Opens Ask ready to type, from any app. Leave empty for none."><i class="ph-light ph-keyboard"></i><span>Open Ask</span><input type="text" data-key="typeToOpen.shortcut" value="${esc(v["typeToOpen.shortcut"] || "")}" placeholder="like Ctrl+Alt+Space" autocomplete="off" spellcheck="false"></label>
        ${askKey && askKey.ok === false ? `<div class="srow" data-ask-key-note><span class="muted">${askKeyNote()}</span></div>` : ""}
        <div class="srow"><span>Ask can</span><select data-key="claudeCode.permissionMode">${[["default", "Open and read"], ["acceptEdits", "Also edit files"], ["bypassPermissions", "Do anything"]].map(([k, l]) => `<option value="${k}"${v["claudeCode.permissionMode"] === k ? " selected" : ""}>${l}</option>`).join("")}</select></div>
        ${toggle("overlay.showInShares", "Show Ivri in screen shares and screenshots", v["overlay.showInShares"])}

        ${watch ? `<div class="section">Watched pages</div>
        <div class="watches">${watchesHtml()}</div>
        ${watchFormHtml()}` : ""}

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
              </div>`}` : ""}
        ${(v["mcp.googleCalendar"] || v["mcp.googleTasks"]) && !v["mcp.googleCredentials"] ? `<label class="field"><i class="ph-light ph-file-code"></i><input data-key="mcp.googleCredentials" placeholder="Path to your Google key file, for Calendar and Tasks in Ask" spellcheck="false" autocomplete="off"></label>` : ""}

        <div class="note settings-note" aria-live="polite"></div>`;
      bind();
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
        for (const wait of [4000, 8000, 15000]) setTimeout(() => drawCams(), wait);
      });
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

    // ---------- Watched pages (apps/watch) ----------
    const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
    const watchesHtml = () => {
      if (!watch) return "";
      if (!watch.watches.length) return `<div class="srow"><span class="muted">Tells you when a web page changes</span></div>`;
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
        <label class="field" title="Separate words with commas. A change without any of them updates quietly."><i class="ph-light ph-funnel"></i><input data-wf="keyword" placeholder="Only if it mentions these words (optional)" autocomplete="off"></label>
        <div class="srow job-acts"><button class="outline-btn" data-wadd>Watch this page</button></div>
      </div>`;

    async function drawWatches(fresh = true) {
      if (fresh) watch = await window.ivri.apps.call("watch", "list").catch(() => watch);
      const box = body.querySelector(".watches");
      if (!box || !watch) return;
      box.innerHTML = watchesHtml();
      bindWatches();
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
    }

    async function addWatch(form) {
      try { watch = await wcall("add", form); note("Watching. You'll hear when it changes"); }
      catch (err) { note(err.message.replace(/^.*?Error: /, "")); return false; }
      drawWatches(false);
      return true;
    }

    const note = (t) => { const n = body.querySelector(".settings-note"); if (!n) return; n.textContent = t; n.classList.add("on"); clearTimeout(n._t); n._t = setTimeout(() => n.classList.remove("on"), 2600); };

    async function set(key, value) {
      try { await core("setSetting", key, value); }
      catch (err) { note(err.message.replace(/^Setting [^:]+: /, "")); return false; }
      return true;
    }

    function bind() {
      bindWatches();
      const wadd = body.querySelector("[data-wadd]");
      if (wadd) wadd.onclick = async () => {
        const form = {};
        body.querySelectorAll("[data-wf]").forEach((i) => { form[i.dataset.wf] = i.value.trim(); });
        if (await addWatch(form)) body.querySelectorAll("[data-wf]").forEach((i) => { i.value = ""; });
      };
      body.querySelectorAll("[data-wf]").forEach((i) => i.onkeydown = (e) => { if (e.key === "Enter") wadd.click(); });
      body.querySelectorAll(".switch[data-key]").forEach((b) => b.onclick = async () => {
        const on = !b.classList.contains("on");
        if (!(await set(b.dataset.key, on))) return;
        await load(); render();
      });
      body.querySelectorAll("select[data-key]").forEach((s) => s.onchange = () => set(s.dataset.key, s.value));
      body.querySelectorAll("input[data-key]").forEach((i) => {
        const save = async () => { if (await set(i.dataset.key, i.value.trim())) i.classList.remove("bad"); else i.classList.add("bad"); };
        i.onchange = save;
        i.onkeydown = (e) => { if (e.key === "Enter") i.blur(); };
      });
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
    // The Ask shortcut was set, or another app holds it
    ctx.on("core:status", ({ key, value } = {}) => {
      if (key !== "typeToOpen.shortcut") return;
      askKey = value;
      if (view && (!body.contains(document.activeElement) || document.activeElement === body)) render();
    });
    ctx.on("watch:changed", (v) => { if (v && v.watches) { watch = v; drawWatches(false); } else drawWatches(); });
    ctx.on("core:settings", async () => { if (!body.contains(document.activeElement) || document.activeElement === body) { await load(); render(); } });
  },
});
})();
