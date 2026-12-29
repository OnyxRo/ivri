const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { EventEmitter } = require("events");
const V = require("../apps/video/video");
const createVideo = require("../apps/video/service");

test("sites get a name and icon; unknown sites fall back to the host", () => {
  assert.equal(V.siteOf("https://www.youtube.com/watch?v=x").name, "YouTube");
  assert.equal(V.siteOf("https://youtu.be/x").icon, "youtube-logo");
  assert.equal(V.siteOf("https://vm.tiktok.com/abc").name, "TikTok");
  assert.equal(V.siteOf("https://x.com/a/status/1").name, "X");
  assert.equal(V.siteOf("https://twitter.com/a/status/1").name, "X");
  assert.deepEqual(V.siteOf("https://vimeo.com/1"), { name: "vimeo.com", icon: "globe-simple", host: "vimeo.com" });
  assert.equal(V.siteOf("not a url"), null);
  assert.equal(V.knownNoVideo("https://claude.ai/chat/1"), true);
  assert.equal(V.knownNoVideo("https://www.youtube.com/watch?v=x"), false);
});

test("yt-dlp arguments: MP4 with H.264 first, a height cap, or MP3 audio", () => {
  const best = V.ytArgs("https://youtu.be/x", { quality: "best", dir: "D:\\dl", ffmpegDir: "C:\\ff" });
  assert.ok(best.includes("--no-playlist"));
  assert.equal(best[best.indexOf("-S") + 1], "res,vcodec:h264,ext:mp4:m4a");
  assert.equal(best[best.indexOf("--merge-output-format") + 1], "mp4");
  assert.equal(best[best.indexOf("--ffmpeg-location") + 1], "C:\\ff");
  assert.equal(best[best.indexOf("-o") + 1], path.join("D:\\dl", "%(title).90B [%(id)s].%(ext)s"));
  assert.deepEqual(best.slice(-2), ["--", "https://youtu.be/x"]);
  const hd = V.ytArgs("https://youtu.be/x", { quality: "720", dir: "D:\\dl" });
  assert.equal(hd[hd.indexOf("-S") + 1], "res:720,vcodec:h264,ext:mp4:m4a");
  assert.ok(!hd.includes("--ffmpeg-location"));
  const audio = V.ytArgs("https://youtu.be/x", { quality: "audio", dir: "D:\\dl" });
  assert.equal(audio[audio.indexOf("--audio-format") + 1], "mp3");
  assert.ok(!audio.includes("--merge-output-format"));
  // An unknown quality is treated as best
  assert.equal(V.ytArgs("u", { quality: "8k", dir: "d" }).includes("res,vcodec:h264,ext:mp4:m4a"), true);
});

test("yt-dlp output lines: progress, the finished file, and finishing steps", () => {
  assert.deepEqual(V.readYtLine("@@500/1000/NA"), { fraction: 0.5 });
  assert.deepEqual(V.readYtLine("@@250/NA/1000.0"), { fraction: 0.25 });
  assert.deepEqual(V.readYtLine("@@10/NA/NA"), {});
  assert.deepEqual(V.readYtLine("@@FILE C:\\Users\\me\\Downloads\\Clip [abc].mp4"), { file: "C:\\Users\\me\\Downloads\\Clip [abc].mp4" });
  assert.deepEqual(V.readYtLine('[Merger] Merging formats into "x.mp4"'), { stage: "Finishing" });
  assert.equal(V.readYtLine("[youtube] Extracting URL"), null);
});

test("yt-dlp errors in plain words", () => {
  assert.equal(V.ytError("ERROR: Unsupported URL: https://claude.ai/chat/1"), "No video found on that page");
  assert.equal(V.ytError("ERROR: [instagram] abc: Requested content is not available, rate-limit reached or login required"), "That video needs a sign-in, so it can't be downloaded");
  assert.equal(V.ytError("ERROR: [youtube] abc: Video unavailable. This video has been removed"), "That video isn't available");
  assert.equal(V.ytError("ERROR: [twitter] 1: Sign in to confirm"), "That video needs a sign-in, so it can't be downloaded");
  assert.match(V.ytError("ERROR: unable to download video data: HTTP Error 403: Forbidden"), /Updating the downloader/);
  assert.equal(V.ytError(""), "The download stopped without saying why");
});

