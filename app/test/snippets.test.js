const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const L = require("../apps/snippets/lib");
const createSnippets = require("../apps/snippets/service");
const { tmpdir } = require("./helpers");

// Reads back the two value forms toYaml writes (double-quoted and literal
// block scalars), the way a YAML parser would.
function unquote(q) {
  assert.ok(q.startsWith('"') && q.endsWith('"'), `quoted: ${q}`);
  const map = { n: "\n", t: "\t", "\\": "\\", '"': '"', N: "\u0085", L: "\u2028", P: "\u2029", "0": "\0" };
  return q.slice(1, -1).replace(/\\(u[0-9a-f]{4}|.)/g, (_, e) => (e.length === 5 ? String.fromCharCode(parseInt(e.slice(1), 16)) : map[e]));
}
function decode(head, rest, indent) {
  if (!head.startsWith("|")) return unquote(head);
  const m = /^\|(\d?)([+-])$/.exec(head);
  assert.ok(m, `block header: ${head}`);
  const lines = [];
  for (const l of rest) {
    if (l === "" || l.startsWith(" ".repeat(indent))) lines.push(l.slice(indent));
    else break;
  }
  const keep = m[2] === "+";
  let out = lines.join("\n");
  if (!keep) out = out.replace(/\n+$/, "");
  else out += "\n";
  return out;
}
// The replace value of each match, in order
function readReplaces(yaml) {
  const lines = yaml.split("\n"), out = [];
  lines.forEach((l, i) => {
    const m = /^ {4}replace: (.*)$/.exec(l);
    if (m) out.push(decode(m[1], lines.slice(i + 1), 6));
  });
  return out;
}

test("triggers: slash optional, letters digits dash underscore only", () => {
  assert.equal(L.cleanTrigger(" /sig "), "sig");
  assert.equal(L.cleanTrigger("my-addr_2"), "my-addr_2");
  assert.throws(() => L.cleanTrigger(""), /trigger word/);
  assert.throws(() => L.cleanTrigger("/"), /trigger word/);
  for (const bad of ["two words", "a/b", "é", "x:y", "a.b", "#x"]) assert.throws(() => L.cleanTrigger(bad), /letters, numbers/, bad);
  assert.throws(() => L.cleanTrigger("x".repeat(41)), /under 40/);
  const items = [{ id: "1", trigger: "Sig" }];
  assert.throws(() => L.checkUnique(items, "sig"), /already a snippet/);
  assert.doesNotThrow(() => L.checkUnique(items, "sig", "1"));
  assert.throws(() => L.toYaml([{ trigger: "a", text: "1" }, { trigger: "A", text: "2" }]), /used twice/);
  assert.throws(() => L.toYaml([{ trigger: "a b", text: "1" }]), /letters, numbers/);
});

test("text is required and keeps its spacing, with Windows line endings made plain", () => {
  assert.throws(() => L.cleanText("  \n "), /Type the text/);
  assert.equal(L.cleanText("  hi \r\nthere\r"), "  hi \nthere\n");
});

test("the match file uses /trigger with word boundaries", () => {
  const y = L.toYaml([{ trigger: "sig", text: "Best,\nAna" }, { trigger: "hi", text: "Hello" }]);
  assert.equal(y, [...L.HEADER,
    "matches:",
    '  - trigger: "/sig"', "    word: true", "    force_mode: clipboard", "    replace: |-", "      Best,", "      Ana",
    '  - trigger: "/hi"', "    word: true", "    force_mode: clipboard", '    replace: "Hello"', ""].join("\n"));
  assert.equal(L.toYaml([]), [...L.HEADER, "matches: []", ""].join("\n"));
});

test("awkward text survives the trip through YAML", () => {
  const texts = [
    'She said "hi": yes # not a comment',
    "C:\\Users\\ana\\file.txt",
    "key: value",
    "# starts like a comment",
    "- starts like a list",
    "café, naïve, 日本語, 😀",
    "  leading and trailing  ",
    "line one\n\nline three after a blank",
    "  indented first line\nsecond",
    "\n\nstarts with blank lines\n  then indented",
    "ends with a newline\n",
    "ends with blank lines\n\n\n",
    "trailing spaces   \non lines  ",
    "a\n   \nwhitespace-only middle line",
    "tab\there\n\tand a tab-led line",
    "quote ' and \" and \\ on\ntwo lines: with colon # hash",
    "bell\u0007 and nul\u0000 and line sep\u2028 inside\nmulti",
    "{{today}} stays as Espanso's variable",
    "---\n...\nlooks like document markers",
  ];
  const y = L.toYaml(texts.map((text, i) => ({ trigger: `t${i}`, text })));
  assert.deepEqual(readReplaces(y), texts);
  assert.ok(!/[\u0000\u0007\u2028]/.test(y), "control characters are escaped");
  assert.match(y, /replace: \|2-\n {8}indented first line/);
  assert.match(y, /replace: \|\+\n {6}ends with blank lines\n\n\n/);
});

