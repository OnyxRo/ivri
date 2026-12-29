const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../renderer/type-to-open");

const key = (k, more = {}) => ({ key: k, ...more });
const el = (tagName, more = {}) => ({ tagName, closest: () => null, ...more });

test("a printable character starts typing into Ask", () => {
  assert.equal(T.startChar(key("h")), "h");
  assert.equal(T.startChar(key("H", { shiftKey: true })), "H");
  assert.equal(T.startChar(key("?", { shiftKey: true })), "?");
  assert.equal(T.startChar(key("é")), "é");
  assert.equal(T.startChar(key("😀")), "😀");
});

test("shortcuts, named keys, spaces, repeats and IME composition don't", () => {
  for (const e of [key("k", { ctrlKey: true }), key("a", { altKey: true }), key("r", { metaKey: true }),
    key("Enter"), key("Escape"), key("Tab"), key("ArrowDown"), key("F5"), key("Shift"), key("Backspace"),
    key(" "), key("a", { repeat: true }), key("a", { isComposing: true }), key("Process", { keyCode: 229 }),
    key("a", { defaultPrevented: true }), key("\u0007"), {}, null]) {
    assert.equal(T.startChar(e), "", JSON.stringify(e));
  }
});

test("AltGr (reported as Ctrl+Alt) still types", () => {
  const altGr = (k) => key(k, { ctrlKey: true, altKey: true, getModifierState: (m) => m === "AltGraph" });
  assert.equal(T.startChar(altGr("@")), "@");
  assert.equal(T.startChar(key("@", { ctrlKey: true, altKey: true, getModifierState: () => false })), "");
});

test("text fields, contenteditable and the terminal count as text targets", () => {
  assert.equal(T.isTextTarget(el("TEXTAREA")), true);
  assert.equal(T.isTextTarget(el("SELECT")), true);
  assert.equal(T.isTextTarget(el("INPUT", { type: "text" })), true);
  assert.equal(T.isTextTarget(el("INPUT", { type: "search" })), true);
  assert.equal(T.isTextTarget(el("INPUT", { type: "password" })), true);
  assert.equal(T.isTextTarget(el("input")), true); // no type means text
  assert.equal(T.isTextTarget(el("DIV", { isContentEditable: true })), true);
  // xterm's helper, or anything inside the terminal or a role=textbox widget
  assert.equal(T.isTextTarget(el("DIV", { closest: (s) => (s.includes(".xterm") ? {} : null) })), true);
});

test("buttons, checkboxes and the page itself are not text targets", () => {
  assert.equal(T.isTextTarget(null), false);
  assert.equal(T.isTextTarget(el("BODY")), false);
  assert.equal(T.isTextTarget(el("BUTTON")), false);
  assert.equal(T.isTextTarget(el("INPUT", { type: "checkbox" })), false);
  assert.equal(T.isTextTarget(el("INPUT", { type: "range" })), false);
  assert.equal(T.isTextTarget(el("A")), false);
});

test("opens: setting off, blocked, or focus in a text field means no", () => {
  const body = el("BODY");
  assert.equal(T.opens(key("a", { target: body })), "a");
  assert.equal(T.opens(key("a", { target: body }), { enabled: false }), "");
  assert.equal(T.opens(key("a", { target: body }), { blocked: true }), "");
  assert.equal(T.opens(key("a", { target: el("INPUT") })), "");
  assert.equal(T.opens(key("a"), { target: el("TEXTAREA") }), "");
});

test("followChar: once started, spaces and Backspace follow too", () => {
  assert.equal(T.followChar(key(" ")), " ");
  assert.equal(T.followChar(key("x", { repeat: true })), "x");
  assert.equal(T.followChar(key("Backspace")), "\b");
  assert.equal(T.followChar(key("Enter")), "");
  assert.equal(T.followChar(key("v", { ctrlKey: true })), "");
});

test("applyTyped adds to the box and Backspace takes back", () => {
  assert.equal(T.applyTyped("", "hi"), "hi");
  assert.equal(T.applyTyped("draft ", "ok"), "draft ok");
  assert.equal(T.applyTyped("ab", "c\b\bd"), "ad");
  assert.equal(T.applyTyped("", "\b\bx"), "x");
  assert.equal(T.applyTyped("😀", "\b"), "");
});

test("buffer keeps keys in order until taken", () => {
  let t = 1000;
  const b = T.createBuffer({ ttl: 4000, now: () => t });
  assert.equal(b.active(), false);
  assert.equal(b.key(key("x")), false); // nothing started: keys aren't taken
  b.add("h");
  assert.equal(b.key(key("i")), true);
  assert.equal(b.key(key(" ")), true);
  assert.equal(b.key(key("Enter")), false);
  assert.equal(b.key(key("s", { ctrlKey: true })), false);
  assert.equal(b.key(key("t")), true);
  assert.equal(b.key(key("Backspace")), true);
  b.add("y"); // a key typed on Home arriving through main
  assert.equal(b.peek(), "hi t\by");
  assert.equal(T.applyTyped("", b.take()), "hi y");
  assert.equal(b.active(), false);
  assert.equal(b.take(), "");
});

test("buffer drops keys left too long", () => {
  let t = 0;
  const b = T.createBuffer({ ttl: 1000, now: () => t });
  b.add("a");
  t = 900; assert.equal(b.key(key("b")), true);
  t = 1800; assert.equal(b.active(), true); // the last key renews it
  t = 3000; assert.equal(b.active(), false);
  assert.equal(b.take(), "");
  b.add("c");
  assert.equal(b.take(), "c"); // a fresh start doesn't bring the old keys back
});