test("speed: atempo chains below 0.5x, names and ffmpeg arguments", () => {
  assert.equal(V.atempoChain(2), "atempo=2");
  assert.equal(V.atempoChain(0.75), "atempo=0.75");
  assert.equal(V.atempoChain(0.25), "atempo=0.5,atempo=0.5");
  const j = V.speedJob("D:\\dl\\Clip [abc].mp4", 1.5);
  assert.equal(j.out, path.join("D:\\dl", "Clip [abc] (1.5x).mp4"));
  assert.ok(j.args.includes("setpts=PTS/1.5"));
  assert.equal(j.args[j.args.indexOf("-c:v") + 1], "libx264");
  // Changing a sped-up copy again doesn't stack the labels
  assert.equal(V.speedJob("D:\\dl\\Clip (2x).mp4", 0.5).out, path.join("D:\\dl", "Clip (0.5x).mp4"));
  const a = V.speedJob("D:\\dl\\Talk.m4a", 2);
  assert.equal(a.audioOnly, true);
  assert.equal(a.out, path.join("D:\\dl", "Talk (2x).mp3"));
  assert.ok(!a.args.includes("-filter:v"));
  assert.equal(V.validSpeed(0.2), false);
  assert.equal(V.validSpeed(3), true);
});

function video(tab, clip = "") {
  const data = {}, events = [], spawned = [];
  const ctx = {
    store: { read: (k, d) => data[k] || d, write: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } },
    clipboard: { readText: () => clip },
    notify: { set() {}, clear() {} },
    external: { openPath: async () => "", reveal() {} },
    dialog: { open: async () => [] },
    emit: (e, p) => events.push([e, p]),
    log: { info() {}, warn() {} },
  };
  const fakeSpawn = (cmd, args) => {
    spawned.push([cmd, args]);
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => p.emit("close", 1);
    setImmediate(() => { p.stderr.emit("data", "ERROR: Unsupported URL: x\n"); p.emit("close", 1); });
    return p;
  };
  const svc = createVideo(ctx, { activeTab: async () => tab, downloads: () => "D:\\dl", spawn: fakeSpawn, fetch: async () => ({ ok: false, status: 404, headers: new Map(), body: null }) });
  return { svc, data, events, spawned };
}

test("the video you're on: the tab, then a copied link, and pages with no video", async () => {
  let { svc } = video({ url: "https://www.youtube.com/watch?v=x", title: "A clip - YouTube", browser: "chrome" });
  const c = await svc.methods.current();
  assert.deepEqual([c.site, c.icon, c.noVideo, c.from], ["YouTube", "youtube-logo", false, "chrome"]);
  ({ svc } = video(null, "https://www.tiktok.com/@a/video/1"));
  assert.equal((await svc.methods.current()).site, "TikTok");
  ({ svc } = video(null, "hello"));
  assert.equal(await svc.methods.current(), null);
  assert.equal((await svc.methods.quickDownload()).ok, false);
  ({ svc } = video({ url: "https://claude.ai/chat/1", title: "Chat", browser: "chrome" }));
  const r = await svc.methods.quickDownload();
  assert.deepEqual([r.ok, r.message], [false, "No video to download on claude.ai"]);
});

test("prefs are checked, downloads keep normal speed, and a failed download stays until dismissed", async () => {
  const { svc, spawned } = video({ url: "https://www.youtube.com/watch?v=x", title: "A clip", browser: "chrome" });
  assert.deepEqual(svc.methods.setPrefs({ quality: "720", speed: 9 }), { quality: "1080", speed: 1 });
  assert.deepEqual(svc.methods.setPrefs({ speed: 1.5 }), { quality: "1080", speed: 1.5 });
  const r = await svc.methods.quickDownload();
  assert.equal(r.ok, true);
  if (!spawned.length) return; // yt-dlp isn't installed here: the job failed with that message instead
  // Wait for the fake yt-dlp to fail instead of sleeping a fixed time (flaky under load)
  for (let i = 0; i < 400 && !["failed", "done"].includes((svc.methods.jobs()[0] || {}).state); i++) {
    await new Promise((res) => setTimeout(res, 5));
  }
  const [j] = svc.methods.jobs();
  assert.deepEqual([j.state, j.error, j.quality, j.speed], ["failed", "No video found on that page", "1080", 1]);
  assert.ok(spawned[0][1].includes("res:1080,vcodec:h264,ext:mp4:m4a"));
  assert.equal(spawned.length, 1); // no ffmpeg speed pass after it
  svc.methods.remove(j.id);
  assert.equal(svc.methods.jobs().length, 0);
});

