// Which combinations of one conversion plus quality, size and metadata steps
// checkPlan() allows. Nothing is converted here.
const test = require("node:test");
const assert = require("node:assert/strict");
const { checkPlan, capabilities } = require("../convert/converters");

const ok = (ext, plan) => checkPlan(ext, plan).ok;
const why = (ext, plan) => checkPlan(ext, plan).error;

test("a conversion can be followed by quality and metadata steps", () => {
  assert.equal(ok("docx", { to: "pdf", actions: ["enhance", "strip"] }), true);
  assert.equal(checkPlan("docx", { to: "pdf", actions: ["enhance"] }).final, "pdf");
  assert.equal(ok("jpeg", { actions: ["strip"] }), true, "jpeg counts as jpg");
  assert.equal(ok("mp4", { actions: ["shrink", "strip"] }), true);
});

test("sharper and smaller can't be combined", () => {
  assert.match(why("png", { actions: ["enhance", "shrink"] }), /against each other/);
  assert.match(why("docx", { to: "pdf", actions: ["shrink", "enhance"] }), /against each other/);
});

test("steps must suit the type the file ends up as", () => {
  assert.match(why("docx", { actions: ["enhance"] }), /pictures and PDFs, not a DOCX/);
  assert.equal(ok("docx", { to: "pdf", actions: ["enhance"] }), true, "fine once it's a PDF");
  assert.match(why("pdf", { to: "docx", actions: ["enhance"] }), /not a DOCX/);
  assert.match(why("mp3", { actions: ["enhance"] }), /not an MP3/);
  assert.match(why("wav", { actions: ["shrink"] }), /not a WAV/);
});

test("a conversion to the same type, or an impossible one, is refused", () => {
  assert.match(why("pdf", { to: "pdf" }), /already a PDF/);
  assert.match(why("mp3", { to: "docx" }), /Can't make/);
  assert.match(why("jpg", { to: ["png", "webp"] }), /One conversion at a time/);
});

test("capabilities lists every step in run order", () => {
  const c = capabilities();
  assert.deepEqual(c.order, ["enhance", "shrink", "strip"]);
  for (const a of c.order) assert.ok(c.supports[a].length && c.worksOn[a] && c.labels[a]);
});
