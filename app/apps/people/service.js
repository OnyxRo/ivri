// People, main process side. Contacts come from Google Contacts exports (CSV
// or vCard), from a watched folder where any new export is picked up on its
// own, or are added by hand. Everything is merged into one list and kept in
// the app's data store (userData/data/people/contacts.json). Google Contacts
// syncs in too, read only, every hour and on Sync now (gsync.js).
const fs = require("fs");
const path = require("path");
const contacts = require("./contacts");
const groups = require("./groups");
const gsync = require("./gsync");
const testmode = require("../../core/testmode");

function row(c) {
  return {
    id: c.id, name: c.name, initials: c.initials, secondary: contacts.secondary(c),
    email: c.emails[0] ? c.emails[0].value : "", phone: c.phones[0] ? c.phones[0].value : "",
  };
}

const FOLDER_KEY = "apps.people.watchFolder";

function create(ctx) {
  const load = () => ctx.store.read("contacts", { list: [], importedAt: null }).list || [];
  let list = load();
  // Files already taken from the watched folder: path -> modified time
  let seen = ctx.store.read("imports", { files: {} }).files || {};
  let watcher = null, scanTimer = null, kickTimer = null;

  function importText(text, fileName) {
    const found = contacts.parseContacts(text, fileName);
    const r = contacts.merge(list, found);
    list = r.list;
    ctx.store.write("contacts", { list, importedAt: new Date().toISOString() });
    ctx.log.info("contacts imported", { file: path.basename(fileName), found: found.length, added: r.added, updated: r.updated, total: list.length });
    ctx.emit("changed", { total: list.length });
    return { found: found.length, added: r.added, updated: r.updated, total: list.length };
  }

  function importFile(file) {
    if (!/\.(csv|vcf)$/i.test(file)) throw new Error("Choose a .csv or .vcf export");
    const stat = fs.statSync(file);
    if (stat.size > 20 * 1024 * 1024) throw new Error("That file is too big for a contacts export");
    return importText(fs.readFileSync(file, "utf8"), file);
  }

  // Import every export in the watched folder that's new or changed since last time
  function scanFolder() {
    const dir = ctx.settings.get(FOLDER_KEY);
    if (!dir || !fs.existsSync(dir)) return { files: 0, added: 0 };
    let files = 0, added = 0;
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(csv|vcf)$/i.test(name)) continue;
      const file = path.join(dir, name);
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (!stat.isFile() || seen[file] === stat.mtimeMs) continue;
      try {
        const r = importFile(file);
        files++; added += r.added;
      } catch (err) {
        ctx.log.warn("watched contacts file skipped", { file: name, error: err.message });
      }
      seen[file] = stat.mtimeMs;
    }
    ctx.store.write("imports", { files: seen });
    if (files) ctx.log.info("contacts folder scanned", { files, added });
    return { files, added };
  }

  function watch() {
    if (watcher) { try { watcher.close(); } catch {} watcher = null; }
    const dir = ctx.settings.get(FOLDER_KEY);
    if (!dir || !fs.existsSync(dir)) return;
    try {
      // A file being saved fires several events; wait a second and scan once
      watcher = fs.watch(dir, () => {
        clearTimeout(scanTimer);
        scanTimer = setTimeout(() => {
          try { scanFolder(); } catch (err) { ctx.log.warn("contacts folder scan failed", { error: err.message }); }
        }, 1000);
      });
      // Deleting or renaming the watched folder makes Windows report an error on
      // the watcher; with no listener that error would be thrown in the main process
      const w = watcher;
      w.on("error", (err) => {
        ctx.log.warn("contacts folder watch stopped", { error: err.message });
        try { w.close(); } catch {}
        if (watcher === w) watcher = null;
      });
    } catch (err) {
      ctx.log.warn("can't watch contacts folder", { error: err.message });
    }
  }

  const find = (id) => {
    const c = list.find((x) => x.id === id);
    if (!c) throw new Error("That contact is gone");
    return c;
  };

  // ---------- Google Contacts sync ----------
  // gsync state: the People API sync token, when the last sync ran, and the
  // Google contacts you deleted here (so a full pull doesn't bring them back)
  let gs = ctx.store.read("gsync", { token: "", at: null, hidden: [] });
  const saveGs = () => ctx.store.write("gsync", gs);
  const hide = (cs) => {
    const rns = cs.map((c) => c && c.google && c.google.rn).filter(Boolean);
    if (rns.length) { gs.hidden = [...new Set([...(gs.hidden || []), ...rns])]; saveGs(); }
  };
  let syncing = null;

  async function googleState() {
    let st = null;
    try { st = await ctx.call("google", "status"); } catch {}
    return {
      setup: !!(st && st.setup), signedIn: !!(st && st.signedIn), connected: !!(st && st.signedIn && st.canContacts),
      syncing: !!syncing, at: gs.at || null, linked: list.filter((c) => c.google).length,
    };
  }

  async function pull(full) {
    let token = full ? "" : gs.token || "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const persons = [];
      let page = "", next = "", expired = false;
      for (let i = 0; i < 200; i++) {
        const r = await ctx.call("google", "contactsPage", { syncToken: token, pageToken: page });
        if (r.expired) { expired = true; break; }
        persons.push(...r.connections);
        page = r.nextPageToken;
        if (!page) { next = r.nextSyncToken; break; }
      }
      // Google keeps sync tokens about a week; an old one means start over
      if (expired && token) { ctx.log.info("google contacts sync token expired, pulling everything"); token = ""; continue; }
      if (expired) throw new Error("Google turned down the contacts request. Try Sync now again");
      return { persons, next, full: !token };
    }
    throw new Error("Google Contacts sync didn't finish");
  }

  async function syncGoogle({ full = false } = {}) {
    if (syncing) return syncing;
    syncing = (async () => {
      const st = await googleState();
      if (!st.signedIn) return { skipped: "Not signed in to Google" };
      if (!st.connected) return { skipped: "Google Contacts isn't connected yet (People panel)" };
      ctx.emit("changed", { total: list.length, syncing: true });
      const got = await pull(full);
      const r = gsync.apply(list, got.persons, { full: got.full, hidden: gs.hidden || [] });
      list = r.list;
      ctx.store.write("contacts", { list, importedAt: new Date().toISOString() });
      if (r.removed) {
        folders = folders.map((g) => groups.prune(g, list));
        ctx.store.write("groups", { list: folders });
      }
      gs = { ...gs, token: got.next || "", at: new Date().toISOString() };
      saveGs();
      const out = { full: got.full, seen: got.persons.length, added: r.added, updated: r.updated, linked: r.linked, removed: r.removed, unlinked: r.unlinked, total: list.length };
      ctx.log.info("google contacts synced", out);
      return out;
    })().finally(() => { syncing = null; ctx.emit("changed", { total: list.length }); });
    return syncing;
  }

  const syncWords = (r) => {
    if (r.skipped) return r.skipped;
    const bits = [r.added && `${r.added} new`, r.linked && `${r.linked} matched`, r.updated && `${r.updated} updated`, r.removed && `${r.removed} removed`].filter(Boolean);
    return bits.length ? bits.join(", ") : "nothing changed";
  };

  if (ctx.schedule && typeof ctx.schedule.add === "function") {
    ctx.schedule.add({
      id: "google-sync",
      label: "Google Contacts sync",
      schedule: { every: 60 },
      timeoutMs: 10 * 60 * 1000,
      precheck: () => (testmode.on ? "Test mode" : null),
      run: async () => {
        let r;
        try { r = await syncGoogle(); }
        catch (err) {
          // No connection: the next hour picks it up, so it is not a failure
          if (/Couldn.t reach Google|^fetch failed$/i.test(err.message)) return { skipped: "Couldn't reach Google" };
          throw err;
        }
        return r.skipped ? { skipped: r.skipped } : { message: syncWords(r) };
      },
    });
  }

  // ---------- Folders ----------
  let folders = ctx.store.read("groups", { list: [] }).list || [];
  const saveFolders = () => { ctx.store.write("groups", { list: folders }); ctx.emit("changed", { total: list.length }); };
  const folderById = (id) => {
    const g = folders.find((x) => x.id === id);
    if (!g) throw new Error("That folder is gone");
    return g;
  };
  const putFolder = (g) => { folders = folders.map((x) => (x.id === g.id ? g : x)); saveFolders(); return g; };
  const folderView = (g) => ({ id: g.id, name: g.name, count: groups.members(g, list).length, rules: g.rules.map((r, i) => ({ i, ...r, text: groups.describeRule(r) })) });

  // The people a list shows: everyone, a folder's members, or (when adding
  // to a folder) everyone who isn't in it yet
  function pool(folderId, mode) {
    if (!folderId) return list;
    const g = folderById(folderId);
    return mode === "others" ? list.filter((c) => !groups.isMember(g, c)) : groups.members(g, list);
  }

  return {
    start() {
      scanFolder(); watch();
      if (testmode.on) return;
      // Signing in with the contacts permission (Connect Google Contacts) syncs right away
      let was = null;
      ctx.on("google:changed", async () => {
        const st = await googleState();
        if (st.connected && was === false) syncGoogle().catch((err) => ctx.log.warn("google contacts sync failed", { error: err.message }));
        was = st.connected;
        ctx.emit("changed", { total: list.length });
      });
      googleState().then((st) => { was = st.connected; }).catch(() => {});
      // Never synced: the first pull shouldn't wait for the hourly job
      if (!gs.at) kickTimer = setTimeout(() => syncGoogle().catch((err) => ctx.log.warn("google contacts sync failed", { error: err.message })), 30 * 1000);
    },
    stop() { clearTimeout(scanTimer); clearTimeout(kickTimer); if (watcher) try { watcher.close(); } catch {} },
    methods: {
      count: () => list.length,
      // Google Contacts: is it connected, when it last synced
      googleStatus: googleState,
      // Sign in to Google again in Chrome, asking for the contacts permission too
      connectGoogle: () => ctx.call("google", "signIn"),
      async syncNow() {
        if (testmode.on) return { skipped: "Google sync is off in test mode", text: "Google sync is off in test mode" };
        const r = await syncGoogle();
        return { ...r, text: syncWords(r) };
      },
      // Add one person by hand. Merges into an existing contact with the same email.
      addContact({ name, email, phone, org, title } = {}) {
        const n = String(name || "").trim();
        if (!n) throw new Error("A name is needed");
        const e = String(email || "").trim(), ph = String(phone || "").trim();
        if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error("That email doesn't look right");
        const c = contacts.makeContact({
          name: n,
          emails: e ? [{ value: e, type: "" }] : [],
          phones: ph ? [{ value: ph, type: "" }] : [],
          org: String(org || "").trim(), title: String(title || "").trim(), source: "added",
        });
        const r = contacts.merge(list, [c]);
        list = r.list;
        ctx.store.write("contacts", { list, importedAt: new Date().toISOString() });
        ctx.emit("changed", { total: list.length });
        ctx.log.info("contact added", { merged: !r.added, total: list.length });
        return { added: r.added, id: c.id };
      },
      // Everything about one person, for the edit form
      get(id) {
        const c = find(id);
        return { id: c.id, name: c.name, emails: c.emails.map((e) => e.value), phones: c.phones.map((p) => p.value), org: c.org || "", title: c.title || "" };
      },
      // Change a person's name, emails, phones, company and title. An email
      // that another contact already has pulls that contact in (its other
      // emails, phones and folders too), so the two become one.
      updateContact(id, fields = {}) {
        const c = find(id);
        const before = list;
        const r = contacts.edit(c, list, fields);
        list = r.list;
        ctx.store.write("contacts", { list, importedAt: new Date().toISOString() });
        if (r.absorbed.length) {
          // A Google contact folded into another one isn't brought back as its own
          hide(before.filter((x) => r.absorbed.includes(x.id) && x.google && (!c.google || x.google.rn !== c.google.rn)));
          folders = folders.map((g) => groups.prune({
            ...g,
            include: [...new Set(g.include.map((x) => (r.absorbed.includes(x) ? c.id : x)))],
            exclude: g.exclude.filter((x) => !r.absorbed.includes(x)),
          }, list));
          ctx.store.write("groups", { list: folders });
        }
        ctx.emit("changed", { total: list.length });
        ctx.log.info("contact edited", { merged: r.absorbed.length });
        return { ok: true, merged: r.absorbed.length, contact: row(r.contact) };
      },
      remove(id) {
        hide([list.find((c) => c.id === id)]);
        list = list.filter((c) => c.id !== id);
        ctx.store.write("contacts", { list, importedAt: new Date().toISOString() });
        folders = folders.map((g) => groups.prune(g, list));
        ctx.store.write("groups", { list: folders });
        ctx.emit("changed", { total: list.length });
        return true;
      },
      // Pick a folder to watch; anything already in it is imported now
      async pickFolder() {
        const dirs = await ctx.dialog.open({ title: "Folder for contacts exports", properties: ["openDirectory"] });
        if (!dirs.length) return null;
        ctx.settings.set(FOLDER_KEY, dirs[0]);
        seen = {};
        const r = scanFolder();
        watch();
        return { folder: dirs[0], ...r };
      },
      stopWatching() {
        ctx.settings.set(FOLDER_KEY, "");
        if (watcher) { try { watcher.close(); } catch {} watcher = null; }
        return true;
      },
      folder: () => ctx.settings.get(FOLDER_KEY) || "",
      search: (query, limit, folderId, mode) => contacts.search(pool(folderId, mode), String(query || ""), Math.min(Number(limit) || 50, 200)).map(row),
      // How many people a search matches in total (the list itself stops at 60)
      matchCount: (query, folderId, mode) => {
        const from = pool(folderId, mode);
        return String(query || "").trim() ? contacts.search(from, String(query), from.length).length : from.length;
      },
      folders: () => folders.map(folderView),
      // Everyone's company, title, emails and folder names, read only
      network: () => list.map((c) => ({
        id: c.id, name: c.name, org: c.org || "", title: c.title || "", emails: c.emails.map((e) => e.value),
        folders: folders.filter((g) => groups.isMember(g, c)).map((g) => g.name),
      })),
      // Open the People panel on one person (main.js hears "people:show")
      show(id) {
        const c = find(id);
        ctx.emit("show", { id: c.id });
        return true;
      },
      createFolder(name) {
        const g = groups.makeGroup(name, folders);
        folders = [...folders, g];
        saveFolders();
        ctx.log.info("people folder created", { total: folders.length });
        return folderView(g);
      },
      renameFolder(id, name) {
        const g = folderById(id);
        const n = groups.makeGroup(name, folders.filter((x) => x.id !== id)).name;
        return folderView(putFolder({ ...g, name: n }));
      },
      deleteFolder(id) {
        folderById(id);
        folders = folders.filter((x) => x.id !== id);
        saveFolders();
        return true;
      },
      addRule(id, kind, value) {
        const g = folderById(id);
        const r = groups.makeRule(kind, value);
        if (g.rules.some((x) => x.kind === r.kind && x.value === r.value)) throw new Error("That rule is already here");
        const next = putFolder({ ...g, rules: [...g.rules, r] });
        return folderView(next);
      },
      removeRule(id, index) {
        const g = folderById(id);
        return folderView(putFolder({ ...g, rules: g.rules.filter((_r, i) => i !== Number(index)) }));
      },
      addToFolder(id, contactIds) {
        let g = folderById(id);
        for (const cid of [].concat(contactIds)) g = groups.add(g, find(cid));
        return folderView(putFolder(g));
      },
      removeFromFolder(id, contactIds) {
        let g = folderById(id);
        for (const cid of [].concat(contactIds)) g = groups.remove(g, find(cid));
        return folderView(putFolder(g));
      },
      async pickAndImport() {
        const files = await ctx.dialog.open({
          title: "Import contacts",
          properties: ["openFile", "multiSelections"],
          filters: [{ name: "Contacts export", extensions: ["csv", "vcf"] }],
        });
        if (!files.length) return null;
        const totals = { found: 0, added: 0, updated: 0, total: list.length };
        for (const f of files) {
          const r = importFile(f);
          totals.found += r.found; totals.added += r.added; totals.updated += r.updated; totals.total = r.total;
        }
        return totals;
      },
      importFile,
      // Save as a plain spreadsheet (.csv, opens in Excel), with a Folders column.
      // With a search, only the matches are saved and the term goes in the name.
      // Inside a folder, only its members, and the folder name goes in the file name too.
      async exportContacts(query, folderId) {
        if (!list.length) throw new Error("No one to export yet");
        const q = String(query || "").trim();
        const from = pool(folderId, "members");
        const picked = q ? contacts.search(from, q, from.length) : from;
        if (!picked.length) throw new Error(q ? `No one matches "${q}"` : "No one in this folder yet");
        const stamp = new Date().toISOString().slice(0, 10);
        const label = [folderId ? folderById(folderId).name : "", q].filter(Boolean).join(" ");
        const file = await ctx.dialog.save({
          title: "Export contacts",
          defaultPath: contacts.exportName(stamp, label) + ".csv",
          filters: [{ name: "Spreadsheet (CSV)", extensions: ["csv"] }],
        });
        if (!file) return null;
        const out = /\.csv$/i.test(file) ? file : file + ".csv";
        const inFolders = (c) => folders.filter((g) => groups.isMember(g, c)).map((g) => g.name);
        fs.writeFileSync(out, contacts.toSheet(picked, inFolders), "utf8");
        ctx.log.info("contacts exported", { total: picked.length, searched: !!q, folder: !!folderId });
        return { file: out, total: picked.length };
      },
      async email(id) {
        const c = find(id);
        if (!c.emails[0]) throw new Error("No email for this person");
        // Gmail inside Ivri unless Settings says the Windows mail app
        let gmail = true;
        try { gmail = (await ctx.call("google", "emailWith")) !== "default"; } catch { gmail = false; }
        if (gmail) await ctx.call("google", "compose", c.emails[0].value);
        else await ctx.external.open(contacts.mailHref(c.emails[0].value));
        return true;
      },
      async call(id) {
        const c = find(id);
        if (!c.phones[0]) throw new Error("No phone number for this person");
        await ctx.external.open(contacts.telHref(c.phones[0].value));
        return true;
      },
      // Removes everyone; the next Google sync pulls your Google contacts in fresh
      clear() {
        list = [];
        gs = { token: "", at: null, hidden: [] };
        saveGs();
        ctx.store.write("contacts", { list, importedAt: null });
        folders = folders.map((g) => groups.prune(g, list));
        ctx.store.write("groups", { list: folders });
        ctx.emit("changed", { total: 0 });
        return true;
      },
    },
  };
}

module.exports = create;