test("stopping the service stops a download that is still running", async () => {
  const spawned = [], killed = [];
  const ctx = {
    store: { read: (k, d) => d, write() {} }, clipboard: { readText: () => "" }, notify: { set() {}, clear() {} },
    external: {}, dialog: {}, emit() {}, log: { info() {}, warn() {} },
  };
  const hang = (cmd, args) => {
    spawned.push([cmd, args]);
    const p = new EventEmitter();
    p.pid = 4242; p.stdout = new EventEmitter(); p.stderr = new EventEmitter();
    p.kill = () => { killed.push(cmd); p.emit("close", 1); };
    if (cmd === "taskkill") setImmediate(() => p.emit("close", 0));
    return p;
  };
  const svc = createVideo(ctx, { spawn: hang, downloads: () => "D:\dl", createBridge: () => ({ start: async () => 0, stop() {}, command() {} }) });
  await svc.methods.download({ url: "https://www.youtube.com/watch?v=x" });
  if (!spawned.length) return; // yt-dlp isn't installed here
  svc.stop();
  assert.ok(spawned.some(([c, a]) => c === "taskkill" && a.includes("4242")) || killed.length, "the running yt-dlp was stopped");
  assert.equal(svc.methods.jobs()[0].cancelled, true);
});

test("the Chrome helper listener: extensions only, JSON, and downloads reach the service", async () => {
  const { createBridge } = require("../apps/video/bridge");
  const got = [], hellos = [];
  const b = createBridge({ port: 0, onHello: (h) => hellos.push(h), onDownload: async (d) => { got.push(d); } });
  const port = await b.start();
  const call = (p, { method = "GET", origin, body, type = "application/json" } = {}) => new Promise((resolve, reject) => {
    const req = require("http").request({ host: "127.0.0.1", port, path: p, method, headers: { ...(origin ? { origin } : {}), ...(body ? { "content-type": type } : {}) } }, (res) => {
      let t = ""; res.on("data", (d) => { t += d; }); res.on("end", () => resolve([res.statusCode, JSON.parse(t)]));
    });
    req.on("error", reject); if (body) req.write(body); req.end();
  });
  const ext = "chrome-extension://" + "a".repeat(32);
  try {
    assert.equal((await call("/v1/hello?from=extension&v=1.0.0"))[0], 200);
    assert.equal(hellos[0].version, "1.0.0");
    assert.equal((await call("/v1/download", { method: "POST", origin: "https://evil.example", body: '{"url":"https://x.com/a"}' }))[0], 403);
    assert.equal((await call("/v1/download", { method: "POST", origin: ext, body: '{"url":"https://x.com/a"}', type: "text/plain" }))[0], 415);
    assert.equal((await call("/v1/download", { method: "POST", origin: ext, body: '{"url":"file:///c:/x"}' }))[0], 400);
    assert.equal((await call("/v1/download", { method: "POST", origin: ext, body: '{"url":"https://www.youtube.com/watch?v=x","title":"Clip"}' }))[0], 202);
    assert.deepEqual(got, [{ url: "https://www.youtube.com/watch?v=x", title: "Clip", cookies: null }]);
  } finally { b.stop(); }
});

test("the Chrome helper gets a download id and can follow it until it is saved", async () => {
  const { createBridge } = require("../apps/video/bridge");
  const jobs = { "7": { state: "working", fraction: 0.4, stage: null, error: null, name: null } };
  const b = createBridge({ port: 0, onDownload: async () => ({ ok: true, id: "7" }), onJob: (id) => jobs[id] || null });
  const port = await b.start();
  const call = (p, body) => new Promise((resolve, reject) => {
    const req = require("http").request({ host: "127.0.0.1", port, path: p, method: body ? "POST" : "GET", headers: { origin: "chrome-extension://" + "b".repeat(32), ...(body ? { "content-type": "application/json" } : {}) } }, (res) => {
      let t = ""; res.on("data", (d) => { t += d; }); res.on("end", () => resolve([res.statusCode, JSON.parse(t)]));
    });
    req.on("error", reject); if (body) req.write(body); req.end();
  });
  try {
    assert.deepEqual(await call("/v1/download", "{\"url\":\"https://x.com/a/status/1\"}"), [202, { ok: true, id: "7" }]);
    assert.deepEqual((await call("/v1/job?id=7"))[1], { ok: true, state: "working", fraction: 0.4, stage: null, error: null, name: null });
    jobs["7"] = { state: "done", fraction: 1, stage: null, error: null, name: "clip.mp4" };
    assert.equal((await call("/v1/job?id=7"))[1].state, "done");
    assert.equal((await call("/v1/job?id=nope"))[0], 404);
  } finally { b.stop(); }
});

