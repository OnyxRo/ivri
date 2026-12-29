// Ask's service with a fake Anthropic client: streaming, errors, no key,
process.env.IVRI_NO_BROWSER_TAB = "1"; // never read a real browser window in tests
// the dot when the panel is closed. No network.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const createChat = require("../apps/chat/service");
const { cleanMessages, scopeNote } = createChat;
const { createSettings } = require("../core/settings");
const { SCHEMA } = require("../core/settings-schema");
const { createBus } = require("../core/bus");
const { tmpdir } = require("./helpers");

function fakeStream(chunks, final = { stop_reason: "end_turn", model: "claude-sonnet-5-5", usage: { output_tokens: 5 } }, fail) {
  return {
    aborted: false,
    abort() { this.aborted = true; },
    async *[Symbol.asyncIterator]() {
      for (const text of chunks) {
        if (this.aborted) throw Object.assign(new Error("aborted"), { name: "APIUserAbortError" });
        yield { type: "content_block_delta", delta: { type: "text_delta", text } };
        await new Promise((r) => setImmediate(r));
      }
      if (fail) throw fail;
    },
    finalMessage: async () => final,
  };
}

function setup(t, { env = {}, stream } = {}) {
  const settings = createSettings({ file: path.join(tmpdir(t), "s.json"), schema: SCHEMA });
  settings.set("chat.engine", "api"); // these tests cover the Claude API engine
  const bus = createBus();
  const events = [], params = [], dots = [];
  bus.on("chat:*", (p, m) => events.push([m.name.slice(5), p]));
  const ctx = {
    id: "chat",
    settings: { get: (k) => settings.get(k) },
    emit: (e, p) => bus.emit(`chat:${e}`, p),
    on: (pattern, fn) => bus.on(pattern, fn),
    log: { info() {}, warn() {}, error() {} },
    notify: { set: (r) => dots.push(r) },
  };
  const client = {
    messages: { stream: (p) => { params.push(["plain", p]); return stream(); } },
    beta: { messages: { stream: (p) => { params.push(["beta", p]); return stream(); } } },
  };
  const keys = [];
  const svc = createChat(ctx, { env, makeClient: (k) => { keys.push(k); return client; } });
  const settle = () => new Promise((r) => setTimeout(r, 30));
  return { svc, settings, bus, events, params, dots, keys, settle };
}

test("cleanMessages keeps well formed turns, merges repeats, needs a user turn last", () => {
  assert.deepEqual(cleanMessages([{ role: "assistant", content: "hi" }, { role: "user", content: "a" }, { role: "user", content: "b" }, { role: "system", content: "x" }]),
    [{ role: "user", content: "a\n\nb" }]);
  assert.throws(() => cleanMessages([]), /Nothing to send/);
  assert.throws(() => cleanMessages([{ role: "user", content: "a" }, { role: "assistant", content: "b" }]), /Nothing to send/);
});

