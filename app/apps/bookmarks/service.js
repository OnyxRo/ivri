// Bookmarks, main process side: a local list of saved places with tags, kept
// in userData/data/bookmarks/bookmarks.json. A full bookmarks app can take over later;
// the panel already links to it when its address is set.
//
// A bookmark is whatever you were doing (core/desktop.js works it out):
//   page      a browser tab (Chrome or Edge)
//   file      a file open in an app (Word, Notepad, Acrobat...)
//   folder    a File Explorer folder
//   terminal  a terminal tab in a folder (PowerShell, cmd, bash)
//   app       an app, or VS Code in a folder
// Double-clicking the capsule icon calls quickSave, which saves the window you were
// on right away with suggested tags, no panel needed. Bookmarks can be pinned
// (pinned ones stay on top) and put in any order by dragging.
const crypto = require("crypto");
const { suggestTags, normalizeTags, words } = require("./tags");
const browser = require("../../core/browser");
const desktop = require("../../core/desktop");
const KINDS = ["page", "file", "folder", "terminal", "app"];
const isWinPath = (p) => /^[a-zA-Z]:[\\/]/.test(String(p || ""));

// Web pages and local files can be saved
const isSavable = (s) => {
  try { const u = new URL(String(s).trim()); return ["http:", "https:", "file:"].includes(u.protocol); } catch { return false; }
};

