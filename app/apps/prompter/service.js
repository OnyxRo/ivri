// Teleprompter: saved scripts, opening .txt/.md/.docx files, and the reading
// view's settings. The reading view itself lives in the overlay window, which
// is kept out of screen capture, so it never shows in a screen share.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const lib = require("./lib");

const MAX_BYTES = 20 * 1024 * 1024;

function create(ctx) {
  const read = () => ctx.store.read("scripts", { list: [] }).list;
  const write = (list) => ctx.store.write("scripts", { list });
  const summary = (s) => ({ id: s.id, title: s.title, words: lib.wordCount(s.text), updated: s.updated });
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // Text from a file on disk, by extension
  function readFile(file) {
    const kind = lib.kindOf(file);
    if (!kind) throw new Error("Open a .txt, .md or .docx file");
    const st = fs.statSync(file);
    if (st.size > MAX_BYTES) throw new Error("That file is too big for a script");
    const buf = fs.readFileSync(file);
    const text = kind === "docx" ? lib.textFromDocx(buf, zlib)
      : kind === "md" ? lib.textFromMarkdown(buf.toString("utf8").replace(/^﻿/, ""))
      : buf.toString("utf8").replace(/^﻿/, "");
    return { title: path.basename(file).replace(/\.[^.]+$/, ""), text, file: path.basename(file) };
  }

  return {
    methods: {
      list: () => read().sort((a, b) => b.updated - a.updated).map(summary),
      get(id) {
        const s = read().find((x) => x.id === id);
        if (!s) throw new Error("That script is gone");
        return s;
      },
      // { id?, title?, text } -> the saved script's summary
      save({ id, title, text } = {}) {
        text = String(text || "").replace(/\r\n?/g, "\n");
        if (!text.trim()) throw new Error("Nothing to save yet");
        const list = read();
        const t = String(title || "").trim().slice(0, 120) || lib.titleFrom(text);
        let s = id && list.find((x) => x.id === id);
        if (s) Object.assign(s, { title: t, text, updated: Date.now() });
        else { s = { id: newId(), title: t, text, created: Date.now(), updated: Date.now() }; list.push(s); }
        write(list);
        ctx.emit("changed", {});
        return summary(s);
      },
      remove(id) {
        write(read().filter((x) => x.id !== id));
        ctx.emit("changed", {});
        return true;
      },
      // File picker, then the file's text (not saved until you save it)
      async openFile() {
        const files = await ctx.dialog.open({ title: "Open a script", properties: ["openFile"],
          filters: [{ name: "Scripts", extensions: ["txt", "md", "markdown", "docx"] }] });
        if (!files.length) return null;
        return readFile(files[0]);
      },
      readFile,
      prefs: () => lib.cleanPrefs(ctx.store.read("prefs", {})),
      setPrefs(patch = {}) {
        const p = lib.cleanPrefs({ ...ctx.store.read("prefs", {}), ...patch });
        ctx.store.write("prefs", p);
        return p;
      },
    },
  };
}

module.exports = create;
