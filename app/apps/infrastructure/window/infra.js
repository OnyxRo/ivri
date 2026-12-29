// The Infrastructure page: one row per tool, its guide underneath.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const open = new Set();
let groups = [];

const inline = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
// The small part of Markdown the guides use
function md(text) {
  let html = "", list = "", code = null;
  const end = () => { if (list) { html += `</${list}>`; list = ""; } };
  for (const l of text.split("\n").slice(1)) {
    if (l.startsWith("```")) { end(); if (code === null) code = ""; else { html += `<pre><code>${esc(code.trimEnd())}</code></pre>`; code = null; } continue; }
    if (code !== null) { code += l + "\n"; continue; }
    const m = /^(-|\d+\.) (.*)/.exec(l);
    if (m) { const kind = m[1] === "-" ? "ul" : "ol"; if (list !== kind) { end(); html += `<${kind}>`; list = kind; } html += `<li>${inline(m[2])}</li>`; continue; }
    if (!l.trim()) continue; // a blank line inside a list doesn't end it
    end();
    html += l.startsWith("## ") ? `<h3>${esc(l.slice(3))}</h3>` : `<p>${inline(l)}</p>`;
  }
  end();
  return html;
}

function note(t) { const n = $("note"); n.textContent = t; n.classList.add("on"); clearTimeout(n._t); n._t = setTimeout(() => n.classList.remove("on"), 3000); }

function row(i) {
  const on = i.state === "ready" || i.state === "builtin";
  const act = i.setting && i.note !== "Needs your Google app key" ? `<button class="btn quiet" data-switch="${esc(i.id)}" data-on="${on ? "" : "1"}">${on ? "Turn off" : "Turn on"}</button>`
    : i.state === "missing" ? `<button class="btn" data-setup="${esc(i.id)}">Set up</button>` : "<span></span>";
  const needs = i.state === "missing" && i.needs ? ` Needs ${esc(i.needs)}.` : "";
  return `<details data-id="${esc(i.id)}"${open.has(i.id) ? " open" : ""}><summary><span><div class="nm">${esc(i.name)}</div><div class="wh">${esc(i.what)}.${needs}</div></span><span class="st${on ? " on" : ""}">${on ? '<i class="ph-light ph-check"></i> ' : ""}${esc(i.note)}</span>${act}</summary><div class="guide"></div></details>`;
}

async function fill(d) {
  const box = d.querySelector(".guide");
  if (!box.innerHTML) box.innerHTML = md(await window.infra.guide(d.dataset.id));
}

function draw() {
  const all = groups.flatMap((g) => g.items);
  $("sum").textContent = `${all.filter((i) => i.state === "ready" || i.state === "builtin").length} of ${all.length} ready`;
  $("list").innerHTML = groups.map((g) => `<h2><i class="ph-light ph-${esc(g.icon)}"></i>${esc(g.name)}</h2><div class="group">${g.items.map(row).join("")}</div>`).join("");
  document.querySelectorAll("details[open]").forEach(fill);
}
async function load() { try { groups = await window.infra.list(); draw(); } catch (err) { $("sum").textContent = err.message; } }

$("list").addEventListener("toggle", (e) => { const d = e.target; if (d.open) { open.add(d.dataset.id); fill(d); } else open.delete(d.dataset.id); }, true);
$("list").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  e.preventDefault();
  try {
    if (b.dataset.setup) { await window.infra.setUp(b.dataset.setup); note("It's in Ask. Press Enter there to start"); }
    if (b.dataset.switch) { groups = await window.infra.setSwitch(b.dataset.switch, b.dataset.on === "1"); draw(); note("Saved. New chats in Ask will use it"); }
  } catch (err) { note(err.message); }
});
// Something may have been installed since
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
load();
