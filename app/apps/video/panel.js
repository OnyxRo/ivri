// Video panel: download the video on the tab you're on, or a pasted link
// (YouTube, TikTok, X, Instagram, Reddit and about 1,800 other sites through
// yt-dlp), pick the quality. Live speed while watching, and a download
// button on any video in a page, come from the Ivri Video Chrome helper.
// Talks to apps/video/service.js.
(() => {
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const base = (p) => String(p || "").split(/[\\/]/).pop();
const isWeb = (s) => { try { return /^https?:$/.test(new URL(String(s).trim()).protocol); } catch { return false; } };
const QUALITY = [["best", "Best"], ["1080", "1080p"], ["720", "720p"], ["audio", "Audio"]];
const RING_C = 2 * Math.PI * 8;

function ring(j) {
  const f = Math.max(0, Math.min(1, j.fraction || 0));
  const wait = j.fraction == null;
  return `<svg class="vring${wait ? " wait" : ""}" viewBox="0 0 20 20" role="img" aria-label="${wait ? "Starting" : Math.round(f * 100) + "%"}"><circle class="trk" cx="10" cy="10" r="8"/><circle class="bar" cx="10" cy="10" r="8" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${(RING_C * (1 - f)).toFixed(2)}"/></svg>`;
}

window.IvriApps.define("video", {
  mount(body, ctx) {
    body.classList.add("video");
    let cur = null, prefs = { quality: "best", speed: 1 }, jobs = [], tools = { ytdlp: true, ffmpeg: true }, helper = {};

    body.innerHTML = `
      <div class="v-current"></div>
      <label class="field"><i class="ph-light ph-link-simple"></i><input class="v-url" placeholder="Or paste a video link" spellcheck="false"><button class="run-btn v-go" hidden>Download</button></label>
      <div class="note v-note" aria-live="polite"></div>
      <div class="section">Quality</div>
      <div class="vseg v-quality">${QUALITY.map(([v, l]) => `<button data-q="${v}">${l}</button>`).join("")}</div>
      <div class="v-tools"></div>
      <div class="section v-jobs-h">Downloads<button class="link v-clear" hidden>Clear failed</button></div>
      <div class="v-jobs"></div>
      <div class="v-helper"></div>
`;
    const $ = (s) => body.querySelector(s);
    const note = $(".v-note"), urlIn = $(".v-url"), go = $(".v-go");

    function say(text) {
      note.textContent = text;
      note.classList.add("on");
      clearTimeout(note._t);
      note._t = setTimeout(() => note.classList.remove("on"), 3200);
    }

    function paintPrefs() {
      body.querySelectorAll(".v-quality button").forEach((b) => b.classList.toggle("on", b.dataset.q === prefs.quality));
    }

    function renderCurrent() {
      const el = $(".v-current");
      if (!cur) { el.innerHTML = `<p class="empty">Click a browser tab with a video, or paste a link below</p>`; return; }
      el.innerHTML = `
        <div class="row v-page"><div class="ficon"><i class="ph-light ph-${esc(cur.icon)}"></i></div>
          <div class="txt"><div class="nm" title="${esc(cur.url)}">${esc(cur.title)}</div><div class="sc">${cur.noVideo ? `Use the download button on the video itself (Chrome helper)` : `${esc(cur.site)}${cur.from === "clipboard" ? " · copied link" : ""}`}</div></div>
          ${cur.noVideo ? "" : `<button class="outline-btn" data-dl>Download</button>`}</div>`;
      const dl = el.querySelector("[data-dl]");
      if (dl) dl.onclick = () => start(cur.url, cur.title);
    }

    function renderTools() {
      const miss = [!tools.ytdlp && "yt-dlp (pip install yt-dlp)", !tools.ffmpeg && "ffmpeg (winget install ffmpeg)"].filter(Boolean);
      $(".v-tools").innerHTML = miss.length ? `<p class="empty">Needs ${miss.map(esc).join(" and ")}</p>` : "";
    }

    // Speed while watching lives on the video itself (the helper's badge and
    // popup); the panel only offers to set the helper up when it's missing
    function renderHelper() {
      const on = helper.at && Date.now() - helper.at < 14 * 86400000;
      $(".v-helper").innerHTML = on ? ""
        : `<div class="section">Chrome helper</div><p class="v-hint">Add the Ivri Video helper to Chrome to change speed live on any video (S and D keys, like Video Speed Controller) and get a download button on every video, including MP4s inside a page.</p>
           <button class="outline-btn v-setup">Set up in Chrome</button>`;
      const b = $(".v-setup");
      if (b) b.onclick = async () => {
        const r = await ctx.call("setupHelper").catch((e) => ({ ok: false, message: e.message }));
        $(".v-helper").insertAdjacentHTML("beforeend", `<ol class="v-steps"><li>In Chrome's Extensions page, turn on <b>Developer mode</b> (top right)</li><li>Click <b>Load unpacked</b></li><li>Paste the folder path (it's on your clipboard) and click <b>Select Folder</b></li><li>Pin Ivri Video from the puzzle icon</li></ol>${r && r.chrome === false ? `<p class="v-hint">Chrome wasn't found. Open chrome://extensions yourself.</p>` : ""}`);
        b.remove();
      };
    }

    function jobRow(j) {
      const name = esc(j.state === "done" ? base(j.out) : j.title);
      const sc = j.state === "working" ? esc(j.stage || (j.fraction == null ? "Starting" : `${Math.round(j.fraction * 100)}%`) + "")
        : j.state === "done" ? esc(j.note || "Click to open")
        : esc(j.error || "Failed");
      const mark = j.state === "working" ? ring(j) : `<i class="ph-light ph-${j.state === "done" ? "check-circle" : "warning-circle"}"></i>`;
      const recording = j.kind === "record" && j.state === "working" && /^Recording/.test(j.stage || "");
      const acts = recording ? `<button class="ibtn" data-stoprec="${j.id}" aria-label="Stop and save" title="Stop and save"><i class="ph-light ph-stop"></i></button><button class="ibtn" data-cancel="${j.id}" aria-label="Cancel" title="Cancel"><i class="ph-light ph-x"></i></button>`
        : j.state === "working" ? `<button class="ibtn" data-cancel="${j.id}" aria-label="Cancel" title="Cancel"><i class="ph-light ph-x"></i></button>`
        : j.state === "done" ? `<button class="ibtn" data-reveal="${esc(j.out)}" aria-label="Show in folder" title="Show in folder"><i class="ph-light ph-folder-open"></i></button><button class="ibtn" data-remove="${j.id}" aria-label="Remove from list" title="Remove from list"><i class="ph-light ph-x"></i></button>`
        : (j.canUpdate ? `<button class="ibtn" data-update aria-label="Update the downloader" title="Update the downloader"><i class="ph-light ph-arrow-clockwise"></i></button>` : "")
          + `<button class="ibtn" data-remove="${j.id}" aria-label="Dismiss" title="Dismiss"><i class="ph-light ph-x"></i></button>`;
      const cmd = j.command ? `<div class="v-cmd" title="${esc(j.command)}"><code>${esc(j.command)}</code><button class="ibtn" data-copycmd="${j.id}" aria-label="Copy the command" title="Copy the command"><i class="ph-light ph-copy"></i></button></div>` : "";
      const open = j.state === "done" ? ` role="button" tabindex="0" data-open="${esc(j.out)}"` : "";
      return `<div class="row job ${j.state}" data-job="${j.id}"${open}><div class="ficon">${mark}</div><div class="txt"><div class="nm" title="${name}">${name}</div><div class="sc" title="${sc}">${sc}</div>${cmd}</div><div class="acts${j.state === "done" ? "" : " always"}">${acts}</div></div>`;
    }

    function renderJobs() {
      $(".v-jobs-h").hidden = !jobs.length;
      $(".v-clear").hidden = !jobs.some((j) => j.state === "failed");
      $(".v-jobs").innerHTML = jobs.map(jobRow).join("");
    }

    async function start(url, title) {
      try {
        await ctx.call("download", { url, title, quality: prefs.quality });
        ctx.flashIcon();
      } catch (e) { say(e.message); }
    }

    body.querySelector(".v-quality").onclick = async (e) => {
      const b = e.target.closest("[data-q]"); if (!b) return;
      prefs = await ctx.call("setPrefs", { quality: b.dataset.q }); paintPrefs();
    };
    urlIn.oninput = () => { go.hidden = !isWeb(urlIn.value); };
    const goUrl = () => { if (!isWeb(urlIn.value)) return say("That isn't a web address"); start(urlIn.value.trim(), ""); urlIn.value = ""; go.hidden = true; };
    go.onclick = goUrl;
    urlIn.onkeydown = (e) => { if (e.key === "Enter") goUrl(); };
    $(".v-clear").onclick = () => ctx.call("clearFailed").catch((err) => say(err.message));
    $(".v-jobs").onclick = async (e) => {
      const t = e.target.closest("[data-copycmd],[data-stoprec],[data-cancel],[data-reveal],[data-remove],[data-update],[data-open]");
      if (!t) return;
      e.stopPropagation();
      if (t.dataset.copycmd) { const j = jobs.find((x) => x.id === t.dataset.copycmd); if (j) { navigator.clipboard.writeText(j.command).then(() => say("Command copied"), () => say("Couldn't copy")); } }
      else if (t.dataset.stoprec) ctx.call("stopRecording", t.dataset.stoprec).catch((err) => say(err.message));
      else if (t.dataset.cancel) ctx.call("cancel", t.dataset.cancel);
      else if (t.dataset.reveal) ctx.call("reveal", t.dataset.reveal);
      else if (t.dataset.remove) ctx.call("remove", t.dataset.remove);
      else if ("update" in t.dataset) { say("Updating the downloader..."); const r = await ctx.call("updateDownloader").catch((err) => ({ message: err.message })); say(r.message); }
      else if (t.dataset.open) { const err = await ctx.call("open", t.dataset.open); if (err) say("That file is gone or can't be opened"); }
    };

    const offJobs = ctx.on("jobs", (list) => { jobs = list; renderJobs(); });
    const offHelper = ctx.on("helper", (h) => { helper = h || {}; renderHelper(); });
    const offProg = ctx.on("progress", (p) => {
      const j = jobs.find((x) => x.id === p.id); if (!j) return;
      Object.assign(j, { fraction: p.fraction, stage: p.stage });
      // Updated in place: redrawing the row would swallow a click on its X
      const row = body.querySelector(`.job[data-job="${p.id}"]`);
      if (!row) return;
      const icon = row.querySelector(".ficon"); if (icon) icon.innerHTML = ring(j);
      const sc = row.querySelector(".sc"); if (sc) sc.textContent = sc.title = j.stage || (j.fraction == null ? "Starting" : `${Math.round(j.fraction * 100)}%`);
    });

    (async () => {
      const [c, p, js, t, h] = await Promise.all([ctx.call("current").catch(() => null), ctx.call("prefs"), ctx.call("jobs"), ctx.call("tools"), ctx.call("helper").catch(() => ({}))]);
      cur = c; prefs = p; jobs = js; tools = t; helper = h || {};
      renderCurrent(); paintPrefs(); renderJobs(); renderTools(); renderHelper();
    })();

    return { unmount() { offJobs && offJobs(); offHelper && offHelper(); offProg && offProg(); clearTimeout(note._t); } };
  },
});
})();
