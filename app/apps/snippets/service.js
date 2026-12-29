// Snippets: type /word in any app and Espanso pastes the saved text in its
// place. Ivri keeps the snippets in its own store and writes them to one
// file it owns, match\ivri.yml in Espanso's config folder. Espanso notices
// the file change and reloads by itself. Ivri never starts or installs
// Espanso and never touches the user's other Espanso files.
const fs = require("fs");
const path = require("path");
const L = require("./lib");

const INSTALL_URL = "https://espanso.org/install/";
const FILE = "ivri.yml";

function create(ctx, deps = {}) {
  const env = deps.env || process.env;

  let state = ctx.store.read("snippets", null);
  if (!state || !Array.isArray(state.items)) {
    state = { items: L.seeds() };
    ctx.store.write("snippets", state);
  }
  let lastRemoved = null;
  let written = { ok: false, file: "", error: null, at: 0 };
  let timer = null;

  // Espanso's config folder: the setting, else %APPDATA%\espanso.
  // IVRI_ESPANSO_DIR is for tests, so they never write the real one.
  function configDir() {
    const set = String(ctx.settings.get("snippets.espansoDir") || "").trim();
    if (set) return set;
    if (env.IVRI_ESPANSO_DIR) return env.IVRI_ESPANSO_DIR;
    return env.APPDATA ? path.join(env.APPDATA, "espanso") : "";
  }

  const isDir = (p) => { try { return !!p && fs.statSync(p).isDirectory(); } catch { return false; } };
  const isFile = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };

  // Looks for Espanso without running it
  function findExe() {
    const local = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "Programs", "Espanso") : "";
    for (const name of ["espansod.exe", "espanso.exe", "espanso.cmd"]) {
      if (local && isFile(path.join(local, name))) return path.join(local, name);
    }
    const dirs = String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
    for (const d of dirs) {
      for (const name of ["espanso.exe", "espanso.cmd", "espanso"]) {
        if (isFile(path.join(d, name))) return path.join(d, name);
      }
    }
    return "";
  }

  // Write ivri.yml when the config folder exists. The match folder is made
  // only inside an existing config folder. Unchanged content isn't rewritten.
  function sync() {
    const dir = configDir();
    if (!isDir(dir)) {
      written = { ok: false, file: "", error: null, at: Date.now() };
      return written;
    }
    const file = path.join(dir, "match", FILE);
    try {
      const yaml = L.toYaml(state.items);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let old = null;
      try { old = fs.readFileSync(file, "utf8"); } catch {}
      if (old !== yaml) {
        const tmp = file + ".tmp";
        fs.writeFileSync(tmp, yaml, "utf8");
        fs.renameSync(tmp, file);
        ctx.log.info("wrote espanso snippets", { file, count: state.items.length });
      }
      written = { ok: true, file, error: null, at: Date.now() };
    } catch (err) {
      written = { ok: false, file, error: err.message, at: Date.now() };
      ctx.log.warn("could not write espanso snippets", { file, error: err.message });
    }
    return written;
  }

  function status() {
    const dir = configDir();
    const configExists = isDir(dir);
    const exe = findExe();
    return { installed: !!exe || configExists, exe, configDir: dir, configExists, file: written.file, written: written.ok, error: written.error };
  }

  function save(reason) {
    ctx.store.write("snippets", state);
    sync();
    ctx.emit("changed", { reason, count: state.items.length });
  }

  const find = (id) => {
    const s = state.items.find((x) => x.id === id);
    if (!s) throw new Error("That snippet is already gone");
    return s;
  };

  const api = {
    list() {
      // Espanso may have been installed since the last write
      if (!written.ok || !isFile(written.file)) sync();
      return { items: state.items, status: status() };
    },
    status,
    // Add when there's no id, otherwise edit
    save(input) {
      const { id, trigger, text } = input && typeof input === "object" ? input : {};
      const t = L.cleanTrigger(trigger);
      const body = L.cleanText(text);
      L.checkUnique(state.items, t, id);
      if (id) {
        const s = find(id);
        s.trigger = t;
        // A variable the text no longer uses is dropped
        if (s.vars) s.vars = s.vars.filter((v) => body.includes(`{{${v.name}}}`));
        if (s.vars && !s.vars.length) delete s.vars;
        s.text = body;
        save("edit");
        return s;
      }
      const s = L.newSnippet(t, body);
      state.items.unshift(s);
      save("add");
      return s;
    },
    remove(id) {
      const i = state.items.findIndex((x) => x.id === id);
      if (i < 0) throw new Error("That snippet is already gone");
      lastRemoved = { item: state.items[i], at: i };
      state.items.splice(i, 1);
      save("remove");
      return { ok: true };
    },
    undo() {
      const r = lastRemoved;
      lastRemoved = null;
      if (!r) return false;
      L.checkUnique(state.items, r.item.trigger, r.item.id);
      state.items.splice(Math.min(r.at, state.items.length), 0, r.item);
      save("undo");
      return true;
    },
    openInstall() { return ctx.external.open(INSTALL_URL); },
  };

  return {
    start() {
      sync();
      // Pick up an Espanso installed while Ivri is running
      timer = setInterval(() => { if (!written.ok) sync(); }, 2 * 60 * 1000);
      timer.unref?.();
    },
    stop() { clearInterval(timer); },
    methods: api,
  };
}

module.exports = create;
module.exports.INSTALL_URL = INSTALL_URL;
