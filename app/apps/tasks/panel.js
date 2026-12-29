// Tasks panel: add a task, tick it off to remove it. Emails from the Gmail
// Primary inbox are tasks in the same list; ticking one archives it.
(() => {
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const when = (at) => {
  if (!at) return "";
  const d = new Date(at);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
};

window.IvriApps.define("tasks", {
  mount(body, ctx) {
    body.classList.add("tasks");
    body.innerHTML = `
      <form class="field add-task" autocomplete="off"><i class="ph-light ph-plus"></i><input placeholder="Add a task" maxlength="300" aria-label="Add a task"></form>
      <div class="undo" hidden aria-live="polite"><span></span><button class="link" data-undo>Undo</button></div>
      <div class="list" role="list"></div>`;
    const form = body.querySelector(".add-task"), input = form.querySelector("input");
    const listEl = body.querySelector(".list"), undoEl = body.querySelector(".undo");
    let data = { items: [], signedIn: true }, busy = false, undoTimer = 0;

    function showUndo(text, canUndo = true) {
      undoEl.hidden = false;
      undoEl.querySelector("span").textContent = text;
      undoEl.querySelector("[data-undo]").hidden = !canUndo;
      clearTimeout(undoTimer);
      undoTimer = setTimeout(() => { undoEl.hidden = true; }, 6000);
    }

    function row(t) {
      const tick = `<button class="tick" data-tick title="${t.mail ? "Done. Archives it until someone replies" : "Done. Removes it"}" aria-label="Done"><i class="ph-bold ph-check"></i></button>`;
      if (!t.mail) {
        return `<div class="row${t.highlight ? " hl" : ""}" role="listitem" data-id="${esc(t.id)}">${tick}<span class="txt"><div class="nm">${esc(t.title)}</div></span>
          <span class="acts"><button class="ibtn" data-hl title="${t.highlight ? "Remove highlight" : "Highlight"}" aria-label="Highlight"><i class="ph-light ph-highlighter"></i></button><button class="ibtn" data-edit title="Rename" aria-label="Rename"><i class="ph-light ph-pencil-simple"></i></button></span></div>`;
      }
      const meta = [esc(t.from) + (t.count > 1 ? ` (${t.count})` : ""), esc(when(t.at))].filter(Boolean).join(", ");
      return `<div class="row mail${t.unread ? " unread" : ""}" role="listitem" data-id="${esc(t.id)}" title="Open the email in Ivri Home">${tick}
        <span class="txt"><div class="nm">${esc(t.title)}</div><div class="sc">${meta}</div></span>
        <i class="ph-light ph-envelope-simple src" aria-label="Email"></i>
        <span class="acts">${t.addr ? `<button class="ibtn warn" data-block title="Block ${esc(t.addr)}" aria-label="Block sender"><i class="ph-light ph-prohibit"></i></button>` : ""}</span></div>`;
    }

    function render() {
      const items = data.items || [];
      const mails = items.filter((t) => t.mail).length;
      ctx.setTitle(items.length ? `Tasks (${items.length})` : "Tasks");
      let html = items.length ? items.map(row).join("") : `<p class="empty">Nothing to do. Add something above.</p>`;
      if (data.error && data.signedIn) html += `<p class="empty">Couldn't reach Gmail: ${esc(data.error)}</p>`;
      if (!data.signedIn) html += `<div class="sign">Sign in to Google in Settings and your inbox shows up here as tasks.</div>`;
      else if (items.length && !mails && !data.error) html += `<p class="empty">Inbox zero</p>`;
      listEl.innerHTML = html;
    }

    // fresh: ask Gmail now rather than reusing the last copy, so opening
    // the panel after archiving something in Gmail shows it already gone
    async function load({ fresh = false } = {}) {
      if (busy) return;
      try { data = await ctx.call("list", { fresh }); } catch (err) { data = { items: [], signedIn: true, error: err.message }; }
      render();
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      input.value = "";
      try { await ctx.call("add", v); } catch (err) { showUndo(err.message, false); }
      load();
    });

    listEl.addEventListener("click", async (e) => {
      if (e.target.closest("[data-cancel]")) { e.target.closest(".ask").remove(); return; }
      const yes = e.target.closest("[data-yes]");
      if (yes) {
        const t = (data.items || []).find((x) => x.id === yes.dataset.yes);
        yes.closest(".ask").remove();
        try { await ctx.call("blockSender", yes.dataset.yes); showUndo(`Blocked ${t ? t.addr : "the sender"}`, false); } catch (err) { showUndo(err.message, false); }
        return load();
      }
      const rowEl = e.target.closest(".row");
      if (!rowEl) return;
      const id = rowEl.dataset.id, t = (data.items || []).find((x) => x.id === id);
      if (!t) return;
      if (e.target.closest("[data-tick]")) {
        rowEl.classList.add("gone");
        busy = true;
        try {
          await ctx.call("remove", id);
          showUndo(t.mail ? `Archived "${t.title}"` : `Removed "${t.title}"`);
        } catch (err) { rowEl.classList.remove("gone"); showUndo(err.message, false); }
        busy = false;
        return load();
      }
      if (e.target.closest("[data-edit]")) return rename(rowEl, t);
      if (e.target.closest("[data-hl]")) {
        try { await ctx.call("highlight", id); } catch (err) { showUndo(err.message, false); }
        return load();
      }
      if (e.target.closest("[data-block]")) {
        listEl.querySelectorAll(".ask").forEach((x) => x.remove());
        rowEl.insertAdjacentHTML("afterend", `<div class="ask">Block ${esc(t.addr)}? Their mail goes to the trash from now on.
          <button class="outline-btn warn" data-yes="${esc(id)}">Block</button><button class="link" data-cancel>Cancel</button></div>`);
        return;
      }
      if (t.mail) ctx.call("openMail", id).catch((err) => showUndo(err.message, false));
    });

    function rename(rowEl, t) {
      const nm = rowEl.querySelector(".nm");
      nm.contentEditable = "true";
      nm.focus();
      document.getSelection().selectAllChildren(nm);
      const done = async (keep) => {
        nm.onblur = nm.onkeydown = null;
        nm.contentEditable = "false";
        const v = nm.textContent.trim();
        if (keep && v && v !== t.title) { try { await ctx.call("rename", t.id, v); } catch (err) { showUndo(err.message, false); } }
        load();
      };
      nm.onkeydown = (e) => {
        if (e.key === "Enter") { e.preventDefault(); done(true); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      };
      nm.onblur = () => done(true);
    }

    undoEl.querySelector("[data-undo]").addEventListener("click", async () => {
      undoEl.hidden = true;
      try { await ctx.call("undo"); } catch (err) { showUndo(err.message, false); }
      load();
    });

    ctx.on("changed", () => load());
    load({ fresh: true });
    setTimeout(() => input.focus(), 50);
    return { load };
  },
});
})();