test("live speed commands reach pages that are polling, and only new ones", () => {
  const { createBridge } = require("../apps/video/bridge");
  let t = 1000;
  const b = createBridge({ port: 0, now: () => t });
  const first = b.poll(null);
  assert.deepEqual(first.cmds, []);
  b.command({ type: "speed", value: 1.5 });
  const r = b.poll(first.seq);
  assert.deepEqual(r.cmds, [{ type: "speed", value: 1.5, seq: 1 }]);
  assert.deepEqual(b.poll(r.seq).cmds, []);
  b.command({ type: "nudge", by: 0.1 });
  t += 6000; // too old for a page that polls late
  assert.deepEqual(b.poll(r.seq).cmds, []);
});

test("links straight to a video file are saved as files, with a sensible name", async () => {
  const V = require("../apps/video/video");
  assert.equal(V.isFileLink("https://cdn.example.com/a/ivri-ui-animations.mp4?sig=x"), true);
  assert.equal(V.isFileLink("https://www.youtube.com/watch?v=1"), false);
  assert.equal(V.fileNameFor("https://x.example/dl?id=3", 'attachment; filename="ivri-ui-animations.mp4"', "video/mp4"), "ivri-ui-animations.mp4");
  assert.equal(V.fileNameFor("https://x.example/get", "", "video/webm"), "get.webm");
  assert.equal(path.basename(V.uniquePath("D:\dl", "clip.mp4", (p) => p.endsWith("clip.mp4"))), "clip (2).mp4");

  const fs = require("fs"), os = require("os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-video-"));
  const createVideo = require("../apps/video/service");
  const data = {};
  const ctx = { store: { read: (k, d) => data[k] || d, write: (k, v) => { data[k] = v; } }, clipboard: { readText: () => "" }, notify: { set() {} },
    external: {}, dialog: {}, emit() {}, log: { info() {}, warn() {} } };
  const body = (async function* () { yield Buffer.from("abc"); yield Buffer.from("def"); })();
  const fakeFetch = async () => ({ ok: true, status: 200, url: "https://cdn.example.com/a/ivri-ui-animations.mp4", headers: new Map([["content-length", "6"], ["content-type", "video/mp4"]]), body });
  const svc = createVideo(ctx, { downloads: () => dir, fetch: fakeFetch, activeTab: async () => null });
  await svc.methods.download({ url: "https://cdn.example.com/a/ivri-ui-animations.mp4" });
  // Until the job finishes (a fixed wait was too short on a busy machine)
  for (let i = 0; i < 400 && !["done", "failed"].includes((svc.methods.jobs()[0] || {}).state); i++) await new Promise((r) => setTimeout(r, 5));
  const [j] = svc.methods.jobs();
  assert.equal(j.state, "done");
  assert.equal(path.basename(j.out), "ivri-ui-animations.mp4");
  assert.equal(fs.readFileSync(j.out, "utf8"), "abcdef");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the command is shown; X and Instagram get the sign-in the Chrome helper sends, and the copy is deleted after", async () => {
  assert.equal(V.commandLine("https://www.youtube.com/watch?v=LSIajCtq1NU"), 'yt-dlp "https://www.youtube.com/watch?v=LSIajCtq1NU"');
  assert.equal(V.commandLine("https://x.com/a/status/1", { cookieJar: true }), 'yt-dlp --cookies <your sign-in from Chrome> "https://x.com/a/status/1"');
  assert.deepEqual(["https://www.instagram.com/reel/A/", "https://x.com/a/status/1", "https://twitter.com/a/status/1", "https://www.youtube.com/watch?v=1"].map(V.wantsCookies), [true, true, true, false]);
  assert.deepEqual(["https://x.com/home", "https://x.com/someone", "https://x.com/a/status/123", "https://twitter.com/a/status/9/video/1", "https://www.youtube.com/"].map(V.xNotAPost), [true, true, false, false, false]);
  const jar = [{ domain: ".x.com", hostOnly: false, path: "/", secure: true, expirationDate: 1900000000.5, name: "auth_token", value: "abc" },
    { domain: ".google.com", path: "/", name: "SID", value: "nope" }];
  const text = V.cookieText(jar, "https://x.com/a/status/1");
  assert.equal(text, "# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tTRUE\t1900000000\tauth_token\tabc\n");
  assert.equal(V.cookieText(jar, "https://www.youtube.com/watch?v=1"), "");

  const fs = require("fs");
  const spawned = [];
  let jarSeen = null;
  const fakeSpawn = (cmd, args) => {
    spawned.push(args);
    const i = args.indexOf("--cookies");
    if (i >= 0) jarSeen = { file: args[i + 1], text: fs.readFileSync(args[i + 1], "utf8") };
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
    setImmediate(() => { p.stderr.emit("data", "ERROR: [twitter] 1: Requested tweet is unavailable, login required\n"); p.emit("close", 1); });
    return p;
  };
  const ctx = { store: { read: (k, d) => d, write() {} }, clipboard: { readText: () => "" }, notify: { set() {} }, external: {}, dialog: {}, emit() {}, log: { info() {}, warn() {} } };
  const svc = createVideo(ctx, { downloads: () => "D:\dl", spawn: fakeSpawn, activeTab: async () => null, fetch: async () => ({ ok: false, headers: new Map() }) });

  await svc.methods.download({ url: "https://x.com/home" });
  assert.equal(spawned.length, 0);
  assert.match(svc.methods.jobs()[0].error, /feed, not a post/);

  await svc.methods.download({ url: "https://x.com/a/status/1", cookieJar: jar });
  if (!spawned.length) return; // yt-dlp isn't installed here
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(jarSeen && /auth_token\tabc/.test(jarSeen.text) && !/SID/.test(jarSeen.text));
  assert.equal(fs.existsSync(jarSeen.file), false);
  assert.equal(spawned[0].includes("--cookies-from-browser"), false);

  await svc.methods.download({ url: "https://x.com/a/status/2" });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(spawned.length, 2);
  assert.equal(spawned[1].includes("--cookies"), false);
  const [j] = svc.methods.jobs();
  assert.equal(j.state, "failed");
  assert.match(j.error, /Ivri button/);
  assert.equal(j.command, 'yt-dlp -S res:1080 "https://x.com/a/status/2"');
});