test("variables are written for Espanso's extensions", () => {
  const y = L.toYaml([{ trigger: "date", text: "{{today}}", vars: [{ name: "today", type: "date", params: { format: "%B %-d, %Y" } }] }]);
  assert.match(y, /    replace: "\{\{today\}\}"\n    vars:\n      - name: today\n        type: date\n        params:\n          format: "%B %-d, %Y"\n$/);
  assert.throws(() => L.toYaml([{ trigger: "x", text: "y", vars: [{ name: "bad name", type: "date" }] }]), /variable/);
});

test("seeds include a signature and a date, and search matches trigger or text", () => {
  const s = L.seeds();
  assert.deepEqual(s.map((x) => x.trigger), ["sig", "date", "shrug"]);
  assert.equal(s[1].vars[0].type, "date");
  assert.doesNotThrow(() => L.toYaml(s));
  assert.deepEqual(L.search(s, "/si").map((x) => x.trigger), ["sig"]);
  assert.deepEqual(L.search(s, "your title").map((x) => x.trigger), ["sig"]);
  assert.equal(L.search(s, "").length, 3);
  assert.equal(L.preview("a\n  b\tc"), "a b c");
});

// ---------- service ----------

function fakeCtx({ stored = {}, settings = {} } = {}) {
  const data = { ...stored };
  const events = [], opened = [];
  return {
    data, events, opened,
    store: { read: (k, d) => (k in data ? JSON.parse(JSON.stringify(data[k])) : d), write: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } },
    settings: { get: (k) => settings[k] || "" },
    emit: (ev, p) => events.push([ev, p]),
    on: () => () => {},
    log: { info() {}, warn() {}, debug() {} },
    external: { open: async (u) => opened.push(u) },
  };
}

function boot(t, opts = {}) {
  const root = tmpdir(t);
  const env = { APPDATA: path.join(root, "Roaming"), LOCALAPPDATA: path.join(root, "Local"), PATH: path.join(root, "bin"), ...opts.env };
  if (opts.espanso) fs.mkdirSync(path.join(env.APPDATA, "espanso"), { recursive: true });
  const ctx = fakeCtx(opts);
  const svc = createSnippets(ctx, { env });
  t.after(() => svc.stop());
  return { root, env, ctx, svc, api: svc.methods, file: path.join(env.APPDATA, "espanso", "match", "ivri.yml") };
}

test("seeds only an empty store", (t) => {
  const { ctx } = boot(t);
  assert.deepEqual(ctx.data.snippets.items.map((s) => s.trigger), ["sig", "date", "shrug"]);
  const mine = { items: [{ id: "a", trigger: "x", text: "y" }] };
  const b = boot(t, { stored: { snippets: mine } });
  assert.deepEqual(b.ctx.data.snippets, mine);
  const empty = boot(t, { stored: { snippets: { items: [] } } });
  assert.deepEqual(empty.ctx.data.snippets.items, [], "a list you emptied stays empty");
});

test("no Espanso: nothing is written and the panel is told", (t) => {
  const { svc, api, env, file } = boot(t);
  svc.start();
  const r = api.list();
  assert.equal(r.status.installed, false);
  assert.equal(r.status.written, false);
  assert.ok(!fs.existsSync(path.join(env.APPDATA, "espanso")), "the config folder is never created");
  assert.ok(!fs.existsSync(file));
});