function titleFromUrl(url) {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname).split("/").filter(Boolean).pop() || "";
    if (u.protocol === "file:") return last || url;
    const t = last.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[-_]+/g, " ").trim();
    return t ? t[0].toUpperCase() + t.slice(1) : u.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function matches(b, q) {
  const qs = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!qs.length) return true;
  const hay = [b.title, b.url, b.sub, b.kind, b.state && (b.state.path || b.state.dir || b.state.exe), ...b.tags].filter(Boolean).join(" ").toLowerCase();
  return qs.every((w) => hay.includes(w.replace(/^#/, "")));
}

// Pinned first, each group in its saved order
function ordered(items) {
  return [...items.filter((b) => b.pinned), ...items.filter((b) => !b.pinned)];
}

// Put `ids` in that order; anything not listed keeps its place after them
function reorderList(items, ids) {
  const byId = new Map(items.map((b) => [b.id, b]));
  const picked = ids.map((id) => byId.get(id)).filter(Boolean);
  const rest = items.filter((b) => !ids.includes(b.id));
  return [...picked, ...rest];
}

// Older bookmarks were all pages or files with just a url
function upgrade(b) {
  const kind = b.kind || (browser.isFileAddress(b.url) ? "file" : "page");
  return { pinned: false, ...b, kind, key: b.key || b.url, tags: Array.isArray(b.tags) ? b.tags : [] };
}

// What tags are suggested from besides the title: a page's address, or a path
function tagSource(p) {
  if (!p.kind || p.kind === "page" || !p.state) return p.url || "";
  const where = p.state.path || p.state.dir || (p.state.args || [])[0];
  return isWinPath(where) ? desktop.fileUrl(where) : "";
}

function create(ctx, deps = {}) {
  const activeTab = deps.activeTab || browser.activeTab;
  const capture = deps.captureState || desktop.captureState;
  const openState = deps.openState || desktop.openState;
  let items = (ctx.store.read("bookmarks", { items: [] }).items || []).map(upgrade);
  const save = () => ctx.store.write("bookmarks", { items });
  const known = () => [...new Set(items.flatMap((b) => b.tags))];
  const changed = () => ctx.emit("changed", { total: items.length });

  const pageFromTab = (tab) => ({ kind: "page", url: tab.url, title: tab.title || titleFromUrl(tab.url), from: tab.browser });

  // What you were doing: the window you were last on, otherwise a link on the clipboard
  async function currentPage() {
    const st = await capture().catch(() => null);
    if (st && st.kind !== "browser") return { ...st, from: "desktop" };
    const tab = await activeTab();
    if (tab && isSavable(tab.url)) return pageFromTab(tab);
    const clip = ctx.clipboard.readText().trim();
    if (isSavable(clip)) return { kind: "page", url: clip, title: titleFromUrl(clip), from: "clipboard" };
    return null;
  }

  function saveBookmark(page) {
    if (!page) throw new Error("Nothing to save");
    const kind = page.kind && page.kind !== "page" && page.state ? page.kind : "page";
    if (!KINDS.includes(kind)) throw new Error(`Can't save a ${kind}`);
    let url = null, key, state = null, sub = null;
    if (kind === "page") {
      if (!isSavable(page.url)) throw new Error("That isn't a web address or a file");
      url = String(page.url).trim();
      key = url;
    } else {
      state = page.state;
      key = desktop.keyOf(kind, state);
      sub = page.sub ? String(page.sub).slice(0, 300) : null;
      if (kind === "file" && isWinPath(state.path)) url = desktop.fileUrl(state.path);
    }
    // A local file saved from the browser is a file too
    const savedKind = kind === "page" && browser.isFileAddress(url) ? "file" : kind;
    const title = String(page.title || "").trim().slice(0, 300) || (url ? titleFromUrl(url) : savedKind);
    const tags = normalizeTags(page.tags && page.tags.length ? page.tags : suggestTags({ title, url: tagSource({ kind, url, state }), known: known() }));
    const existing = items.find((b) => b.key === key);
    let saved;
    if (existing) {
      // Saving again refreshes it; a pinned bookmark stays where it is
      Object.assign(existing, { title, tags, sub, state, savedAt: new Date().toISOString() });
      if (!existing.pinned) items = [existing, ...items.filter((b) => b !== existing)];
      saved = existing;
    } else {
      saved = { id: crypto.randomUUID(), kind: savedKind, key, url, title, sub, state, tags, pinned: false, savedAt: new Date().toISOString() };
      // New ones go to the top of the unpinned list
      const pins = items.filter((b) => b.pinned);
      items = [...pins, saved, ...items.filter((b) => !b.pinned)];
    }
    save();
    changed();
    ctx.log.info("bookmark saved", { kind: savedKind, tags: tags.length, total: items.length });
    return { ...saved, already: !!existing };
  }

  return {
    methods: {
      // What "Save page" saves: the tab you're on, otherwise a link on the clipboard
      currentPage,
      suggest: (page) => suggestTags({ title: page?.title, url: page ? tagSource(page) : "", known: known() }),
      saveBookmark,
      // Whether what you're on is already saved, for the filled icon
      async currentSaved() {
        const st = await capture().catch(() => null);
        let key = st && st.kind !== "browser" ? st.key : null;
        if (!key) { const tab = await activeTab(); key = tab && tab.url; }
        return { filled: !!(key && items.some((b) => b.key === key)) };
      },
      // The capsule icon: save what you're on in one click
      async quickSave() {
        const page = await currentPage();
        if (!page) return { ok: false, message: "Nothing to save. Click a window first" };
        const b = saveBookmark(page);
        return { ok: true, message: b.already ? "Already saved, moved to the top" : `Saved with ${b.tags.length} tag${b.tags.length === 1 ? "" : "s"}` };
      },
      // Adds one line to your PowerShell profile so tabs report their folder
      // (core/shell-hook.ps1). Only runs when you press the button for it.
      trackShellFolders: () => (deps.installShellHook || desktop.installShellHook)(),
      setTags(id, tags) {
        const b = items.find((x) => x.id === id);
        if (!b) throw new Error("That bookmark is gone");
        b.tags = normalizeTags(tags);
        save();
        changed();
        return b;
      },
      pin(id, on) {
        const b = items.find((x) => x.id === id);
        if (!b) throw new Error("That bookmark is gone");
        b.pinned = !!on;
        // A newly pinned bookmark goes to the end of the pins, an unpinned one to the top of the rest
        items = [...items.filter((x) => x.pinned && x !== b), ...(b.pinned ? [b] : []), ...(b.pinned ? [] : [b]), ...items.filter((x) => !x.pinned && x !== b)];
        save();
        changed();
        return b;
      },
      // ids in their new order (from dragging). Pinned and unpinned stay in their own groups.
      reorder(ids) {
        if (!Array.isArray(ids)) throw new Error("reorder needs a list of ids");
        items = ordered(reorderList(items, ids.map(String)));
        save();
        changed();
        return true;
      },
      remove(id) {
        items = items.filter((b) => b.id !== id);
        save();
        changed();
        return true;
      },
      list: (query, limit) => ordered(items).filter((b) => matches(b, query)).slice(0, Math.min(Number(limit) || 100, 500)),
      open: async (id) => {
        const b = items.find((x) => x.id === id);
        if (!b) throw new Error("That bookmark is gone");
        if (b.state && b.kind !== "page") {
          const r = await openState(b.kind, b.state, ctx.external);
          if (r && r.ok === false) throw new Error(r.error || "Couldn't open that");
          return true;
        }
        // Saved files open as files; web pages open in the browser
        if (browser.isFileAddress(b.url)) return ctx.external.openPath(require("url").fileURLToPath(b.url));
        return ctx.external.open(b.url);
      },
      keywords: (text) => words(text),
    },
  };
}

module.exports = create;
module.exports.isSavable = isSavable;
module.exports.titleFromUrl = titleFromUrl;
module.exports.reorderList = reorderList;
module.exports.ordered = ordered;