test("scope note: page scope says the page isn't available yet", () => {
  assert.match(scopeNote("page", null), /isn't available yet/);
  assert.match(scopeNote("anything", null), /general question/);
});

test("without a key, status says so and send reports how to add one", async (t) => {
  const { svc, events, settle } = setup(t, { stream: () => fakeStream([]) });
  assert.deepEqual(svc.methods.status(), { engine: "api", hasKey: false, ready: false, keySource: null, model: "claude-sonnet-5-5" });
  const { requestId } = svc.methods.send({ messages: [{ role: "user", content: "hi" }] });
  await settle();
  assert.deepEqual(events, [["error", { requestId, message: "Add a Claude API key in settings first" }]]);
});

test("streams deltas then done; key from env; fallbacks on; dot when Ask is closed", async (t) => {
  const { svc, events, params, dots, keys, settle } = setup(t, { env: { ANTHROPIC_API_KEY: "sk-ant-env-key-000000" }, stream: () => fakeStream(["Hel", "lo"]) });
  assert.equal(svc.methods.status().keySource, "env");
  const { requestId } = svc.methods.send({ messages: [{ role: "user", content: "hi" }], scope: "anything" });
  await settle();
  assert.deepEqual(events.map((e) => e[0]), ["delta", "delta", "done"]);
  assert.equal(events.map((e) => e[1].text).filter(Boolean).join(""), "Hello");
  assert.equal(events[2][1].requestId, requestId);
  assert.deepEqual(keys, ["sk-ant-env-key-000000"]);
  const [kind, p] = params[0];
  assert.equal(kind, "beta");
  assert.equal(p.model, "claude-sonnet-5-5");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(p.fallbacks, "default");
  assert.deepEqual(p.messages, [{ role: "user", content: "hi" }]);
  assert.match(p.system, /Scope: anything/);
  assert.deepEqual(dots, ["answer ready"]);
});

test("the settings key wins over env, model and fallback settings apply, no dot while Ask is open", async (t) => {
  const { svc, settings, params, dots, keys, bus, settle } = setup(t, { env: { ANTHROPIC_API_KEY: "sk-ant-env-key-000000" }, stream: () => fakeStream(["ok"]) });
  settings.set("claude.apiKey", "sk-ant-settings-key-1111");
  settings.set("claude.model", "claude-opus-5-5");
  settings.set("claude.fallbacks", false);
  bus.emit("core:panel", { id: "chat", open: true });
  svc.methods.send({ messages: [{ role: "user", content: "hi" }], scope: "page" });
  await settle();
  assert.deepEqual(keys, ["sk-ant-settings-key-1111"]);
  assert.equal(params[0][0], "plain");
  assert.equal(params[0][1].model, "claude-opus-5-5");
  assert.match(params[0][1].system, /Scope: page/);
  assert.deepEqual(dots, []);
});

test("refusals and API errors become short messages", async (t) => {
  const Anthropic = require("@anthropic-ai/sdk");
  const refused = setup(t, { env: { ANTHROPIC_API_KEY: "k" }, stream: () => fakeStream(["x"], { stop_reason: "refusal" }) });
  refused.svc.methods.send({ messages: [{ role: "user", content: "hi" }] });
  await refused.settle();
  assert.equal(refused.events.at(-1)[1].message, "Claude declined to answer that");

  const err = new Anthropic.AuthenticationError(401, { type: "error" }, "bad key", new Headers());
  const failed = setup(t, { env: { ANTHROPIC_API_KEY: "k" }, stream: () => fakeStream([], undefined, err) });
  failed.svc.methods.send({ messages: [{ role: "user", content: "hi" }] });
  await failed.settle();
  assert.deepEqual(failed.events.at(-1)[0], "error");
  assert.match(failed.events.at(-1)[1].message, /didn't accept that API key/);
});

test("cancel stops the stream and reports done with stopReason stopped", async (t) => {
  const { svc, events, settle } = setup(t, { env: { ANTHROPIC_API_KEY: "k" }, stream: () => fakeStream(["a", "b", "c", "d", "e"]) });
  const { requestId } = svc.methods.send({ messages: [{ role: "user", content: "hi" }] });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(svc.methods.cancel(requestId), true);
  await settle();
  assert.deepEqual(events.at(-1), ["done", { requestId, stopReason: "stopped" }]);
  assert.equal(svc.methods.cancel(requestId), false);
});

test("voice types into the terminal and corrects itself", (t) => {
  const settings = createSettings({ file: path.join(tmpdir(t), "s.json"), schema: SCHEMA });
  settings.set("claudeCode.path", process.execPath); // any file that exists
  const bus = createBus();
  const ctx = {
    id: "chat",
    settings: { get: (k) => settings.get(k) },
    emit: (e, p) => bus.emit(`chat:${e}`, p),
    on: (pattern, fn) => bus.on(pattern.includes(":") ? pattern : `chat:${pattern}`, fn),
    log: { info() {}, warn() {}, error() {} },
    notify: { set() {} },
  };
  const spawned = [], typed = [];
  const pty = () => ({ spawn: (exe, args, opts) => { spawned.push({ exe, args, opts }); return { write: (d) => typed.push(d), onData() {}, onExit() {}, kill() {}, resize() {} }; } });
  const svc = createChat(ctx, { pty });
  const live = (state, text = "", autoSend = false) => bus.emit("chat:live", { state, text, autoSend });

  live("start");
  assert.equal(spawned.length, 1, "a dictation starts Claude Code if it isn't running");
  assert.equal(spawned[0].args[0], "--append-system-prompt");
  assert.match(spawned[0].args[1], /IVRI workflow/);
  assert.equal(spawned[0].opts.env.IVRI_ASSISTANT, "1");

  live("partial", "open the");
  live("partial", "open them");
  live("final", "open the files\npanel");
  assert.deepEqual(typed, ["open the", "m", "\x7f files panel"]);

  typed.length = 0;
  live("start"); live("partial", "never mind"); live("cancel");
  assert.deepEqual(typed, [" never mind", "\x7f".repeat(11)], "cancel takes the words back out (after a space, joining the unsent phrase before)");

  svc.methods.termWrite("\r");
  typed.length = 0;
  live("start"); live("final", "go");
  assert.deepEqual(typed, ["go"], "a pause doesn't send");
  live("start"); live("partial", "and then"); live("final", "and then stop");
  assert.deepEqual(typed, ["go", " and then", " stop"], "the next phrase carries on in the same prompt");

  typed.length = 0;
  live("start"); live("partial", "fix it send this"); live("partial", "fix it send this message. and more");
  assert.deepEqual(typed, [" fix it send this", "\x7f".repeat(10), "\r", "and more"], "saying send this message sends right after it");
  live("final", "fix it send this message. and more please");
  assert.deepEqual(typed.slice(4), [" please"]);

  typed.length = 0;
  svc.methods.termWrite("\r");
  live("start"); live("final", "fresh");
  assert.deepEqual(typed, ["\r", "fresh"], "after Enter by hand the next phrase starts clean");

  typed.length = 0;
  live("start"); live("partial", "first part."); live("partial", "first part and more");
  assert.deepEqual(typed, [" first part.", "\x7f and more"], "a period shown at a pause is taken back when the sentence goes on");
  svc.methods.termWrite("\r");
  live("partial", "first part and more. next words");
  assert.deepEqual(typed.slice(2), ["\r", "next words"], "Enter by hand mid-phrase: later words of it start after what was sent");
  live("final", "first part and more. next words.");

  svc.stop();
});

test("text from elsewhere waits for Claude Code's prompt, then goes in order, Enter on its own", async (t) => {
  const settings = createSettings({ file: path.join(tmpdir(t), "s.json"), schema: SCHEMA });
  settings.set("claudeCode.path", process.execPath);
  const ctx = {
    id: "chat", settings: { get: (k) => settings.get(k) }, emit() {}, on() {},
    log: { info() {}, warn() {}, error() {} }, notify: { set() {} },
  };
  const typed = [];
  let out = null;
  const pty = () => ({ spawn: () => ({ write: (d) => typed.push(d), onData(fn) { out = fn; }, onExit() {}, kill() {}, resize() {} }) });
  const svc = createChat(ctx, { pty });
  t.after(() => svc.stop());
  await assert.rejects(svc.methods.termSay({ text: "nobody home" }), /isn't running/);
  await svc.methods.termStart({ cols: 80, rows: 24 });

  out("starting");
  const first = svc.methods.termSay({ text: "what's on\ntoday?", send: true });
  svc.methods.termWrite("x");          // typed by hand while it waits
  svc.methods.termWrite("\x1b[?1;2c"); // the terminal answering Claude Code
  const second = svc.methods.termSay({ text: "h" });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(typed, ["\x1b[?1;2c"], "only the terminal's own reply goes in before the prompt is drawn");
  out("\u2500".repeat(40));
  await Promise.all([first, second]);
  assert.deepEqual(typed.slice(1), ["what's on today?", "\r", "h", "x"]);

  typed.length = 0;
  await svc.methods.termSay({ text: "send me", send: true });
  assert.deepEqual(typed, [" send me", "\r"], "words already in the prompt keep a space before the question");
  assert.equal(await svc.methods.termSay({ text: "  ", send: true }), false);
});

test("liveDiff counts code points", () => {
  assert.equal(createChat.liveDiff("café", "cafe"), "\x7fe");
  assert.equal(createChat.liveDiff("", "hi"), "hi");
  assert.equal(createChat.liveDiff("a😀", "a"), "\x7f");
});

test("chats keep Claude Code warm: a spare answers a new chat, the chat's own process answers follow-ups", async (t) => {
  const { EventEmitter } = require("events");
  const fs = require("fs");
  const dir = tmpdir(t);
  const exe = path.join(dir, "claude.exe");
  fs.writeFileSync(exe, "");
  const settings = createSettings({ file: path.join(dir, "s.json"), schema: SCHEMA });
  settings.set("chat.engine", "claude-code");
  settings.set("claudeCode.path", exe);
  settings.set("claudeCode.cwd", dir);
  const bus = createBus();
  const events = [], procs = [];
  bus.on("chat:*", (p, m) => events.push([m.name.slice(5), p]));
  const spawn = (file, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.kill = () => { child.killed = true; child.emit("close", 1); };
    const rec = { args, written: [], child };
    child.stdin = { on() {}, write(line) {
      rec.written.push(JSON.parse(line).message.content[0].text);
      setTimeout(() => child.stdout.emit("data", [
        { type: "system", subtype: "init", session_id: "s1" },
        { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "hi" } } },
        { type: "result", result: "", is_error: false, session_id: "s1" },
      ].map((l) => JSON.stringify(l)).join("\n") + "\n"), 5);
    } };
    procs.push(rec);
    return child;
  };
  const ctx = {
    id: "chat", settings: { get: (k) => settings.get(k) },
    emit: (e, p) => bus.emit(`chat:${e}`, p), on: (pattern, fn) => bus.on(pattern, fn),
    log: { info() {}, warn() {}, error() {} }, notify: { set() {} },
  };
  const svc = createChat(ctx, { spawn });
  t.after(() => svc.stop());
  const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));

  svc.methods.warm();
  await wait();
  assert.equal(procs.length, 1, "warm starts a spare");
  assert.ok(procs[0].args.includes("--input-format"), "the spare reads messages as stream-json");
  assert.ok(!procs[0].args.includes("--resume"));

  const { chatId } = svc.methods.send({ text: "first" });
  await wait();
  assert.deepEqual(procs[0].written, ["first"], "the new chat went to the spare");
  assert.ok(events.some(([e]) => e === "done"));

  svc.methods.send({ chatId, text: "second" });
  await wait();
  assert.deepEqual(procs[0].written, ["first", "second"], "the follow-up went to the same process");
  assert.ok(!procs.slice(1).some((p) => p.written.length), "no other process answered");
});

