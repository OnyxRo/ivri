const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { placement, enabled, target } = require("../scripts/open");

function profile(settings, ask) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-open-"));
  if (settings) fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings));
  if (ask) {
    fs.mkdirSync(path.join(dir, "data", "core"), { recursive: true });
    fs.writeFileSync(path.join(dir, "data", "core", "ask-screen.json"), JSON.stringify(ask));
  }
  return dir;
}

test("pages go to Ask's screen when it isn't the main one", () => {
  assert.deepStrictEqual(placement(profile(null, { index: 1, count: 2, primary: false })), { index: 1, count: 2 });
});

test("Ask on the main display, one screen, or never opened: Chrome as usual", () => {
  assert.strictEqual(placement(profile(null, { index: 0, count: 2, primary: true })), null);
  assert.strictEqual(placement(profile(null, { index: 0, count: 1, primary: false })), null);
  assert.strictEqual(placement(profile(null, null)), null);
});

test("the setting turns it off, nested or flat", () => {
  const ask = { index: 1, count: 2, primary: false };
  assert.strictEqual(placement(profile({ ask: { tabsOnAskScreen: false } }, ask)), null);
  assert.strictEqual(placement(profile({ "ask.tabsOnAskScreen": false }, ask)), null);
  assert.strictEqual(enabled(profile({ ask: { dock: true } }, ask)), true);
});

test("web addresses pass through, local paths become absolute", () => {
  assert.strictEqual(target("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.strictEqual(target(__filename), path.resolve(__filename));
  assert.throws(() => target("no-such-file-here.html"), /No such file/);
});