test("with no Downloads folder handed in, a download still finds one", async () => {
  const spawned = [];
  const fakeSpawn = (cmd, args) => { spawned.push(args); const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {}; setImmediate(() => p.emit("close", 1)); return p; };
  const ctx = { store: { read: (k, d) => d, write() {} }, clipboard: { readText: () => "" }, notify: { set() {} }, external: {}, dialog: {}, emit() {}, log: { info() {}, warn() {} } };
  const svc = createVideo(ctx, { spawn: fakeSpawn, activeTab: async () => null, fetch: async () => ({ ok: false, headers: new Map() }) });
  await svc.methods.download({ url: "https://www.youtube.com/watch?v=x" });
  await new Promise((r) => setTimeout(r, 20));
  const [j] = svc.methods.jobs();
  assert.doesNotMatch(String(j.error), /not a function/);
  if (spawned.length) assert.ok(spawned[0].some((a) => /Downloads/i.test(a)));
});

test("the progress number never goes back down", async () => {
  const events = [];
  const fakeSpawn = () => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
    setImmediate(() => { for (const n of [18, 19, 18, 19, 100, 0, 5]) p.stdout.emit("data", "@@" + n + "/100/NA\n"); p.emit("close", 1); });
    return p;
  };
  const ctx = { store: { read: (k, d) => d, write() {} }, clipboard: { readText: () => "" }, notify: { set() {} }, external: {}, dialog: {}, emit: (e, x) => { if (e === "progress" && x.fraction != null) events.push(Math.round(x.fraction * 100)); }, log: { info() {}, warn() {} } };
  const svc = createVideo(ctx, { downloads: () => "D:\dl", spawn: fakeSpawn, activeTab: async () => null, fetch: async () => ({ ok: false, headers: new Map() }) });
  await svc.methods.download({ url: "https://www.youtube.com/watch?v=x" });
  await new Promise((r) => setTimeout(r, 20));
  if (!events.length) return; // yt-dlp isn't installed here
  assert.deepEqual(events, [18, 19, 100]);
});