test("Page scope sends the page's text once per page per chat", async (t) => {
  const { EventEmitter } = require("events");
  const fs = require("fs");
  const dir = tmpdir(t);
  const exe = path.join(dir, "claude.exe");
  fs.writeFileSync(exe, "");
  const settings = createSettings({ file: path.join(dir, "s.json"), schema: SCHEMA });
  settings.set("chat.engine", "claude-code");
  settings.set("claudeCode.path", exe);
  settings.set("claudeCode.cwd", dir);
  const bus = createBus();
  const written = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.kill = () => child.emit("close", 1);
    child.stdin = { on() {}, write(line) {
      written.push(JSON.parse(line).message.content[0].text);
      setTimeout(() => child.stdout.emit("data", [
        { type: "system", subtype: "init", session_id: "s1" },
        { type: "result", result: "ok", is_error: false, session_id: "s1" },
      ].map((l) => JSON.stringify(l)).join("\n") + "\n"), 5);
    } };
    return child;
  };
  const ctx = {
    id: "chat", settings: { get: (k) => settings.get(k) },
    emit: (e, p) => bus.emit(`chat:${e}`, p), on: (pattern, fn) => bus.on(pattern, fn),
    log: { info() {}, warn() {}, error() {} }, notify: { set() {} },
  };
  let url = "https://example.org/a";
  const svc = createChat(ctx, { spawn, activeTab: async () => ({ url, title: "Page", browser: "chrome" }), pageText: async (u) => ({ text: `words of ${u}` }) });
  t.after(() => svc.stop());
  const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));

  const { chatId } = svc.methods.send({ text: "first", scope: "page" });
  await wait();
  assert.match(written[0], /<page>\nwords of https:\/\/example\.org\/a\n<\/page>\n\nfirst$/);
  svc.methods.send({ chatId, text: "second", scope: "page" });
  await wait();
  assert.ok(!written[1].includes("<page>"), "same page, the session already has its text");
  url = "https://example.org/b";
  svc.methods.send({ chatId, text: "third", scope: "page" });
  await wait();
  assert.match(written[2], /words of https:\/\/example\.org\/b/);
  // Anything scope: the question goes as typed, no address and no page text
  svc.methods.send({ chatId, text: "fourth", scope: "anything" });
  await wait();
  assert.equal(written[3], "fourth");
});
