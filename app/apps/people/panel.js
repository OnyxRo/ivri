// People panel: search everyone, add a person by hand, import exports, or
// watch a folder on disk so any CSV or vCard export dropped in it is added
// on its own. Folders along the top group people: added by hand, or pulled
// in by rules (email ends with, company has) as contacts arrive.
// Google Contacts syncs in on its own once connected (Sync now in the footer).
// Rows show initials, name and one detail line; actions appear on hover.
(() => {
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const dirName = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || p;

window.IvriApps.define("people", {
  mount(body, ctx) {
    body.classList.add("people");
    let query = "", seq = 0, adding = false, watchDir = "";
    let folders = [], current = null, mode = "members", naming = null; // naming: "new" or a folder id
    let gstate = null; // Google Contacts: { setup, signedIn, connected, syncing, at, linked }

    body.innerHTML = `
      <div class="people-top">
        <label class="field"><i class="ph-light ph-magnifying-glass"></i><input class="people-search" placeholder="Search people" spellcheck="false"></label>
        <button class="ibtn add-person" aria-label="Add a contact" title="Add a contact"><i class="ph-light ph-user-plus"></i></button>
      </div>
      <div class="folders" role="tablist" aria-label="Folders"></div>
      <div class="folder-bar" hidden></div>
      <form class="rule-form" hidden autocomplete="off">
        <select name="kind"><option value="emailEnds">Email ends with</option><option value="orgHas">Company has</option></select>
        <input name="value" placeholder="example.com" spellcheck="false" required>
        <div class="add-acts"><button type="button" class="link" data-cancel>Cancel</button><button type="submit" class="outline-btn">Add rule</button></div>
      </form>
      <form class="add-form" hidden autocomplete="off">
        <input name="name" placeholder="Name" spellcheck="false" required>
        <input name="email" placeholder="Email" spellcheck="false">
        <input name="phone" placeholder="Phone" spellcheck="false">
        <input name="org" placeholder="Company or office" spellcheck="false">
        <div class="add-acts"><button type="button" class="link" data-cancel>Cancel</button><button type="submit" class="outline-btn">Add</button></div>
      </form>
      <div class="gconnect" hidden></div>
      <div class="note people-note" aria-live="polite"></div>
      <div class="list"></div>`;
    const input = body.querySelector(".people-search");
    const listEl = body.querySelector(".list");
    const note = body.querySelector(".people-note");
    const form = body.querySelector(".add-form");
    const ruleForm = body.querySelector(".rule-form");
    const strip = body.querySelector(".folders");
    const bar = body.querySelector(".folder-bar");
    const gbox = body.querySelector(".gconnect");
    const folder = () => folders.find((f) => f.id === current) || null;

    function say(text) {
      note.textContent = text;
      note.classList.add("on");
      clearTimeout(note._t);
      note._t = setTimeout(() => note.classList.remove("on"), 2600);
    }
    const tryCall = async (...args) => { try { return await ctx.call(...args); } catch (err) { say(err.message); return null; } };

    // ---------- Folder strip and bar ----------
    function nameInput(value) {
      return `<form class="folder-name"><input value="${esc(value)}" placeholder="Folder name" spellcheck="false" maxlength="60" aria-label="Folder name"></form>`;
    }

    function renderFolders() {
      if (current && !folder()) { current = null; mode = "members"; }
      const chip = (id, label, count) => {
        if (naming && naming === id) return nameInput(label);
        return `<button class="fchip${current === id ? " on" : ""}" role="tab" aria-selected="${current === id}" data-folder="${esc(id || "")}">${esc(label)}${count != null ? `<span>${count.toLocaleString()}</span>` : ""}</button>`;
      };
      strip.innerHTML = chip(null, "All")
        + folders.map((f) => chip(f.id, f.name, f.count)).join("")
        + (naming === "new" ? nameInput("") : `<button class="ibtn new-folder" aria-label="New folder" title="New folder"><i class="ph-light ph-folder-simple-plus"></i></button>`);
      const nf = strip.querySelector(".folder-name");
      if (nf) {
        const inp = nf.querySelector("input");
        inp.focus(); inp.select();
        nf.onsubmit = async (e) => { e.preventDefault(); await saveName(inp.value); };
        inp.onkeydown = (e) => { if (e.key === "Escape") { e.stopPropagation(); naming = null; renderFolders(); } };
        inp.onblur = () => setTimeout(() => { if (naming && strip.contains(nf)) { naming = null; renderFolders(); } }, 150);
      }
      renderBar();
    }

    async function saveName(value) {
      if (!value.trim()) { naming = null; renderFolders(); return; }
      const r = naming === "new" ? await tryCall("createFolder", value) : await tryCall("renameFolder", naming, value);
      if (!r) return;
      const wasNew = naming === "new";
      naming = null;
      current = r.id; mode = "members";
      await loadFolders();
      if (wasNew) { say(`Made ${r.name}. Add a rule or add people`); showRuleForm(true); }
      render();
    }

    function renderBar() {
      const f = folder();
      bar.hidden = !f;
      if (!f) { showRuleForm(false); return; }
      const rules = f.rules.map((r) => `<button class="chip rule" data-rule="${r.i}" title="Remove this rule">${esc(r.text)}</button>`).join("");
      bar.innerHTML = `
        ${rules ? `<div class="rules">${rules}</div>` : ""}
        <div class="bar-acts">
          <button class="link${mode === "others" ? " is-on" : ""}" data-adding>${mode === "others" ? "Done adding" : "Add people"}</button>
          <button class="link" data-rule-new>Rule</button>
          <button class="link" data-rename>Rename</button>
          <button class="link" data-delete>Delete</button>
        </div>`;
    }

    strip.addEventListener("click", (e) => {
      if (e.target.closest(".new-folder")) { naming = "new"; renderFolders(); return; }
      const b = e.target.closest(".fchip");
      if (!b) return;
      current = b.dataset.folder || null; mode = "members";
      showRuleForm(false);
      renderFolders(); render();
    });
    strip.addEventListener("dblclick", (e) => {
      const b = e.target.closest(".fchip");
      if (b && b.dataset.folder) { naming = b.dataset.folder; renderFolders(); }
    });

    bar.addEventListener("click", async (e) => {
      const f = folder();
      if (!f) return;
      const rule = e.target.closest("[data-rule]");
      if (rule) { if (await tryCall("removeRule", f.id, Number(rule.dataset.rule))) { await loadFolders(); render(); } return; }
      if (e.target.closest("[data-adding]")) { mode = mode === "others" ? "members" : "others"; renderBar(); render(); input.focus(); return; }
      if (e.target.closest("[data-rule-new]")) { showRuleForm(ruleForm.hidden); return; }
      if (e.target.closest("[data-rename]")) { naming = f.id; renderFolders(); return; }
      const del = e.target.closest("[data-delete]");
      if (del) {
        // Two clicks, no pop-up: the first one asks
        if (!del.dataset.sure) { del.dataset.sure = "1"; del.textContent = "Delete folder?"; setTimeout(() => { if (del.isConnected) { delete del.dataset.sure; del.textContent = "Delete"; } }, 3000); return; }
        if (await tryCall("deleteFolder", f.id)) { say(`Deleted ${f.name}. The people are still here`); current = null; mode = "members"; await loadFolders(); render(); }
      }
    });

    function showRuleForm(on) {
      ruleForm.hidden = !on;
      if (on) { ruleForm.reset(); ruleForm.value.focus(); }
    }
    ruleForm.kind.onchange = () => { ruleForm.value.placeholder = ruleForm.kind.value === "emailEnds" ? "example.com" : "Example Company"; };
    ruleForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = folder();
      if (!f) return;
      const before = f.count;
      const r = await tryCall("addRule", f.id, ruleForm.kind.value, ruleForm.value.value);
      if (!r) return;
      const gained = r.count - before;
      say(gained > 0 ? `${gained} ${gained === 1 ? "person" : "people"} joined ${r.name}` : "Rule added. New contacts that match will join");
      showRuleForm(false);
      await loadFolders(); render();
    });
    ruleForm.querySelector("[data-cancel]").onclick = () => showRuleForm(false);
    ruleForm.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); showRuleForm(false); } });

    async function loadFolders() {
      folders = (await ctx.call("folders").catch(() => [])) || [];
      renderFolders();
    }

    // ---------- List ----------
    function rowHTML(r) {
      const f = folder();
      const acts = [
        `<button class="ibtn" data-edit aria-label="Edit ${esc(r.name)}" title="Edit"><i class="ph-light ph-pencil-simple"></i></button>`,
        r.email ? `<button class="ibtn" data-email aria-label="Email ${esc(r.name)}" title="${esc(r.email)}"><i class="ph-light ph-envelope-simple"></i></button>` : "",
        r.phone ? `<button class="ibtn" data-call aria-label="Call ${esc(r.name)}" title="${esc(r.phone)}"><i class="ph-light ph-phone"></i></button>` : "",
        f && mode === "members" ? `<button class="ibtn" data-out aria-label="Take ${esc(r.name)} out of ${esc(f.name)}" title="Take out of ${esc(f.name)}"><i class="ph-light ph-minus-circle"></i></button>` : "",
      ].join("");
      const adder = f && mode === "others";
      const lead = adder ? `<button class="ibtn add-in" data-in aria-label="Add ${esc(r.name)} to ${esc(f.name)}" title="Add to ${esc(f.name)}"><i class="ph-light ph-plus-circle"></i></button>` : "";
      return `<div class="row${adder ? " adder" : ""}" data-id="${esc(r.id)}"><div class="avatar">${esc(r.initials)}</div><div class="txt"><div class="nm">${esc(r.name)}</div><div class="sc">${esc(r.secondary)}</div></div><div class="acts">${adder ? "" : acts}</div>${lead}</div>`;
    }

    async function render() {
      const mine = ++seq;
      const f = folder();
      const fid = f ? f.id : null;
      const [count, rows, shown] = await Promise.all([
        ctx.call("count"),
        ctx.call("search", query, 60, fid, mode).catch(() => []),
        ctx.call("matchCount", query, fid, mode).catch(() => null),
      ]);
      if (mine !== seq) return; // a newer search already answered
      // The number follows the search: everyone (or the folder) with an empty box, matches while typing
      // While adding to a folder the list is everyone else, so the title keeps the folder's own size
      const n = shown == null || (f && mode === "others") ? (f ? f.count : count) : shown;
      if (f) ctx.setTitle(`${f.name} (${n.toLocaleString()})`);
      else ctx.setTitle(count ? `People (${n.toLocaleString()})` : "People");
      if (!count) {
        listEl.innerHTML = `<button class="drop" data-import><div><i class="ph-light ph-address-book"></i>Import your contacts<span>Google Contacts exports, CSV or vCard. Or add someone with the plus.</span></div></button>`;
        listEl.querySelector("[data-import]").onclick = importNow;
        return;
      }
      if (rows.length) { listEl.innerHTML = rows.map(rowHTML).join(""); return; }
      if (query) listEl.innerHTML = `<p class="empty">No one matches "${esc(query)}"</p>`;
      else if (f && mode === "others") listEl.innerHTML = `<p class="empty">Everyone is already in ${esc(f.name)}</p>`;
      else if (f) listEl.innerHTML = `<p class="empty">No one in ${esc(f.name)} yet. Add people or a rule</p>`;
      else listEl.innerHTML = "";
    }

    async function withDialog(fn) {
      ctx.beforeDialog();
      try { return await fn(); }
      catch (err) { say(err.message); return null; }
      finally { ctx.afterDialog(); }
    }

    async function importNow() {
      const r = await withDialog(() => ctx.call("pickAndImport"));
      if (!r) return;
      say(r.added ? `Added ${r.added} ${r.added === 1 ? "person" : "people"}` : "Everyone was already here");
      render();
      input.focus();
    }

    async function exportNow() {
      const f = folder();
      const r = await withDialog(() => ctx.call("exportContacts", query, f ? f.id : null));
      if (!r) return;
      say(`Exported ${r.total.toLocaleString()} ${r.total === 1 ? "person" : "people"} to a spreadsheet`);
    }

    async function pickWatch() {
      const r = await withDialog(() => ctx.call("pickFolder"));
      if (!r) return;
      watchDir = r.folder;
      say(r.added ? `Watching ${dirName(watchDir)}, added ${r.added}` : `Watching ${dirName(watchDir)}`);
      renderFooter();
      render();
    }

    function showForm(on) {
      adding = on;
      form.hidden = !on;
      body.querySelector(".add-person").classList.toggle("is-on", on);
      if (on) { form.reset(); if (query) form.name.value = query; form.name.focus(); }
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const r = await ctx.call("addContact", { name: form.name.value, email: form.email.value, phone: form.phone.value, org: form.org.value });
        const f = folder();
        // Added while a folder is open: they go in that folder too
        if (f) await ctx.call("addToFolder", f.id, r.id);
        say(r.added ? `Added ${form.name.value.trim()}${f ? ` to ${f.name}` : ""}` : "Added to someone already here");
        showForm(false);
        input.value = ""; query = "";
        await loadFolders(); render();
      } catch (err) { say(err.message); }
    });
    form.querySelector("[data-cancel]").onclick = () => showForm(false);
    form.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); showForm(false); } });
    body.querySelector(".add-person").onclick = () => showForm(!adding);

    // ---------- Edit a contact (pencil, or click the name) ----------
    function closeEdit() { const ef = listEl.querySelector(".edit-form"); if (ef) ef.remove(); listEl.querySelectorAll(".row.editing").forEach((x) => x.classList.remove("editing")); }
    async function openEdit(row) {
      const was = row.classList.contains("editing");
      closeEdit();
      if (was) return;
      const c = await tryCall("get", row.dataset.id);
      if (!c) return;
      row.classList.add("editing");
      const line = (kind, v) => `<div class="multi"><input name="${kind}" value="${esc(v)}" placeholder="${kind === "email" ? "Email" : "Phone"}" spellcheck="false"><button type="button" class="ibtn" data-drop aria-label="Remove" title="Remove"><i class="ph-light ph-x"></i></button></div>`;
      const ef = document.createElement("form");
      ef.className = "add-form edit-form";
      ef.autocomplete = "off";
      ef.innerHTML = `
        <input name="name" value="${esc(c.name)}" placeholder="Name" spellcheck="false" required>
        <div class="emails">${(c.emails.length ? c.emails : [""]).map((v) => line("email", v)).join("")}</div>
        <button type="button" class="link" data-more="email"><i class="ph-light ph-plus"></i> Email</button>
        <div class="phones">${(c.phones.length ? c.phones : [""]).map((v) => line("phone", v)).join("")}</div>
        <button type="button" class="link" data-more="phone"><i class="ph-light ph-plus"></i> Phone</button>
        <input name="org" value="${esc(c.org)}" placeholder="Company or office" spellcheck="false">
        <input name="title" value="${esc(c.title)}" placeholder="Job title" spellcheck="false">
        <div class="add-acts"><button type="button" class="link danger" data-del>Delete</button><span class="grow"></span><button type="button" class="link" data-cancel>Cancel</button><button type="submit" class="outline-btn">Save</button></div>`;
      row.after(ef);
      ef.elements.name.focus(); ef.elements.name.select();
      ef.addEventListener("click", async (ev) => {
        const more = ev.target.closest("[data-more]");
        if (more) { const box = ef.querySelector(more.dataset.more === "email" ? ".emails" : ".phones"); box.insertAdjacentHTML("beforeend", line(more.dataset.more, "")); box.lastElementChild.querySelector("input").focus(); return; }
        const drop = ev.target.closest("[data-drop]");
        if (drop) { drop.parentElement.remove(); return; }
        if (ev.target.closest("[data-cancel]")) { closeEdit(); return; }
        const del = ev.target.closest("[data-del]");
        if (del) {
          if (!del.dataset.sure) { del.dataset.sure = "1"; del.textContent = "Delete this person?"; setTimeout(() => { if (del.isConnected) { delete del.dataset.sure; del.textContent = "Delete"; } }, 3000); return; }
          if (await tryCall("remove", c.id)) { say(`Deleted ${c.name}`); closeEdit(); await loadFolders(); render(); }
        }
      });
      ef.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); closeEdit(); } });
      ef.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const vals = (n) => [...ef.querySelectorAll(`input[name="${n}"]`)].map((i) => i.value);
        const r = await tryCall("updateContact", c.id, { name: ef.elements.name.value, emails: vals("email"), phones: vals("phone"), org: ef.elements.org.value, title: ef.elements.title.value });
        if (!r) return;
        say(r.merged ? `Saved ${r.contact.name}, merged with ${r.merged} other ${r.merged === 1 ? "contact" : "contacts"} that had that email` : `Saved ${r.contact.name}`);
        closeEdit();
        await loadFolders(); render();
      });
    }

    listEl.addEventListener("click", async (e) => {
      if (e.target.closest(".edit-form")) return;
      const row = e.target.closest(".row");
      if (!row) return;
      const f = folder();
      try {
        if (e.target.closest("[data-edit]")) openEdit(row);
        else if (e.target.closest("[data-email]")) await ctx.call("email", row.dataset.id);
        else if (e.target.closest("[data-call]")) await ctx.call("call", row.dataset.id);
        else if (f && e.target.closest("[data-out]")) {
          await ctx.call("removeFromFolder", f.id, row.dataset.id);
          say(`Took ${row.querySelector(".nm").textContent} out of ${f.name}`);
          await loadFolders(); render();
        } else if (f && mode === "others") {
          // Anywhere on the row adds them
          await ctx.call("addToFolder", f.id, row.dataset.id);
          say(`Added ${row.querySelector(".nm").textContent} to ${f.name}`);
          await loadFolders(); render();
        } else openEdit(row);
      } catch (err) { say(err.message); }
    });

    input.addEventListener("input", () => { query = input.value; render(); });

    // ---------- Google Contacts ----------
    const ago = (iso) => {
      if (!iso) return "never";
      const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
      return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString();
    };
    async function loadGoogle() {
      gstate = await ctx.call("googleStatus").catch(() => null);
      // Only once Google sign-in is set up in Settings; until then nothing changes here
      const offer = !!(gstate && gstate.setup && !gstate.connected);
      gbox.hidden = !offer;
      gbox.innerHTML = offer ? `<button class="outline-btn" data-gconnect title="Opens Google in Chrome to allow read-only access to your contacts">Connect Google Contacts</button><span>Your Google contacts sync in every hour. Read only.</span>` : "";
      renderFooter();
    }
    gbox.addEventListener("click", async (e) => {
      if (!e.target.closest("[data-gconnect]")) return;
      if (await tryCall("connectGoogle")) say("Allow access in the Chrome tab, then come back");
    });
    async function syncNow() {
      if (gstate && gstate.syncing) return;
      if (gstate) gstate.syncing = true;
      renderFooter();
      const r = await tryCall("syncNow");
      if (r) say(r.skipped ? r.text : `Google Contacts: ${r.text}`);
      await loadGoogle();
    }

    function renderFooter() {
      const watch = watchDir
        ? `<button class="link" data-watch title="${esc(watchDir)}">Watching ${esc(dirName(watchDir))}</button><button class="link" data-unwatch>Stop</button>`
        : `<button class="link" data-watch title="New exports dropped in a folder on this computer are added on their own">Auto-import</button>`;
      const g = gstate && gstate.connected
        ? `<button class="link" data-gsync title="Google Contacts, last synced ${esc(ago(gstate.at))}"${gstate.syncing ? " disabled" : ""}>${gstate.syncing ? "Syncing" : "Sync now"}</button>`
        : "";
      ctx.footer(`<button class="link" data-import-more>Import</button><button class="link" data-export title="Save the people shown as a spreadsheet">Export</button>${watch}${g}`);
      ctx.footerEl.querySelector("[data-import-more]").onclick = importNow;
      ctx.footerEl.querySelector("[data-export]").onclick = exportNow;
      ctx.footerEl.querySelector("[data-watch]").onclick = pickWatch;
      const stop = ctx.footerEl.querySelector("[data-unwatch]");
      if (stop) stop.onclick = async () => { await ctx.call("stopWatching"); watchDir = ""; say("Stopped watching"); renderFooter(); };
      const gs = ctx.footerEl.querySelector("[data-gsync]");
      if (gs) gs.onclick = syncNow;
    }

    ctx.call("folder").then((d) => { watchDir = d; renderFooter(); }).catch(() => renderFooter());
    ctx.on("changed", async () => { await loadFolders(); render(); loadGoogle(); });
    loadGoogle();
    // Opened on one person : search their name, out of
    // any folder, and open their card
    async function showContact(id) {
      const c = await tryCall("get", id);
      if (!c) return;
      current = null; mode = "members";
      input.value = c.name; query = c.name;
      await loadFolders(); await render();
      const row = [...listEl.querySelectorAll(".row")].find((r) => r.dataset.id === id);
      if (row) { row.scrollIntoView({ block: "nearest" }); openEdit(row); }
    }
    const first = ctx.options && ctx.options.contact;
    if (first) showContact(first); else loadFolders().then(render);
    return {
      receive: (opts) => { if (opts && opts.contact) showContact(opts.contact); },
      search: (q) => { input.value = q; query = q; return render(); },
      openFolder: async (id) => { current = id; mode = "members"; await loadFolders(); return render(); },
      importNow, exportNow, showForm, syncNow,
    };
  },
});
})();
