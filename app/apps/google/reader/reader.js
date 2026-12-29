// The mail reader inside Ivri Home: one Gmail thread, newest message open,
// older ones folded. Bodies draw in an iframe sandboxed without scripts
// (window.mail.framePage adds a CSP with no scripts and, until you choose
// Show images, no images from the web). Links in an email open in the browser.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const errText = (err) => String((err && err.message) || err || "Something went wrong").replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

let thread = null;   // what google.message returned
let threadId = "";
const open = new Set();      // message ids unfolded
const images = new Set();    // message ids with web images on
let busy = false;

const who = (a) => (a ? (a.name && a.name !== a.addr ? a.name : a.addr) : "");
const whoFull = (a) => (a ? (a.name && a.name !== a.addr ? `${esc(a.name)} <span class="addr">&lt;${esc(a.addr)}&gt;</span>` : esc(a.addr)) : "");
const when = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "numeric", minute: "2-digit" });
};
const size = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n > 1024 ? `${Math.round(n / 1024)} KB` : `${n || 0} B`);

function status(html, kind = "") {
  const s = $("status");
  s.hidden = !html;
  s.className = `status ${kind}`;
  s.innerHTML = html || "";
}

async function load(id) {
  threadId = id;
  thread = null; open.clear(); images.clear();
  $("actions").hidden = true;
  $("subject").textContent = "Loading";
  $("count").textContent = "";
  $("msgs").innerHTML = `<div class="empty"><span class="busy"></span></div>`;
  status("");
  if (!id) { $("subject").textContent = "No email picked"; $("msgs").innerHTML = ""; return; }
  try {
    thread = await window.mail.message(id);
  } catch (err) {
    if (threadId !== id) return;
    $("subject").textContent = "Couldn't open this email";
    $("msgs").innerHTML = `<div class="empty"><i class="ph-light ph-warning-circle"></i><div>${esc(errText(err))}</div>
      <button class="btn ghost" data-gmail><i class="ph-light ph-arrow-square-out"></i>Open in Gmail instead</button></div>`;
    return;
  }
  if (threadId !== id) return;
  const last = thread.messages[thread.messages.length - 1];
  open.add(last.id);
  // Unread ones open too, so nothing new is folded away
  for (const m of thread.messages) if (m.unread) open.add(m.id);
  draw();
  if (thread.canModify && thread.messages.some((m) => m.unread)) window.mail.markRead(id).catch(() => {});
}

function draw() {
  const t = thread;
  $("subject").textContent = t.subject;
  $("count").textContent = t.messages.length > 1 ? `${t.messages.length} messages` : "";
  $("actions").hidden = false;
  $("archive").hidden = !t.canModify || !t.inbox;
  $("msgs").innerHTML = t.messages.map((m) => (open.has(m.id) ? msgOpen(m) : msgFolded(m))).join("");
  for (const m of t.messages) if (open.has(m.id)) fillFrame(m);
}

function msgFolded(m) {
  return `<article class="msg folded" data-unfold="${esc(m.id)}">
    <div class="avatar">${esc(who(m.from).slice(0, 1).toUpperCase())}</div>
    <div class="fold-text"><b>${esc(who(m.from))}</b> <span class="snip">${esc(m.snippet)}</span></div>
    <div class="date">${esc(when(m.date))}</div>
  </article>`;
}

