const test = require("node:test");
const assert = require("node:assert/strict");
const { clean } = require("../renderer/copytext");

test("a wrapped prompt copied from Claude Code pastes as one line", () => {
  const t = "> I saw a ton of\n  applications like this,\n  and if they won't call\n  back, that's that";
  assert.equal(clean(t, 30), "I saw a ton of applications like this, and if they won't call back, that's that");
});

test("answers keep paragraphs, lists and code, and lose wrap breaks, marks and double spaces", () => {
  const t = [
    "● The fix is in. Copying from the terminal  now",
    "  joins wrapped lines and drops the indent.",
    "",
    "  - First item that is long enough to wrap",
    "    onto a second line",
    "  - Second",
    "",
    "  Code:",
    "      const x = 1;",
    "      if (x)  y();",
  ].join("\n");
  assert.equal(clean(t, 46), [
    "The fix is in. Copying from the terminal now joins wrapped lines and drops the indent.",
    "",
    "- First item that is long enough to wrap onto a second line",
    "- Second",
    "",
    "Code:",
    "    const x = 1;",
    "    if (x)  y();",
  ].join("\n"));
});

test("short lines stay their own lines, and the input box border goes", () => {
  assert.equal(clean("Name: Ann\nCity: Boston", 80), "Name: Ann\nCity: Boston");
  assert.equal(clean("╭────────╮\n│ > hello  there │\n╰────────╯", 80), "hello there");
  assert.equal(clean("```\na  =  1\n```", 80), "```\na  =  1\n```");
});

test("the bar beside a quoted block goes, and its wrapped lines join", () => {
  const t = [
    "  ▌ What I want:",
    "  ▌ - One screen, 14 to 15.6 inches, that",
    "  ▌ fits a 15.6 inch laptop.",
    "  ▌ - At least 1080p, IPS panel.",
    "  ▌",
    "  ▌ I found the UPERFECT 14 inch swivel",
    "  ▌ extender.",
  ].join("\n");
  assert.equal(clean(t, 42), [
    "What I want:",
    "- One screen, 14 to 15.6 inches, that fits a 15.6 inch laptop.",
    "- At least 1080p, IPS panel.",
    "",
    "I found the UPERFECT 14 inch swivel extender.",
  ].join("\n"));
});
