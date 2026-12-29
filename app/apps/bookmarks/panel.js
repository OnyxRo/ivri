// Bookmarks panel: save what you're on (a page, file, folder, terminal tab or
// app) with three suggested tags, then list, search and retag what's saved. Tags can be edited before saving
// (click a tag to drop it, type to add) and afterwards from the list.
(() => {
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const host = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "file:" ? "File on this PC" : u.hostname.replace(/^www\./, "");
  } catch { return url; }
};
const isWebUrl = (s) => { try { return /^(https?|file):$/.test(new URL(String(s).trim()).protocol); } catch { return false; } };
const isFile = (url) => /^file:/i.test(String(url));
const KIND_ICON = { page: "globe-simple", file: "file", folder: "folder-simple", terminal: "terminal-window", app: "app-window" };
// The line under a bookmark's name: where it is, or what it is
const subOf = (b) => b.sub || host(b.url || "");
const kindOf = (b) => b.kind || (isFile(b.url) ? "file" : "page");
const parseTags = (text) => String(text).split(/[,\s]+/).map((t) => t.trim()).filter(Boolean);

window.IvriApps.define("bookmarks", {
  mount(body, ctx) {
    body.classList.add("bookmarks");
    let page = null, tags = [], query = "", editing = null;

    body.innerHTML = `
      <div class="current"></div>
      <div class="note bm-note" aria-live="polite"></div>
      <div class="section">Saved</div>
      <label class="field"><i class="ph-light ph-magnifying-glass"></i><input class="bm-search" placeholder="Search bookmarks" spellcheck="false"></label>
      <div class="list"></div>`;
    const current = body.querySelector(".current");
    const listEl = body.querySelector(".list");
    const note = body.querySelector(".bm-note");
    const search = body.querySelector(".bm-search");

    function say(text) {
      note.textContent = text;
      note.classList.add("on");
      clearTimeout(note._t);
      note._t = setTimeout(() => note.classList.remove("on"), 2600);
    }

    function chips(list, removable) {
      return list.map((t) => `<button class="chip" data-tag="${esc(t)}"${removable ? ` aria-label="Remove ${esc(t)}"` : ""}>${esc(t)}</button>`).join("");
    }

    function renderCurrent() {
      if (!page) {
        current.innerHTML = `
          <label class="field"><i class="ph-light ph-link-simple"></i><input class="bm-url" placeholder="Paste a link to save" spellcheck="false"></label>`;
        const url = current.querySelector(".bm-url");
        url.oninput = async () => {
          if (!isWebUrl(url.value)) return;
          page = { url: url.value.trim(), title: "", from: "typed" };
          tags = await ctx.call("suggest", page);
          renderCurrent();
        };
        return;
      }
      current.innerHTML = `
        <div class="row page"><div class="ficon"><i class="ph-light ph-${KIND_ICON[kindOf(page)]}"></i></div>
          <div class="txt"><div class="nm" title="${esc(subOf(page))}">${esc(page.title || subOf(page))}</div><div class="sc">${esc(subOf(page))}</div></div>
          <button class="outline-btn" data-save>Save</button></div>
        <div class="tags">${chips(tags, true)}<input class="tag-add" placeholder="${tags.length ? "Add tag" : "Add tags"}" spellcheck="false"></div>`;
      current.querySelector("[data-save]").onclick = saveNow;
      if (page.needsHook) {
        const hint = document.createElement("p");
        hint.className = "empty bm-hook";
        hint.innerHTML = `PowerShell doesn't share which folder a tab is in. <button class="link-btn" data-hook>Track tab folders</button>`;
        current.appendChild(hint);
        hint.querySelector("[data-hook]").onclick = async () => {
          const r = await ctx.call("trackShellFolders").catch((e) => ({ ok: false, error: e.message }));
          if (!r.ok) return say(r.error || "Couldn't turn it on");
          hint.textContent = "Done. PowerShell tabs you open from now on remember their folder";
        };
      }
      current.querySelectorAll(".chip").forEach((c) => c.onclick = () => { tags = tags.filter((t) => t !== c.dataset.tag); renderCurrent(); });
      const add = current.querySelector(".tag-add");
      add.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === ",") {
          e.preventDefault();
          if (add.value.trim()) { tags = [...new Set([...tags, ...parseTags(add.value).map((t) => t.toLowerCase())])]; renderCurrent(); current.querySelector(".tag-add").focus(); }
          else saveNow();
        }
      };
    }

    async function saveNow() {
      if (!page) return;
      try {
        await ctx.call("saveBookmark", { ...page, tags });
      } catch (err) { say(err.message); return; }
      ctx.flashIcon();
      say("Saved");
      page = null; tags = [];
      renderCurrent();
      renderList();
    }

    function rowHTML(b) {
      if (editing === b.id) {
        return `<div class="row editing" data-id="${esc(b.id)}"><div class="ficon"><i class="ph-light ph-bookmark-simple"></i></div>
          <div class="txt"><div class="nm">${esc(b.title)}</div><input class="tag-edit" value="${esc(b.tags.join(", "))}" placeholder="Tags" spellcheck="false"></div></div>`;
      }
      // Drag a row to reorder; the pin keeps it at the top
      const icon = kindOf(b) === "page" ? "bookmark-simple" : KIND_ICON[kindOf(b)];
      const pin = b.pinned ? `<i class="ph ph-push-pin"></i>` : `<i class="ph-light ph-push-pin"></i>`;
      return `<div class="row bm${b.pinned ? " pinned" : ""}" data-id="${esc(b.id)}" data-pinned="${b.pinned ? 1 : 0}" role="button" tabindex="0" draggable="true">
        <i class="ph-light ph-dots-six-vertical grip"></i><div class="ficon"><i class="ph-light ph-${icon}"></i></div>
        <div class="txt"><div class="nm" title="${esc(subOf(b))}">${esc(b.title)}</div><div class="sc">${esc(b.tags.length ? b.tags.join(", ") : subOf(b))}</div></div>
        <div class="acts"><button class="ibtn pin-btn${b.pinned ? " on" : ""}" data-pin aria-label="${b.pinned ? "Unpin" : "Pin"}" title="${b.pinned ? "Unpin" : "Pin to top"}">${pin}</button><button class="ibtn" data-edit aria-label="Edit tags" title="Edit tags"><i class="ph-light ph-tag"></i></button><button class="ibtn" data-remove aria-label="Remove" title="Remove"><i class="ph-light ph-trash"></i></button></div></div>`;
    }

    async function renderList() {
      const items = await ctx.call("list", query, 100);
      // A thin rule between pinned bookmarks and the rest
      const firstLoose = items.findIndex((b) => !b.pinned);
      listEl.innerHTML = items.length ? items.map((b, i) => (i === firstLoose && i > 0 ? `<div class="pin-rule"></div>` : "") + rowHTML(b)).join("")
        : `<p class="empty">${query ? `Nothing matches "${esc(query)}"` : "Nothing saved yet"}</p>`;
      const edit = listEl.querySelector(".tag-edit");
      if (edit) {
        edit.focus();
        edit.setSelectionRange(edit.value.length, edit.value.length);
        edit.onkeydown = async (e) => {
          if (e.key === "Enter") {
            await ctx.call("setTags", editing, parseTags(edit.value));
            editing = null; renderList();
          } else if (e.key === "Escape") {
            e.stopPropagation(); // keep the panel open
            editing = null; renderList();
          }
        };
      }
    }

    listEl.addEventListener("click", async (e) => {
      const row = e.target.closest(".row");
      if (!row || row.classList.contains("editing")) return;
      const id = row.dataset.id;
      try {
        if (e.target.closest("[data-pin]")) { await ctx.call("pin", id, row.dataset.pinned !== "1"); return; }
        if (e.target.closest("[data-edit]")) { editing = id; return renderList(); }
        if (e.target.closest("[data-remove]")) { await ctx.call("remove", id); return; }
        await ctx.call("open", id);
      } catch (err) { say(err.message); }
    });
    search.oninput = () => { query = search.value; renderList(); };

    // Drag to reorder. Dropping onto a pinned bookmark pins it, onto an
    // unpinned one unpins it, so pins can be made by dragging too.
    let dragId = null;
    const rows = () => [...listEl.querySelectorAll(".row.bm")];
    listEl.addEventListener("dragstart", (e) => {
      const row = e.target.closest(".row.bm");
      if (!row || query) { e.preventDefault(); if (query) say("Clear the search to reorder"); return; }
      dragId = row.dataset.id;
      row.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", dragId);
    });
    listEl.addEventListener("dragover", (e) => {
      if (!dragId) return;
      e.preventDefault();
      const over = e.target.closest(".row.bm");
      const moving = listEl.querySelector(`.row.bm[data-id="${CSS.escape(dragId)}"]`);
      if (!over || !moving || over === moving) return;
      const r = over.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      over.parentNode.insertBefore(moving, after ? over.nextSibling : over);
    });
    listEl.addEventListener("drop", (e) => e.preventDefault());
    listEl.addEventListener("dragend", async () => {
      const moving = listEl.querySelector(".row.bm.dragging");
      if (!moving) { dragId = null; return; }
      moving.classList.remove("dragging");
      const list = rows();
      const i = list.indexOf(moving);
      // Pinned on both sides: pin it. Unpinned on both sides: unpin it.
      // Right at the line between them: keep what it was.
      const cur = moving.dataset.pinned === "1";
      const prev = list[i - 1] ? list[i - 1].dataset.pinned === "1" : null;
      const next = list[i + 1] ? list[i + 1].dataset.pinned === "1" : null;
      const sides = [prev, next].filter((v) => v !== null);
      const wantPinned = sides.length && sides.every((v) => v) ? true : sides.length && sides.every((v) => !v) ? false : cur;
      try {
        if ((moving.dataset.pinned === "1") !== wantPinned) await ctx.call("pin", dragId, wantPinned);
        await ctx.call("reorder", rows().map((r) => r.dataset.id));
      } catch (err) { say(err.message); }
      dragId = null;
    });

    ctx.on("changed", () => { if (!editing) renderList(); });

    (async () => {
      page = await ctx.call("currentPage").catch(() => null);
      if (page) tags = await ctx.call("suggest", page);
      renderCurrent();
    })();
    renderList();

    return {
      setPage: async (p) => { page = { from: "test", ...p }; tags = await ctx.call("suggest", page); renderCurrent(); },
      save: saveNow,
    };
  },
});
})();
