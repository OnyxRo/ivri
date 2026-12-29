// Ask's chat history in the service: chats are saved as answers stream,
// keep going with nobody watching, survive a restart, and carry earlier turns
// into the next request. Fake Anthropic client, no network.
process.env.IVRI_NO_BROWSER_TAB = "1";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const createChat = require("../apps/chat/service");
const { createSettings } = require("../core/settings");
const { SCHEMA } = require("../core/settings-schema");
const { createBus } = require("../core/bus");
const { createStore } = require("../core/store");
const { tmpdir } = require("./helpers");

function fakeStream(chunks) {
  return {
    aborted: false,
    abort() { this.aborted = true; },
    async *[Symbol.asyncIterator]() {
      for (const text of chunks) {
        if (this.aborted) throw Object.assign(new Error("aborted"), { name: "APIUserAbortError" });
        yield { type: "content_block_delta", delta: { type: "text_delta", text } };
        await new Promise((r) => setTimeout(r, 5));
      }
    },
    finalMessage: async () => ({ stop_reason: "end_turn", model: "m", usage: { output_tokens: 1 } }),
  };
}

function setup(dir, replies) {
  const settings = createSettings({ file: path.join(dir, "s.json"), schema: SCHEMA });
  settings.set("chat.engine", "api");
  settings.set("claude.apiKey", "sk-ant-test-key-00000000");
  const bus = createBus();
  const events = [], sent = [];
  bus.on("chat:*", (p, m) => events.push([m.name.slice(5), p]));
  const store = createStore(path.join(dir, "data", "chat"));
  const ctx = {
    id: "chat", settings: { get: (k) => settings.get(k) },
    emit: (e, p) => bus.emit(`chat:${e}`, p), on: (pat, fn) => bus.on(pat, fn),
    log: { info() {}, warn() {}, error() {} }, notify: { set() {} }, store,
  };
  let n = 0;
  const client = { messages: { stream: (p) => { sent.push(p); return fakeStream(replies[n++] || ["ok"]); } } };
  client.beta = { messages: client.messages };
  const svc = createChat(ctx, { env: {}, makeClient: () => client });
  return { svc, events, sent, settle: () => new Promise((r) => setTimeout(r, 120)) };
}

test("a chat is saved with its answer and listed most recent first", async (t) => {
  const dir = tmpdir(t);
  const { svc, events, settle } = setup(dir, [["Hel", "lo"], ["Second"]]);
  const a = svc.methods.send({ chatId: "cfirst001", text: "  first   question  ", scope: "anything" });
  assert.equal(a.chatId, "cfirst001");
  await settle();
  assert.ok(events.every(([, p]) => p.chatId === "cfirst001"), "events name their chat");
  svc.methods.send({ text: "another topic" });
  await settle();
  const list = svc.methods.chats();
  assert.equal(list.length, 2);
  assert.equal(list[0].title, "another topic");
  assert.equal(list[1].title, "first question");
  const c = svc.methods.chat("cfirst001");
  assert.deepEqual(c.messages.map((m) => [m.role, m.content, !!m.streaming]), [["user", "first   question", false], ["assistant", "Hello", false]]);
  assert.equal(svc.methods.latest().title, "another topic");
});

test("follow-ups carry the earlier turns, and the chat moves to the top", async (t) => {
  const dir = tmpdir(t);
  const { svc, sent, settle } = setup(dir, [["A1"], ["B1"], ["A2"]]);
  svc.methods.send({ chatId: "caaaa0001", text: "q1" });
  await settle();
  svc.methods.send({ chatId: "cbbbb0001", text: "other" });
  await settle();
  svc.methods.send({ chatId: "caaaa0001", text: "q2" });
  await settle();
  assert.deepEqual(sent[2].messages, [{ role: "user", content: "q1" }, { role: "assistant", content: "A1" }, { role: "user", content: "q2" }]);
  assert.equal(svc.methods.latest().id, "caaaa0001");
});

test("history survives a restart; an answer cut off by quitting says so", async (t) => {
  const dir = tmpdir(t);
  const first = setup(dir, [["saved answer"]]);
  first.svc.methods.send({ chatId: "ckeep0001", text: "remember me" });
  await first.settle();
  // A second chat still streaming when Ivri quits
  first.svc.methods.send({ chatId: "ccut00001", text: "long one" });
  const again = setup(dir, []);
  const kept = again.svc.methods.chat("ckeep0001");
  assert.equal(kept.messages[1].content, "saved answer");
  const cut = again.svc.methods.chat("ccut00001");
  assert.equal(cut.messages[1].streaming, false);
  await first.settle();
});

test("one answer at a time per chat; stop and delete", async (t) => {
  const dir = tmpdir(t);
  const { svc, settle } = setup(dir, [["a", "b", "c", "d", "e", "f"]]);
  svc.methods.send({ chatId: "cbusy0001", text: "go" });
  assert.throws(() => svc.methods.send({ chatId: "cbusy0001", text: "again" }), /Still answering/);
  assert.equal(svc.methods.chats()[0].busy, true);
  assert.equal(svc.methods.cancelChat("cbusy0001"), true);
  await settle();
  assert.equal(svc.methods.chats()[0].busy, false);
  svc.methods.deleteChat("cbusy0001");
  assert.equal(svc.methods.chats().length, 0);
  assert.equal(svc.methods.latest(), null);
});