function msgOpen(m) {
  const to = m.to.map(whoFull).join(", ");
  const cc = m.cc.map(whoFull).join(", ");
  const files = m.attachments.map((a) => `<div class="file">
      <i class="ph-light ph-${/^image\//.test(a.mimeType) ? "image" : /pdf/.test(a.mimeType) ? "file-pdf" : "paperclip"}"></i>
      <span class="n" title="${esc(a.filename)}">${esc(a.filename)}</span><span class="sz">${size(a.size)}</span>
      ${a.attachmentId && !a.risky ? `<button class="btn small ghost" data-att="${esc(a.attachmentId)}" data-mid="${esc(m.id)}" data-name="${esc(a.filename)}" data-mode="open">Open</button>` : ""}
      ${a.attachmentId ? `<button class="btn small ghost" data-att="${esc(a.attachmentId)}" data-mid="${esc(m.id)}" data-name="${esc(a.filename)}" data-mode="save" title="Save to Downloads">Save</button>` : ""}
      ${a.risky ? `<span class="warn" title="This kind of file runs a program when opened">Runs a program</span>` : ""}
    </div>`).join("");
  return `<article class="msg" data-mid="${esc(m.id)}">
    <div class="head"${thread.messages.length > 1 ? ` data-fold="${esc(m.id)}"` : ""}>
      <div class="avatar">${esc(who(m.from).slice(0, 1).toUpperCase())}</div>
      <div class="hdr">
        <div class="from">${whoFull(m.from)}</div>
        ${to ? `<div class="line"><span class="k">To</span> ${to}</div>` : ""}
        ${cc ? `<div class="line"><span class="k">Cc</span> ${cc}</div>` : ""}
      </div>
      <div class="date">${esc(when(m.date))}</div>
    </div>
    ${m.remoteImages && !images.has(m.id) ? `<div class="imgnote"><i class="ph-light ph-image"></i>Images from the web are hidden, so the sender can't tell you opened it.
      <button class="linkbtn" data-images="${esc(m.id)}">Show images</button></div>` : ""}
    <div class="body">${m.kind === "empty" ? `<div class="quiet">This email has no text.</div>` : `<iframe sandbox="allow-same-origin allow-popups" referrerpolicy="no-referrer" title="Email body" data-frame="${esc(m.id)}"></iframe>`}</div>
    ${files ? `<div class="files"><div class="k">${m.attachments.length} attachment${m.attachments.length > 1 ? "s" : ""}</div>${files}</div>` : ""}
  </article>`;
}

// The iframe grows to fit its email (allow-same-origin lets this page
// measure it; scripts stay off inside it either way)
function fillFrame(m) {
  const f = document.querySelector(`iframe[data-frame="${CSS.escape(m.id)}"]`);
  if (!f) return;
  const fit = () => {
    try {
      const d = f.contentDocument;
      if (!d || !d.documentElement) return;
      f.style.height = Math.min(20000, Math.max(60, d.documentElement.scrollHeight)) + "px";
    } catch {}
  };
  f.addEventListener("load", () => { fit(); setTimeout(fit, 300); setTimeout(fit, 1500); });
  f.srcdoc = window.mail.framePage(m.html, images.has(m.id));
}

document.addEventListener("click", async (e) => {
  let b;
  if ((b = e.target.closest("[data-unfold]"))) { open.add(b.dataset.unfold); return draw(); }
  if ((b = e.target.closest("[data-fold]")) && !e.target.closest("a, button")) { open.delete(b.dataset.fold); return draw(); }
  if ((b = e.target.closest("[data-images]"))) { images.add(b.dataset.images); return draw(); }
  if (e.target.closest("[data-gmail]")) return window.mail.openInGmail(threadId).catch(() => {});
  if ((b = e.target.closest("[data-att]"))) {
    b.disabled = true;
    try {
      const r = await window.mail.attachment(b.dataset.mid, b.dataset.att, b.dataset.name, b.dataset.mode);
      status(r.opened ? `Opened ${esc(b.dataset.name)}` : `Saved ${esc(b.dataset.name)} to Downloads`, "ok");
    } catch (err) { status(esc(errText(err)), "bad"); }
    b.disabled = false;
  }
  if ((b = e.target.closest("[data-unarchive]"))) {
    try { await window.mail.unarchive(threadId); thread.inbox = true; draw(); status("Back in the inbox", "ok"); }
    catch (err) { status(esc(errText(err)), "bad"); }
  }
});

$("gmail").onclick = () => window.mail.openInGmail(threadId).catch((err) => status(esc(errText(err)), "bad"));

$("reply").onclick = async () => {
  if (!thread) return;
  // Reply to the newest message that isn't yours
  const theirs = thread.messages.filter((m) => m.from.addr !== thread.me);
  const m = theirs[theirs.length - 1] || thread.messages[thread.messages.length - 1];
  const to = (m.replyTo && m.replyTo.addr) || m.from.addr;
  const subject = /^re:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject}`;
  try { await window.mail.compose(to, { subject }); status("Reply opened in Gmail in Chrome", "ok"); }
  catch (err) { status(esc(errText(err)), "bad"); }
};

$("archive").onclick = async () => {
  if (!thread) return;
  $("archive").disabled = true;
  try {
    await window.mail.archive(threadId);
    thread.inbox = false;
    draw();
    status(`Archived. <button class="linkbtn" data-unarchive>Undo</button>`, "ok");
  } catch (err) { status(esc(errText(err)), "bad"); }
  $("archive").disabled = false;
};

window.mail.onShow((id) => { if (id && id !== threadId) load(id); });
load(decodeURIComponent(location.hash.slice(1)));
