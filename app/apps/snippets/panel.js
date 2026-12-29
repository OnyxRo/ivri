// Snippets panel: search, add, edit and remove slash snippets. Espanso does
// the typing; Ivri only keeps the list and writes Espanso's ivri.yml.
(() => {
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const preview = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 120);

window.IvriApps.define("snippets", {
  mount(body, ctx) {
    body.classList.add("snippets");
    body.innerHTML = `
      <div class="sn-missing" hidden><span>Install Espanso to use snippets in every app</span><button class="outline-btn" data-install>Get Espanso</button></div>
      <div class="sn-top">
        <label class="field sn-search"><i class="ph-light ph-magnifying-glass"></i><input placeholder="Search snippets" aria-label="Search snippets" autocomplete="off" spellcheck="false"></label>
        <button class="ibtn" data-new title="New snippet" aria-label="New snippet"><i class="ph-light ph-plus"></i></button>
      </div>
      <form class="sn-edit" hidden autocomplete="off">
        <label class="field sn-trigger"><span>/</span><input name="trigger" placeholder="trigger" maxlength="40" aria-label="Trigger word" spellcheck="false"></label>
        <textarea name="text" placeholder="Text to paste" aria-label="Snippet text" spellcheck="true"></textarea>
        <div class="sn-err" aria-live="polite"></div>
        <div class="sn-acts"><button type="submit" class="outline-btn">Save</button><button type="button" class="link" data-cancel>Cancel</button></div>
      </form>
      <div class="undo" hidden aria-live="polite"><span></span><button class="link" data-undo>Undo</button></div>
      <div class="list" role="list"></div>`;
    const $ = (s) => body.querySelector(s);
    const search = $(".sn-search input"), listEl = $(".list"), undoEl = $(".undo");
    const form = $(".sn-edit"), trig = form.elements.trigger, text = form.elements.text, err = $(".sn-err");
    let data = { items: [], status: { installed: true } }, editing = null, undoTimer = 0;

    function showUndo(msg, canUndo = true) {
      undoEl.hidden = false;
      undoEl.querySelector("span").textContent = msg;
      undoEl.querySelector("[data-undo]").hidden = !canUndo;
      clearTimeout(undoTimer);
      undoTimer = setTimeout(() => { undoEl.hidden = true; }, 6000);
    }

    function render() {
      const items = data.items || [];
      ctx.setTitle(items.length ? `Snippets (${items.length})` : "Snippets");
      $(".sn-missing").hidden = !!(data.status && data.status.installed);
      const q = search.value.trim().toLowerCase().replace(/^\//, "");
      const shown = q ? items.filter((s) => s.trigger.toLowerCase().includes(q) || s.text.toLowerCase().includes(q)) : items;
      if (!items.length) { listEl.innerHTML = `<p class="empty">No snippets yet. Add one with the plus button.</p>`; return; }
      if (!shown.length) { listEl.innerHTML = `<p class="empty">No snippet matches that.</p>`; return; }
      listEl.innerHTML = shown.map((s) => `<div class="row" role="listitem" data-id="${esc(s.id)}" title="Edit">
        <span class="txt"><div class="nm">/${esc(s.trigger)}</div><div class="sc">${esc(preview(s.text))}</div></span>
        <span class="acts"><button class="ibtn warn" data-remove title="Remove" aria-label="Remove"><i class="ph-light ph-trash"></i></button></span></div>`).join("");
    }

    async function load() {
      try { data = await ctx.call("list"); } catch (e) { data = { items: [], status: { installed: true } }; showUndo(e.message, false); }
      render();
    }

    function openEditor(s) {
      editing = s ? s.id : null;
      trig.value = s ? s.trigger : "";
      text.value = s ? s.text : "";
      err.textContent = "";
      form.hidden = false;
      (s ? text : trig).focus();
    }
    function closeEditor() { form.hidden = true; editing = null; err.textContent = ""; }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await ctx.call("save", { id: editing, trigger: trig.value, text: text.value });
        closeEditor();
        load();
      } catch (e2) { err.textContent = e2.message; }
    });
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeEditor(); }
      if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); form.requestSubmit(); }
    });
    $("[data-cancel]").addEventListener("click", closeEditor);
    $("[data-new]").addEventListener("click", () => openEditor(null));
    $("[data-install]").addEventListener("click", () => ctx.call("openInstall").catch((e) => showUndo(e.message, false)));
    search.addEventListener("input", render);

    listEl.addEventListener("click", async (e) => {
      const rowEl = e.target.closest(".row");
      if (!rowEl) return;
      const s = (data.items || []).find((x) => x.id === rowEl.dataset.id);
      if (!s) return;
      if (e.target.closest("[data-remove]")) {
        if (editing === s.id) closeEditor();
        try { await ctx.call("remove", s.id); showUndo(`Removed /${s.trigger}`); } catch (e2) { showUndo(e2.message, false); }
        return load();
      }
      openEditor(s);
    });

    undoEl.querySelector("[data-undo]").addEventListener("click", async () => {
      undoEl.hidden = true;
      try { await ctx.call("undo"); } catch (e) { showUndo(e.message, false); }
      load();
    });

    ctx.on("changed", () => load());
    load();
    setTimeout(() => search.focus(), 50);
    return { load };
  },
});
})();
