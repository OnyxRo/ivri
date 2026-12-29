// Fixes from the files-media verification pass (2026-11-29)
const test = require("node:test");
const assert = require("node:assert");
const T = require("../apps/files/pdf-tools");
const { suggestTags } = require("../apps/bookmarks/tags");

test("a tool Stirling refuses (Forbidden) is not treated as a damaged PDF", () => {
  assert.equal(T.looksDamaged("Stirling-PDF: Forbidden"), false);
  assert.equal(T.looksDamaged("Stirling-PDF: Unauthorized"), false);
  assert.equal(T.looksDamaged("Stirling-PDF: Error: End-of-File, expected line at offset 1203"), true);
});

test("tags for a file on this PC skip the drive, the user folder and Windows' own folders", () => {
  const term = suggestTags({ title: "PowerShell", url: "file:///C:/Users/jsmith/projects/ivri" });
  assert.ok(!term.includes("user") && !term.includes("jsmith"), term.join(","));
  assert.ok(term.includes("project"), term.join(","));
  const doc = suggestTags({ title: "Housing bills", url: "file:///C:/Users/jsmith/OneDrive/Desktop/Housing%20bills" });
  assert.deepEqual(doc, ["housing", "bill"]);
  // Web pages are unchanged
  assert.deepEqual(suggestTags({ title: "How a state budget gets made", url: "https://www.example.org/explainers/state-budget-process" }), ["state", "budget", "explainer"]);
});
