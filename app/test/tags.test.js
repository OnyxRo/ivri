const test = require("node:test");
const assert = require("node:assert/strict");
const { suggestTags, normalizeTags, words } = require("../apps/bookmarks/tags");

test("three tags from the title first, then the URL", () => {
  const tags = suggestTags({ title: "How a state budget gets made", url: "https://www.example.org/explainers/state-budget-process" });
  assert.equal(tags.length, 3);
  assert.deepEqual(tags.slice(0, 2), ["state", "budget"]);
  assert.ok(tags.includes("process") || tags.includes("made") || tags.includes("explainer"));
});

test("stop words, numbers and short words are dropped; plurals fold", () => {
  assert.deepEqual(words("The 10 best recipes for the busy cooks of 2026"), ["recipe", "busy", "cook"]);
  assert.deepEqual(suggestTags({ title: "Housing bills tracker", url: "" }), ["housing", "bill", "tracker"]);
});

test("the site name is a candidate when the title is thin", () => {
  const tags = suggestTags({ title: "", url: "https://github.com/example/Notebook" });
  assert.ok(tags.includes("github"));
  assert.ok(tags.includes("notebook"));
});

test("tags you already use win ties", () => {
  const plain = suggestTags({ title: "Transit funding hearing notes for the winter session" });
  const known = suggestTags({ title: "Transit funding hearing notes for the winter session", known: ["winter"] });
  assert.ok(!plain.includes("winter"));
  assert.ok(known.includes("winter"));
});

test("works with nothing to go on", () => {
  assert.deepEqual(suggestTags({}), []);
  assert.deepEqual(suggestTags({ url: "not a url" }), []);
});

test("normalizeTags cleans what you type", () => {
  assert.deepEqual(normalizeTags(["#Bread", "bread", " Sour Dough ", "", "a&b"]), ["bread", "sour-dough", "ab"]);
});