test("with Espanso's folder: writes match/ivri.yml, keeps other files, rewrites on change", (t) => {
  const { svc, api, env, file } = boot(t, { espanso: true, stored: { snippets: { items: [] } } });
  const base = path.join(env.APPDATA, "espanso", "match", "base.yml");
  fs.mkdirSync(path.dirname(base), { recursive: true });
  fs.writeFileSync(base, "matches:\n  - trigger: ':hi'\n    replace: 'mine'\n");
  svc.start();
  assert.equal(fs.readFileSync(file, "utf8"), L.toYaml([]));
  const s = api.save({ trigger: "/addr", text: "1 Main St\nSpringfield" });
  assert.match(fs.readFileSync(file, "utf8"), /trigger: "\/addr"\n    word: true\n    force_mode: clipboard\n    replace: \|-\n      1 Main St\n      Springfield/);
  api.save({ id: s.id, trigger: "home", text: "2 Elm St" });
  assert.match(fs.readFileSync(file, "utf8"), /"\/home"[\s\S]*"2 Elm St"/);
  assert.ok(!fs.existsSync(file + ".tmp"));
  api.remove(s.id);
  assert.equal(fs.readFileSync(file, "utf8"), L.toYaml([]));
  api.undo();
  assert.match(fs.readFileSync(file, "utf8"), /"\/home"/);
  assert.equal(fs.readFileSync(base, "utf8"), "matches:\n  - trigger: ':hi'\n    replace: 'mine'\n");
  const st = api.status();
  assert.equal(st.installed, true);
  assert.equal(st.written, true);
  assert.equal(st.file, file);
});

test("the match folder is made only inside an existing config folder, and Espanso installed later is picked up", (t) => {
  const { svc, api, env, file } = boot(t);
  svc.start();
  assert.ok(!fs.existsSync(file));
  fs.mkdirSync(path.join(env.APPDATA, "espanso"), { recursive: true });
  api.list();
  assert.ok(fs.existsSync(file));
});

test("the espansoDir setting wins over the default folder", (t) => {
  const root = tmpdir(t);
  const custom = path.join(root, "custom-espanso");
  fs.mkdirSync(custom);
  const { svc, file } = boot(t, { espanso: true, settings: { "snippets.espansoDir": custom } });
  svc.start();
  assert.ok(fs.existsSync(path.join(custom, "match", "ivri.yml")));
  assert.ok(!fs.existsSync(file));
});

test("Espanso counts as installed from its exe or PATH, without running it", (t) => {
  const a = boot(t);
  fs.mkdirSync(path.join(a.env.LOCALAPPDATA, "Programs", "Espanso"), { recursive: true });
  fs.writeFileSync(path.join(a.env.LOCALAPPDATA, "Programs", "Espanso", "espansod.exe"), "");
  assert.equal(a.api.status().installed, true);
  const b = boot(t);
  fs.mkdirSync(b.env.PATH, { recursive: true });
  fs.writeFileSync(path.join(b.env.PATH, "espanso.cmd"), "");
  assert.equal(b.api.status().installed, true);
  assert.equal(b.api.status().configExists, false);
});

test("add, edit, remove and undo, with checks", async (t) => {
  const { api, ctx } = boot(t, { stored: { snippets: { items: [] } } });
  const a = api.save({ trigger: "sig", text: "Ana" });
  api.save({ trigger: "addr", text: "1 Main St" });
  assert.deepEqual(api.list().items.map((s) => s.trigger), ["addr", "sig"]);
  assert.throws(() => api.save({ trigger: "SIG", text: "dup" }), /already a snippet/);
  assert.throws(() => api.save({ trigger: "bad word", text: "x" }), /letters, numbers/);
  assert.throws(() => api.save({ trigger: "ok", text: " " }), /Type the text/);
  api.save({ id: a.id, trigger: "sig", text: "Ana Ruiz" });
  assert.equal(ctx.data.snippets.items[1].text, "Ana Ruiz");
  api.remove(a.id);
  assert.deepEqual(ctx.data.snippets.items.map((s) => s.trigger), ["addr"]);
  assert.equal(api.undo(), true);
  assert.deepEqual(ctx.data.snippets.items.map((s) => s.trigger), ["addr", "sig"]);
  assert.equal(api.undo(), false);
  assert.throws(() => api.remove("nope"), /already gone/);
  assert.throws(() => api.save({ id: "nope", trigger: "z", text: "z" }), /already gone/);
  assert.ok(ctx.events.some(([ev]) => ev === "changed"));
});

test("editing the date seed keeps its variable while the text uses it", (t) => {
  const { api, ctx } = boot(t);
  const date = ctx.data.snippets.items.find((s) => s.trigger === "date");
  api.save({ id: date.id, trigger: "today", text: "Today is {{today}}" });
  assert.equal(ctx.data.snippets.items.find((s) => s.id === date.id).vars[0].name, "today");
  api.save({ id: date.id, trigger: "today", text: "no date" });
  assert.equal(ctx.data.snippets.items.find((s) => s.id === date.id).vars, undefined);
});

test("the install button opens Espanso's install page", async (t) => {
  const { api, ctx } = boot(t);
  await api.openInstall();
  assert.deepEqual(ctx.opened, ["https://espanso.org/install/"]);
});