test("yt-dlp gets node as its JavaScript runtime when one is found", () => {
  assert.ok(!V.ytArgs("u", { dir: "d" }).includes("--js-runtimes"));
  const a = V.ytArgs("u", { dir: "d", jsRuntime: "node:C:\node\node.exe" });
  assert.equal(a[a.indexOf("--js-runtimes") + 1], "node:C:\node\node.exe");
});

test("tab recordings: names, the clock, ffmpeg's arguments and which pieces are taken", () => {
  assert.equal(V.clock(0), "0:00");
  assert.equal(V.clock(83), "1:23");
  assert.equal(V.clock(3725), "1:02:05");
  const when = new Date(2026, 11, 14, 15, 4);
  assert.equal(V.recordName("Claude: a chat / with video?", when), "Claude a chat with video (recorded 2026-12-14 15.04).mp4");
  assert.equal(V.recordName("", when), "Tab recording (recorded 2026-12-14 15.04).mp4");
  assert.equal(V.recordName("Trailing dots...", when), "Trailing dots (recorded 2026-12-14 15.04).mp4");
  const args = V.recordArgs("C:\\t\\in.webm", "D:\\dl\\out.mp4");
  assert.equal(args[args.indexOf("-i") + 1], "C:\\t\\in.webm");
  assert.equal(args[args.length - 1], "D:\\dl\\out.mp4");
  assert.ok(args.join(" ").includes("scale=trunc(iw/2)*2:trunc(ih/2)*2"), "odd tab sizes are made even for yuv420p");
  assert.ok(args.join(" ").includes("-c:v libx264") && args.join(" ").includes("-c:a aac") && args.join(" ").includes("+faststart"));
  const rec = { seq: 2, bytes: 100, started: 0 };
  assert.equal(V.chunkCheck(rec, 2, 10, 1000), null);
  assert.equal(V.chunkCheck(rec, 1, 10, 1000), "again");
  assert.equal(V.chunkCheck(rec, 3, 10, 1000), "a piece of the recording went missing");
  assert.equal(V.chunkCheck(rec, 2, 0, 1000), "empty piece");
  assert.equal(V.chunkCheck(rec, 2, V.RECORD_CHUNK_MAX + 1, 1000), "piece too big");
  assert.equal(V.chunkCheck({ ...rec, bytes: V.RECORD_MAX_BYTES }, 2, 10, 1000), "limit");
  assert.equal(V.chunkCheck(rec, 2, 10, (V.RECORD_MAX_SECONDS + 31) * 1000), "limit");
  assert.equal(V.chunkCheck(rec, NaN, 10, 1000), "bad piece number");
});

