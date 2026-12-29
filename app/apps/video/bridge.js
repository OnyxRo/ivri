// The Ivri Video Chrome helper talks to Ivri here (127.0.0.1 only):
//
//   GET  /v1/hello            -> { ok, app: "ivri" }  (the helper says it's installed)
//   POST /v1/download { url, title } -> 202 { ok, id }, Ivri downloads the page's video with yt-dlp
//   GET  /v1/job?id=...       -> { ok, state, fraction, stage, error, name }: how that download is going
//   POST /v1/poll { since, state } -> { seq, cmds }: a page with a video asks
//        for the Ivri panel's newer speed commands and says what's playing
//   POST /v1/record/start { title, page } -> { ok, id, maxSeconds }: the helper starts recording a tab
//   POST /v1/record/chunk?id=...&seq=N (application/octet-stream, up to 16 MB) -> { ok }:
//        the next second or so of that recording, in order
//   POST /v1/record/stop { id } -> { ok, id }: Ivri makes the MP4; follow it with /v1/job
//
// Web pages can't use it: any request whose Origin isn't a browser extension
// is refused, as is another Host or a body over 64 KB (16 MB for a recording's piece).
const http = require("http");

const PORT = 47822;
const MAX_BODY = 64 * 1024; // room for a site's cookies
const MAX_CHUNK = 16 * 1024 * 1024;
const EXT_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

const CMD_TTL = 5000;

function createBridge({ port = PORT, onHello, onDownload, onState, onJob, onRecordStart, onRecordChunk, onRecordStop, log, now = Date.now }) {
  let server = null, bound = null, seq = 0;
  let cmds = [];
  const boot = require("crypto").randomBytes(6).toString("hex"); // a page that polled an earlier Ivri starts over

  // A command for whichever page is playing a video; pages that start
  // polling later don't get old ones
  function command(c) {
    seq += 1;
    cmds.push({ ...c, seq, at: now() });
    cmds = cmds.filter((x) => now() - x.at < CMD_TTL).slice(-20);
    return seq;
  }
  function poll(since) {
    const fresh = cmds.filter((x) => now() - x.at < CMD_TTL);
    return { ok: true, boot, seq, cmds: since == null ? [] : fresh.filter((x) => x.seq > +since).map(({ at, ...c }) => c) };
  }

  function reply(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
    res.end(text);
  }

  function handler(req, res) {
    const host = String(req.headers.host || "");
    if (host !== `127.0.0.1:${bound}` && host !== `localhost:${bound}`) return reply(res, 421, { ok: false, error: "wrong host" });
    const origin = req.headers.origin;
    if (origin && !EXT_ORIGIN.test(origin)) return reply(res, 403, { ok: false, error: "only the Ivri Video helper can use this" });
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/v1/hello") {
      if (url.searchParams.get("from") === "extension" || origin) onHello && onHello({ version: url.searchParams.get("v") || null });
      return reply(res, 200, { ok: true, app: "ivri" });
    }
    if (req.method === "GET" && url.pathname === "/v1/job") {
      const j = onJob && onJob(String(url.searchParams.get("id") || ""));
      return j ? reply(res, 200, { ok: true, ...j }) : reply(res, 404, { ok: false, error: "no such download" });
    }
    const RECORD = /^\/v1\/record\/(start|chunk|stop)$/;
    const rm = url.pathname.match(RECORD);
    if (url.pathname !== "/v1/download" && url.pathname !== "/v1/poll" && !rm) return reply(res, 404, { ok: false, error: "not found" });
    if (req.method !== "POST") return reply(res, 405, { ok: false, error: "use POST" });
    const isChunk = rm && rm[1] === "chunk";
    const type = String(req.headers["content-type"] || "");
    if (isChunk ? !/^application\/octet-stream\b/.test(type) : !/^application\/json\b/.test(type)) return reply(res, 415, { ok: false, error: isChunk ? "send the bytes" : "send JSON" });
    const limit = isChunk ? MAX_CHUNK : MAX_BODY;
    let size = 0, done = false;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit && !done) { done = true; reply(res, 413, { ok: false, error: "too big" }); req.destroy(); }
      else if (!done) chunks.push(c);
    });
    req.on("end", async () => {
      if (done) return;
      const raw = Buffer.concat(chunks);
      // A recording: a failure carries its own status (410 once it's over)
      const recordCall = async (fn, ...args) => {
        if (!fn) return reply(res, 404, { ok: false, error: "not found" });
        try { reply(res, 200, { ok: true, ...((await fn(...args)) || {}) }); }
        catch (e) { reply(res, e.status || 500, { ok: false, error: e.message }); }
      };
      if (isChunk) return recordCall(onRecordChunk, String(url.searchParams.get("id") || ""), Number(url.searchParams.get("seq")), raw);
      let body;
      try { body = JSON.parse(raw.toString("utf8")); } catch { return reply(res, 400, { ok: false, error: "bad JSON" }); }
      if (rm && rm[1] === "start") {
        onHello && onHello({});
        return recordCall(onRecordStart, { title: body && typeof body.title === "string" ? body.title.slice(0, 200) : "", page: body && typeof body.page === "string" ? body.page.slice(0, 500) : "" });
      }
      if (rm) return recordCall(onRecordStop, String((body && body.id) || ""));
      if (url.pathname === "/v1/poll") {
        if (body && body.state && onState) onState(body.state);
        return reply(res, 200, poll(body && body.since));
      }
      if (!body || typeof body.url !== "string" || !/^https?:\/\//i.test(body.url)) return reply(res, 400, { ok: false, error: "That isn't a web address" });
      onHello && onHello({});
      const cookies = Array.isArray(body.cookies) ? body.cookies.slice(0, 100) : null;
      try {
        const r = await onDownload({ url: body.url, title: typeof body.title === "string" ? body.title.slice(0, 200) : "", cookies });
        reply(res, 202, { ok: true, ...(r && r.id ? { id: String(r.id) } : {}) });
      }
      catch (e) { reply(res, 500, { ok: false, error: e.message }); }
    });
  }

  return {
    start() {
      return new Promise((resolve, reject) => {
        server = http.createServer(handler);
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => { bound = server.address().port; log && log.info("video helper listening", { port: bound }); resolve(bound); });
      });
    },
    stop() { if (server) { server.close(); server = null; } },
    get port() { return bound; },
    command,
    poll,
  };
}

module.exports = { createBridge, PORT, EXT_ORIGIN };