test("the Chrome helper's recording reaches Ivri in pieces and becomes an MP4 in Downloads", async () => {
  const fs = require("fs"), os = require("os");
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-rec-dl-")), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-rec-tmp-"));
  const { createBridge } = require("../apps/video/bridge");
  const ctx = { store: { read: (k, d) => d, write() {} }, clipboard: { readText: () => "" }, notify: { set() {} }, external: {}, dialog: {}, emit() {}, log: { info() {}, warn() {} } };
  const ran = [];
  const fakeSpawn = (cmd, args) => {
    ran.push([cmd, args]);
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
    const input = args[args.indexOf("-i") + 1], out = args[args.length - 1];
    setImmediate(() => { fs.writeFileSync(out, "mp4 of " + fs.readFileSync(input, "utf8")); p.stdout.emit("data", "out_time_us=1000000\n"); p.emit("close", 0); });
    return p;
  };
  let bridge = null;
  const svc = createVideo(ctx, { spawn: fakeSpawn, downloads: () => dl, tmpDir: tmp, ffmpeg: "ffmpeg.exe",
    createBridge: (o) => (bridge = createBridge({ ...o, port: 0 })) });
  const port = await bridge.start();
  const call = (p, body, type = "application/json") => new Promise((resolve, reject) => {
    const req = require("http").request({ host: "127.0.0.1", port, path: p, method: "POST", headers: { origin: "chrome-extension://" + "c".repeat(32), "content-type": type } }, (res) => {
      let t = ""; res.on("data", (d) => { t += d; }); res.on("end", () => resolve([res.statusCode, JSON.parse(t)]));
    });
    req.on("error", reject); req.write(body); req.end();
  });
  const bytes = "application/octet-stream";
  try {
    const [st, started] = await call("/v1/record/start", JSON.stringify({ title: "Claude chat", page: "https://claude.ai/chat/1" }));
    assert.equal(st, 200);
    assert.equal(started.maxSeconds, V.RECORD_MAX_SECONDS);
    assert.equal((await call("/v1/record/start", "{}"))[0], 409, "one recording at a time");
    assert.equal(svc.methods.recording().id, started.id);
    assert.equal((await call(`/v1/record/chunk?id=${started.id}&seq=0`, "abc", "application/json"))[0], 415);
    assert.equal((await call(`/v1/record/chunk?id=${started.id}&seq=0`, "abc", bytes))[0], 200);
    assert.equal((await call(`/v1/record/chunk?id=${started.id}&seq=0`, "abc", bytes))[0], 200, "a retried piece isn't written twice");
    assert.equal((await call(`/v1/record/chunk?id=${started.id}&seq=2`, "zzz", bytes))[0], 400, "a missing piece is refused");
    assert.equal((await call(`/v1/record/chunk?id=${started.id}&seq=1`, "def", bytes))[0], 200);
    assert.equal((await call(`/v1/record/chunk?id=nope&seq=0`, "abc", bytes))[0], 404);
    assert.deepEqual(await call("/v1/record/stop", JSON.stringify({ id: started.id })), [200, { ok: true, id: started.id }]);
    assert.equal((await call(`/v1/record/chunk?id=${started.id}&seq=2`, "ghi", bytes))[0], 410, "the helper hears it's over");
    for (let i = 0; i < 400 && svc.methods.jobs()[0].state === "working"; i++) await new Promise((r) => setTimeout(r, 5));
    const [j] = svc.methods.jobs();
    assert.equal(j.state, "done");
    assert.equal(path.dirname(j.out), dl);
    assert.match(path.basename(j.out), /^Claude chat \(recorded \d{4}-\d\d-\d\d \d\d\.\d\d\)\.mp4$/);
    assert.equal(fs.readFileSync(j.out, "utf8"), "mp4 of abcdef");
    assert.equal(fs.readdirSync(tmp).length, 0, "the temporary WebM is deleted");
    assert.equal(ran[0][0], "ffmpeg.exe");
    assert.equal(svc.methods.recording(), null);
  } finally { svc.stop(); fs.rmSync(dl, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("a recording is kept as WebM without ffmpeg, and Cancel throws it away", async () => {
  const fs = require("fs"), os = require("os");
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-rec-dl-")), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivri-rec-tmp-"));
  const ctx = { store: { read: (k, d) => d, write() {} }, clipboard: { readText: () => "" }, notify: { set() {} }, external: {}, dialog: {}, emit() {}, log: { info() {}, warn() {} } };
  let hooks = null;
  const svc = createVideo(ctx, { downloads: () => dl, tmpDir: tmp, ffmpeg: null, createBridge: (o) => { hooks = o; return { start: async () => 0, stop() {}, command() {} }; } });
  try {
    const a = hooks.onRecordStart({ title: "Clip", page: "https://claude.ai/x" });
    await hooks.onRecordChunk(a.id, 0, Buffer.from("webm"));
    await hooks.onRecordStop(a.id);
    const ja = svc.methods.jobs().find((x) => x.id === a.id);
    assert.equal(ja.state, "done");
    assert.match(path.basename(ja.out), /\.webm$/);
    assert.match(ja.note, /ffmpeg/);

    const b = hooks.onRecordStart({ title: "Other" });
    await hooks.onRecordChunk(b.id, 0, Buffer.from("x"));
    svc.methods.cancel(b.id);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(svc.methods.jobs().find((x) => x.id === b.id).error, "Cancelled");
    await assert.rejects(hooks.onRecordChunk(b.id, 1, Buffer.from("y")), (e) => e.status === 404 || e.status === 410);
    assert.equal(fs.readdirSync(tmp).length, 0);
    assert.equal(fs.readdirSync(dl).length, 1);
  } finally { svc.stop(); fs.rmSync(dl, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true }); }
});
