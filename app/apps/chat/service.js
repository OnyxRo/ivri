// Ask, main process side: Claude chat over the official SDK, streamed into
// the panel as events.
//
//   send({ chatId, text, scope }) -> { requestId, chatId }
//   events: "delta" { requestId, chatId, text }, "done" { requestId, chatId, stopReason },
//           "error" { requestId, chatId, message }
//
// Chats are kept here, not in the panel, so an answer keeps streaming into
// its chat (and gets saved) after the panel closes, and history survives
// restarts. chats() lists them, chat(id) and latest() return one.
// send({ messages }) without a chat still works for one-off questions.
//
// The API key comes from the "claude.apiKey" setting, or ANTHROPIC_API_KEY.
// It's never sent to the renderer and never logged.
// The SDK is big (about 6 seconds to load right after a reboot) and only the
// API engine uses it, so it loads on first use instead of at startup
let sdk = null;
const Anthropic = () => sdk || (sdk = require("@anthropic-ai/sdk"));
const { hasPreviousChat } = require("../../core/startup");

const SYSTEM = [
  "You are the assistant inside Ivri, a quiet overlay on the owner's Windows desktop.",
  "Answer plainly and briefly. Short paragraphs, no headings unless asked, no filler.",
  "The panel is narrow (about 360px), so keep lists short and avoid wide tables.",
].join(" ");

const os = require("os");
const fs = require("fs");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const browser = require("../../core/browser");
const { fetchPageText } = require("../../core/page-text");
const { writeMcpConfig } = require("./mcp");
const { askOnce } = require("./once");
const { fixPrompt, fixResult, runFix } = require("./fix");

// Page scope: the tab you're on in Chrome or Edge (address and title), plus
// the page's text, fetched fresh by Ivri (core/page-text.js) and trimmed to
// about 12,000 characters. A page that needs you signed in comes back as its
// signed-out version; when the text can't be had, the address still goes.
async function pageContext({ activeTab = browser.activeTab, pageText = fetchPageText, withText = true } = {}) {
  let tab = null;
  try { tab = await activeTab(); } catch { return null; }
  if (!tab || !withText || !browser.isWebAddress(tab.url)) return tab;
  try {
    const r = await pageText(tab.url);
    if (r && r.text) return { ...tab, text: r.text };
    return { ...tab, textError: (r && r.error) || "no text" };
  } catch { return tab; }
}

// The page's text as a block for the prompt, or "" without one
function pageBlock(page) {
  if (!page || !page.text) return "";
  return `Text of the page, fetched by Ivri (it may be the signed-out version, and long pages are trimmed):\n<page>\n${page.text}\n</page>`;
}

// ---------- Claude Code engine ----------
// Ask can run the Claude Code you have installed instead of calling the API:
// `claude -p` with streamed JSON output, one session per conversation (the
// first message starts it, later ones resume it). No API key needed; it uses
// whatever Claude Code is signed in with.
const CC_SYSTEM = [
  "You're Jarvis, answering inside Ask, a narrow (360px) chat panel in Ivri on the user's Windows desktop.",
  "Keep answers short and plain, avoid wide tables and long code unless asked.",
  "When asked to open something (a file, folder, app or link), open it: Start-Process in PowerShell, or start/explorer in Bash. Find files with Glob first if you don't know the exact path.",
  `The user's files are mostly under ${os.homedir()} (Downloads, Documents, Desktop, OneDrive).`,
].join(" ");

// Tools Ask may use without asking when the permission mode isn't
// bypassPermissions. The default is bypassPermissions (everything,
// no checks, like the Claude Code tab with nothing held back); the
// claudeCode.permissionMode setting can narrow it back down.
const CC_ALLOWED = [
  "Read", "Glob", "Grep", "WebFetch", "WebSearch", "TodoWrite",
  "PowerShell(Start-Process:*)", "PowerShell(Invoke-Item:*)", "PowerShell(Get-ChildItem:*)",
  "Bash(start:*)", "Bash(explorer:*)", "Bash(ls:*)",
];

function findClaude(configured) {
  if (configured && fs.existsSync(configured)) return configured;
  const local = path.join(os.homedir(), ".local", "bin", "claude.exe");
  if (fs.existsSync(local)) return local;
  try {
    const hit = execFileSync("where", ["claude"], { encoding: "utf8", windowsHide: true }).split("\n").map((l) => l.trim()).find(Boolean);
    if (hit) return hit;
  } catch {}
  return null;
}

// Claude Code never remembers "trust this folder" for the home folder, so running
// it there asked every time. Ask uses its own folder under home instead.
function ccFolder(settings) {
  const set = settings.get("claudeCode.cwd");
  if (set) return set;
  const dir = path.join(os.homedir(), "ivri-assistant");
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}

// Pull what matters out of one line of `claude -p --output-format stream-json`
//   { session } from system/init, { text } for streamed text from the main
//   agent, { tool } when it starts using a tool, { result, isError } at the end
function parseClaudeLine(line) {
  let e;
  try { e = JSON.parse(line); } catch { return null; }
  if (!e || typeof e !== "object") return null;
  if (e.type === "system" && e.subtype === "init") return { session: e.session_id };
  if (e.type === "stream_event" && !e.parent_tool_use_id && e.event) {
    const ev = e.event;
    if (ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta") return { text: ev.delta.text };
    if (ev.type === "content_block_start" && ev.content_block && ev.content_block.type === "tool_use") return { tool: ev.content_block.name };
    if (ev.type === "message_start") return { messageStart: true };
    return null;
  }
  if (e.type === "result") return { result: typeof e.result === "string" ? e.result : "", isError: !!e.is_error, session: e.session_id };
  return null;
}

function scopeNote(scope, page) {
  if (scope !== "page") return "Scope: anything. Treat this as a general question.";
  if (!page) return "Scope: page. The user means the web page they're looking at, but its content isn't available yet. If the question depends on the page, say you can't see it yet and answer what you can.";
  const where = `Scope: page. The user is looking at ${page.title || "a page"} (${page.url}).`;
  return page.text ? `${where}\n\n${pageBlock(page)}` : where;
}

// Keep only well formed turns, alternating, starting with the user
function cleanMessages(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list.slice(-40) : []) {
    if (!m || (m.role !== "user" && m.role !== "assistant")) continue;
    const text = typeof m.content === "string" ? m.content.slice(0, 20000) : "";
    if (!text.trim()) continue;
    if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += "\n\n" + text;
    else out.push({ role: m.role, content: text });
  }
  while (out.length && out[0].role !== "user") out.shift();
  if (!out.length || out[out.length - 1].role !== "user") throw new Error("Nothing to send");
  return out;
}

function friendlyError(err) {
  if (err && err.name === "AbortError") return "Stopped";
  // Only the API engine gets here, so loading the SDK now costs nothing extra
  const Anthropic = sdk || require("@anthropic-ai/sdk");
  if (err instanceof Anthropic.AuthenticationError) return "Claude didn't accept that API key. Check it in settings.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key can't use that model.";
  if (err instanceof Anthropic.NotFoundError) return "That model isn't available. Pick another in settings.";
  if (err instanceof Anthropic.RateLimitError) return "Claude is rate limiting this key. Try again in a minute.";
  if (err instanceof Anthropic.BadRequestError) return `Claude couldn't take that request (${err.message})`;
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Check the connection.";
  if (err instanceof Anthropic.APIError) return `Claude had a problem (${err.status || "no status"})`;
  if (err && err.name === "AbortError") return "Stopped";
  return err && err.message ? err.message : "Something went wrong";
}

function create(ctx, deps = {}) {
  // Test mode (core/testmode.js): a fake terminal and a fake `claude -p`,
  // so no terminal host and no real Claude Code ever start
  const testmode = require("../../core/testmode");
  if (testmode.on) deps = { pty: () => testmode.fakePty(), spawn: testmode.fakeSpawn, ...deps };
  const makeClient = deps.makeClient || ((apiKey) => { const A = Anthropic(); return new (A.default || A)({ apiKey, maxRetries: 2 }); });
  const env = deps.env || process.env;
  // Test mode never reaches the internet, so the page's text is left out there
  const pageDeps = { activeTab: deps.activeTab || browser.activeTab, pageText: deps.pageText || fetchPageText };
  const readPage = () => pageContext({ ...pageDeps, withText: !testmode.on || !!deps.pageText });
  // MCP servers (Datasette, and Google once set up) for every Claude Code
  // session Ask starts, written fresh from the settings each time
  const mcpArgs = () => {
    const file = writeMcpConfig({ get: (k) => ctx.settings.get(k), userData: deps.userData || ctx.userData });
    return file ? ["--mcp-config", file] : [];
  };
  const running = new Map(); // requestId -> stream
  let client = null, clientKey = null;
  let askOpen = false;

  // ---------- Chats ----------
  const MAX_CHATS = 200;
  let chats = (ctx.store && ctx.store.read("chats", { list: [] }).list) || [];
  // An answer that was streaming when Ivri quit can't resume
  for (const c of chats) for (const m of c.messages || []) {
    if (m.streaming) { m.streaming = false; if (!m.content) m.error = "Ivri closed before this answer finished"; }
  }
  let saveTimer = null;
  function save(soon) {
    if (!ctx.store) return;
    clearTimeout(saveTimer);
    if (soon) saveTimer = setTimeout(() => ctx.store.write("chats", { list: chats }), 800);
    else ctx.store.write("chats", { list: chats });
  }
  const findChat = (id) => chats.find((c) => c.id === id);
  const busy = (c) => c.messages.some((m) => m.streaming);
  const summary = (c) => ({ id: c.id, title: c.title, updated: c.updated, scope: c.scope, busy: busy(c), turns: c.messages.length });
  const copy = (c) => (c ? JSON.parse(JSON.stringify({ id: c.id, title: c.title, updated: c.updated, scope: c.scope, messages: c.messages })) : null);
  const byRequest = new Map(); // requestId -> { chat, answer }

  // Every stream event goes through here: it lands in its chat, then the panel
  function emit(type, payload) {
    const t = byRequest.get(payload.requestId);
    if (t) {
      const a = t.answer;
      if (type === "delta") { a.content += payload.text; t.chat.updated = Date.now(); save(true); }
      else {
        a.streaming = false;
        if (type === "error") a.error = payload.message;
        else if (payload.stopReason === "stopped" && !a.content) a.error = "Stopped";
        else if (payload.stopReason === "max_tokens") a.error = "The answer was cut off at the length limit";
        byRequest.delete(payload.requestId);
        t.chat.updated = Date.now();
        save();
      }
      payload = { ...payload, chatId: t.chat.id };
    }
    ctx.emit(type, payload);
  }

  ctx.on("core:panel", (p) => { if (p && p.id === "chat") askOpen = !!p.open; });

  function apiKey() {
    const fromSettings = ctx.settings.get("claude.apiKey");
    if (fromSettings) return { key: fromSettings, source: "settings" };
    if (env.ANTHROPIC_API_KEY) return { key: env.ANTHROPIC_API_KEY, source: "env" };
    return { key: "", source: null };
  }

  function getClient() {
    const { key } = apiKey();
    if (!key) return null;
    if (!client || clientKey !== key) { client = makeClient(key); clientKey = key; }
    return client;
  }

  async function run(requestId, messages, scope) {
    const c = getClient();
    if (!c) { emit("error", { requestId, message: "Add a Claude API key in settings first" }); return; }
    const model = ctx.settings.get("claude.model");
    const params = {
      model,
      max_tokens: ctx.settings.get("claude.maxTokens"),
      system: `${SYSTEM}\n\n${scopeNote(scope, scope === "page" ? await readPage() : null)}`,
      messages,
    };
    let stream;
    try {
      // Refusal fallback (beta): the API retries a declined request on the
      // model it recommends. Off with the "claude.fallbacks" setting.
      stream = ctx.settings.get("claude.fallbacks")
        ? c.beta.messages.stream({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
        : c.messages.stream(params);
      running.set(requestId, stream);
      ctx.log.info("chat request", { requestId, model, scope, turns: messages.length });
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          emit("delta", { requestId, text: event.delta.text });
        }
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === "refusal") {
        emit("error", { requestId, message: "Claude declined to answer that" });
      } else {
        emit("done", { requestId, stopReason: final.stop_reason, model: final.model });
        if (!askOpen) ctx.notify.set("answer ready");
      }
      ctx.log.info("chat done", { requestId, stop: final.stop_reason, out: final.usage && final.usage.output_tokens });
    } catch (err) {
      const aborted = (stream && stream.aborted) || (err && err.name === "APIUserAbortError");
      emit(aborted ? "done" : "error", aborted ? { requestId, stopReason: "stopped" } : { requestId, message: friendlyError(err) });
      if (!aborted) ctx.log.warn("chat failed", { requestId, error: err && err.message, status: err && err.status });
    } finally {
      running.delete(requestId);
    }
  }

  // One Claude Code session per chat (kept on the chat), so going back to an
  // older chat resumes its own session
  const oneOff = { ccSession: null };
  const spawnImpl = deps.spawn || spawn;
  // Error notifications being worked on, by notification group
  const fixing = new Map();

  // Says in Notifications how a Resolve went
  function report(title, outcome) {
    const r = fixResult({ title, ...outcome });
    ctx.log.info("resolve: done", { title: r.title });
    ctx.call("notify", "post", { kind: "fix", title: r.title, body: r.body, group: "fix" }, { popup: true }).catch((err) => {
      ctx.log.warn("resolve: couldn't post the answer", { error: err.message });
    });
  }

  // Starting Claude Code takes 5 to 12 seconds on this laptop, so chats
  // (the send method) keep it running: `claude -p --input-format stream-json` reads one user
  // message per line and stays up between turns. A spare one is started when
  // `warm` is called, so a new chat answers in about a second, and each
  // chat keeps its own process for follow-ups. Idle ones end after 10 minutes.
  const CC_IDLE_MS = 10 * 60 * 1000;
  const CC_MAX_LIVE = 2; // chats with a process kept, besides the spare
  let spare = null;
  const live = new Map(); // holder (chat) -> proc
  // Found once (findClaude may run `where`, which blocks for a moment)
  let exeCache = null;
  function ccExe() {
    if (testmode.on) return "claude";
    const set = ctx.settings.get("claudeCode.path");
    if (!exeCache || exeCache.set !== set || !exeCache.path) exeCache = { set, path: findClaude(set) };
    return exeCache.path;
  }
  function ccArgs(resume) {
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--append-system-prompt", CC_SYSTEM];
    if (resume) args.push("--resume", resume);
    args.push(...mcpArgs());
    const model = ctx.settings.get("claudeCode.quickModel");
    if (model && model !== "default") args.push("--model", model);
    const mode = ctx.settings.get("claudeCode.permissionMode");
    if (mode && mode !== "default") args.push("--permission-mode", mode);
    if (mode !== "bypassPermissions" && mode !== "plan") args.push("--allowedTools", CC_ALLOWED.join(","));
    return args;
  }
  // A process started under other settings is thrown away, not reused
  const ccKey = () => JSON.stringify([ctx.settings.get("claudeCode.permissionMode"), ctx.settings.get("claudeCode.quickModel"), ccFolder(ctx.settings), ccExe()]);
  const alive = (p) => p && !p.dead;

  function ccSpawn(resume) {
    const exe = ccExe();
    if (!exe) throw new Error("Claude Code isn't installed on this PC. Switch Ask to the Claude API in settings.");
    const child = spawnImpl(exe, ccArgs(resume), { cwd: ccFolder(ctx.settings), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const proc = { child, key: ccKey(), dead: false, err: "", onLine: null, onEnd: null, idle: null };
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        const p = parseClaudeLine(line);
        if (p && proc.onLine) proc.onLine(p);
      }
    });
    child.stderr.on("data", (d) => { proc.err += d; if (proc.err.length > 4000) proc.err = proc.err.slice(-4000); });
    const end = (code, error) => {
      if (proc.dead) return;
      proc.dead = true;
      clearTimeout(proc.idle);
      if (spare === proc) spare = null;
      for (const [h, p] of live) if (p === proc) live.delete(h);
      if (proc.onEnd) proc.onEnd(code, error);
    };
    child.on("error", (e) => end(null, e));
    child.on("close", (code) => end(code));
    if (child.stdin.on) child.stdin.on("error", () => {});
    proc.idleKill = () => { clearTimeout(proc.idle); proc.idle = setTimeout(() => ccKill(proc), CC_IDLE_MS); };
    proc.idleKill();
    return proc;
  }
  function ccKill(proc) {
    if (!proc || proc.dead) return;
    const pid = proc.child.pid;
    if (pid) { try { execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true }); return; } catch {} }
    try { proc.child.kill(); } catch {}
  }
  // A spare process for the next new chat (`warm` called, or one just used)
  let warmTimer = null;
  function warmSpare(delay = 0) {
    if (testmode.on || engine() !== "claude-code") return false;
    if (alive(spare) && spare.key === ccKey()) return true;
    clearTimeout(warmTimer);
    warmTimer = setTimeout(() => {
      if (alive(spare) && spare.key === ccKey()) return;
      ccKill(spare);
      try { spare = ccSpawn(null); ctx.log.info("spare claude code warmed"); } catch { spare = null; }
    }, delay);
    return true;
  }
  // The process for this chat: its own if still up, else the spare for a new
  // chat, else a new one resuming the chat's session
  function ccProcFor(holder) {
    const key = ccKey();
    let proc = live.get(holder);
    if (alive(proc) && proc.key === key && !proc.onLine) return { proc, warm: true };
    if (proc) { live.delete(holder); ccKill(proc); }
    if (!holder.ccSession && alive(spare) && spare.key === key) {
      proc = spare; spare = null;
      warmSpare(5000); // another spare once this answer is under way
      return { proc, warm: true };
    }
    return { proc: ccSpawn(holder.ccSession), warm: false };
  }

  async function runClaudeCode(requestId, messages, scope, holder = oneOff) {
    if (messages.length === 1) {
      holder.ccSession = null;
      holder.pageSent = null;
      const old = live.get(holder);
      if (old) { live.delete(holder); ccKill(old); }
    }
    let prompt = messages[messages.length - 1].content;
    if (scope === "page") {
      const page = await readPage();
      // The text goes once per page per session: a follow-up about the same
      // page doesn't send it again, since the resumed session already has it
      const fresh = !!(page && page.text && holder.pageSent !== page.url);
      if (fresh) holder.pageSent = page.url;
      prompt = page
        ? `(I'm looking at "${page.title || page.url}" at ${page.url} in ${page.browser === "edge" ? "Edge" : "Chrome"}. Questions may be about that page.)${fresh ? "\n\n" + pageBlock(page) : ""}\n\n${prompt}`
        : `(I asked about the page I'm on, but no Chrome or Edge tab was found.)\n\n${prompt}`;
    }

    let proc, warm;
    try {
      ({ proc, warm } = ccProcFor(holder));
    } catch (err) {
      emit("error", { requestId, message: err.message.startsWith("Claude Code isn't") ? err.message : `Couldn't start Claude Code (${err.message})` });
      return;
    }
    live.set(holder, proc);
    // Keep only the most recent chats' processes
    if (live.size > CC_MAX_LIVE) for (const [h, p] of [...live].slice(0, live.size - CC_MAX_LIVE)) { if (!p.onLine) { live.delete(h); ccKill(p); } }
    clearTimeout(proc.idle);

    let stopped = false;
    running.set(requestId, { abort() { stopped = true; ccKill(proc); } });
    ctx.log.info("claude code request", { requestId, scope, resume: !!holder.ccSession, warm });

    let sawText = false, needBreak = false, finished = false;
    const finish = (payload, type) => {
      if (finished) return;
      finished = true;
      running.delete(requestId);
      proc.onLine = null; proc.onEnd = null;
      if (!proc.dead) proc.idleKill();
      emit(type, payload);
      ctx.log.info("claude code done", { requestId, type });
    };
    proc.onLine = (p) => {
      if (p.session) { holder.ccSession = p.session; save(true); }
      if (p.messageStart && sawText) needBreak = true;
      if (p.tool) needBreak = sawText;
      if (p.text) {
        emit("delta", { requestId, text: (needBreak ? "\n\n" : "") + p.text });
        sawText = true; needBreak = false;
      }
      if (p.result !== undefined) {
        if (p.isError) finish({ requestId, message: p.result || "Claude Code stopped with an error" }, "error");
        else {
          if (!sawText && p.result) emit("delta", { requestId, text: p.result });
          finish({ requestId, stopReason: "end_turn", model: "Claude Code" }, "done");
          if (!askOpen) ctx.notify.set("answer ready");
        }
      }
    };
    proc.onEnd = (code, error) => {
      if (stopped) return finish({ requestId, stopReason: "stopped" }, "done");
      if (error) return finish({ requestId, message: `Couldn't run Claude Code (${error.message})` }, "error");
      const tail = proc.err.trim().split("\n").map((l) => l.trim()).filter(Boolean).slice(-1)[0];
      finish({ requestId, message: tail || `Claude Code exited (${code})` }, "error");
    };
    proc.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: prompt }] } }) + "\n");
  }

  const engine = () => ctx.settings.get("chat.engine");

  // ---------- Claude Code terminal ----------
  // The real interactive Claude Code in a pseudo terminal, shown in the panel
  // with xterm.js. It keeps running while the panel is closed; reopening
  // replays what it printed. Being the real thing, it asks before editing,
  // runs your hooks (the usage guard), subagents, shells and slash commands.
  const TERM_MAX = 400000;
  // Same Claude Code as anywhere else, plus this note so the session in this
  // tab knows it's the IVRI assistant and part of the IVRI workflow.
  const IVRI_TAB_PROMPT = [
    "You are running inside Ivri, in the Claude Code tab of the Ask panel (the IVRI assistant). This session is part of the IVRI workflow system.",
    "IVRI is the user's personal dashboard for Windows: the Ivri overlay (capsule rail with People, Bookmarks, Files, Ask and other apps), and Ivri Home.",
    `The code is at ${path.join(__dirname, "..", "..", "..")}. Read its app/ARCHITECTURE.md before changing Ivri.`,
    "Your terminal runs in its own process (electron.exe running app\\core\\term-host.js), so restarting Ivri leaves this session running and the new Ivri reconnects to it. To restart Ivri, stop the wscript.exe running ivri.vbs and the main electron.exe for this copy of Ivri (never the one running term-host.js, that is you), then start it from the Start menu shortcut Ivri.lnk.",
    `To work websites, Windows apps or accounts on this PC, first run: node "${path.join(__dirname, "..", "..", "scripts", "infra.js")}" (every tool, and whether it's ready), then the same with "start" for the rules or "show <id>" for how to install and use one. Use the fastest ready tool that fits. If a task needs one that isn't ready, say in a line what you would install, and set it up once the user agrees.`,
  ].join(" ");
  let term = null; // { p, buffer }
  let termStarted = false;
  // The real terminal runs in core/term-host.js, its own process, so
  // restarting or updating Ivri leaves Claude Code running. Tests pass a
  // plain in-process pty instead.
  let pipe = null, attached = Promise.resolve();
  if (!deps.pty) {
    const tc = require("../../core/term-client");
    let ud = "";
    try { ud = require("electron").app.getPath("userData"); } catch {}
    pipe = tc.pipeName(ud);
    attached = tc.attach(pipe).then((t) => {
      if (!t || term) return;
      termStarted = true;
      term = t;
      wireTerm(t);
      ctx.log.info("claude code terminal reattached after restart");
    }).catch(() => {});
  }
  const ptyImpl = deps.pty || (() => ({ spawn: require("../../core/term-client").makeSpawn({ pipe, log: ctx.log }) }));
  function wireTerm(t) {
    // A session replaced by termRestart may still print or exit late; only
    // the current one reaches the panel
    t.p.onData((d) => { if (term !== t) return; t.lastData = Date.now(); t.buffer = (t.buffer + d).slice(-TERM_MAX); ctx.emit("tdata", { data: d }); });
    t.p.onExit(({ exitCode }) => {
      if (term !== t) return;
      term = null;
      ctx.emit("texit", { code: exitCode });
      ctx.log.info("claude code terminal ended", { code: exitCode });
    });
  }
  function termStart({ cols = 80, rows = 24, resume = false } = {}) {
    if (term) return { running: true, buffer: term.buffer };
    const exe = testmode.on ? "claude" : findClaude(ctx.settings.get("claudeCode.path"));
    if (!exe) throw new Error("Claude Code isn't installed on this PC");
    const cwd = ccFolder(ctx.settings);
    const args = ["--append-system-prompt", IVRI_TAB_PROMPT, ...mcpArgs()];
    // The first start after launch picks up the last chat in this folder;
    // starting again after /exit begins a new one
    if (resume) args.push("--resume"); // opens the picker of old chats
    else if (!termStarted && ctx.settings.get("claudeCode.continue") && hasPreviousChat(cwd)) args.push("--continue");
    termStarted = true;
    const p = ptyImpl().spawn(exe, args, {
      name: "xterm-256color", cols: Math.max(20, cols | 0), rows: Math.max(5, rows | 0), cwd,
      env: { ...process.env, COLORTERM: "truecolor", IVRI_ASSISTANT: "1" },
    });
    const t = { p, buffer: "" };
    term = t;
    wireTerm(t);
    ctx.log.info("claude code terminal started", { cwd, continued: args.includes("--continue") });
    return { running: true, buffer: "" };
  }
  function termStop() { if (term) { try { term.p.kill(); } catch {} term = null; } }

  // ---------- Voice into the Claude Code tab ----------
  // a dictation app streams each spoken phrase as start/partial/final. The words are
  // typed into Claude Code's prompt: each
  // update backspaces to where it differs from what was typed and types the
  // rest. A pause never sends anything; the next phrase carries on in the same
  // prompt. Saying "send this message" sends it right there (the command
  // itself isn't typed), and anything said after it starts the next message.
  let liveTyped = "";   // what this phrase has typed into the prompt
  let liveUsed = 0;     // characters of this phrase already sent as messages
  let livePrefix = "";  // a space when the prompt already holds an earlier phrase
  let unsent = false;   // the prompt holds dictated words that weren't sent
  let liveText = "";    // the open phrase's latest text from a dictation app
  function liveToTerm({ state, text } = {}) {
    if (state === "start") {
      liveTyped = ""; liveUsed = 0;
      livePrefix = unsent ? " " : "";
      if (!term) { try { termStart(); } catch (err) { ctx.log.warn("voice: terminal didn't start", { error: err.message }); } }
      return;
    }
    if (!term) return;
    if (state === "cancel") {
      const out = liveDiff(liveTyped, "");
      if (out) term.p.write(out);
      liveTyped = ""; liveUsed = 0;
      return;
    }
    liveText = String(text || "").replace(/\s*[\r\n]+\s*/g, " ");
    // Past what was already sent, the mark ending it belongs to that message
    let rest = liveUsed ? liveText.slice(liveUsed).replace(/^[\s.,;:!?]+/, "") : liveText;
    for (;;) {
      const cmd = findSendCommand(rest);
      const words = cmd ? cmd.before : rest.trim();
      const next = words ? livePrefix + words : "";
      const out = liveDiff(liveTyped, next);
      if (out) term.p.write(out);
      liveTyped = next;
      if (!cmd) break;
      if (liveTyped || unsent) term.p.write("\r");
      liveUsed += cmd.end; rest = rest.slice(cmd.end);
      liveTyped = ""; livePrefix = ""; unsent = false;
    }
    if (liveTyped) unsent = true;
    if (state === "final") { liveTyped = ""; liveUsed = 0; }
  }
  // Enter typed by hand sends what's in the prompt, dictated words included.
  // a dictation app keeps a phrase open across short pauses, so words still to come in
  // it start after what was just sent.
  function noteTyped(data) {
    if (!/\r/.test(data)) return;
    unsent = false;
    if (liveTyped) { liveUsed = liveText.length; liveTyped = ""; livePrefix = ""; }
  }
  ctx.on("chat:live", liveToTerm);

  // ---------- Text from elsewhere into the prompt ----------
  // Keys typed on Home, the voice button and talk to Ask. Claude Code takes
  // several seconds to start, so the text waits until its prompt is drawn (a
  // ruled line, or output gone quiet), and keys typed by hand meanwhile wait
  // behind it so everything lands in order.
  const saying = []; // { text, send } still to go in
  let sayRun = null, heldKeys = "";
  const promptReady = (t) => /\u2500{10}/.test(t.buffer) || (!!t.buffer && Date.now() - (t.lastData || 0) > 1500);
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  async function sayAll() {
    try {
      await null; // so sayRun is set before this can finish and clear it
      while (saying.length) {
        const t = term;
        if (!t) throw new Error("Claude Code isn't running");
        for (const end = Date.now() + 20000; term === t && !promptReady(t) && Date.now() < end;) await pause(100);
        if (term !== t) continue; // replaced while waiting: the new one gets it
        const { text, send } = saying.shift();
        const out = (send && unsent ? " " : "") + text;
        if (out) { t.p.write(out); unsent = true; }
        // In one piece with the text, Enter would count as part of a paste
        if (send) { await pause(150); if (term === t) { t.p.write("\r"); noteTyped("\r"); } }
      }
    } finally {
      saying.length = 0; sayRun = null;
      const keys = heldKeys; heldKeys = "";
      if (keys && term) { noteTyped(keys); term.p.write(keys); }
    }
  }

  let seq = 0;
  return {
    // Ivri closing or restarting: let go of Claude Code without ending it.
    // The next Ivri reconnects (the host ends it after 30 minutes alone).
    stop() {
      for (const s of running.values()) { try { s.abort(); } catch {} }
      clearTimeout(warmTimer);
      ccKill(spare);
      for (const p of live.values()) ccKill(p);
      if (term && term.p.detach) { term.p.detach(); term = null; } else termStop();
      // A save waiting on its 800 ms timer would be lost when Ivri quits
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; try { save(); } catch {} }
    },
    methods: {
      status() {
        if (engine() === "claude-code") {
          const found = testmode.on || !!findClaude(ctx.settings.get("claudeCode.path"));
          return { engine: "claude-code", hasKey: found, ready: found, model: "Claude Code" };
        }
        const { source } = apiKey();
        return { engine: "api", hasKey: !!source, ready: !!source, keySource: source, model: ctx.settings.get("claude.model") };
      },
      send({ chatId, text, scope, messages } = {}) {
        const requestId = `r${Date.now().toString(36)}${(++seq).toString(36)}`;
        const sc = scope === "page" ? "page" : "anything";
        if (messages) {
          // One-off question, not kept in history
          const clean = cleanMessages(messages);
          if (engine() === "claude-code") runClaudeCode(requestId, clean, sc);
          else run(requestId, clean, sc);
          return { requestId };
        }
        text = String(text || "").trim();
        if (!text) throw new Error("Nothing to send");
        let chat = chatId && findChat(chatId);
        if (chat && busy(chat)) throw new Error("Still answering in this chat");
        if (!chat) {
          const id = typeof chatId === "string" && /^c[a-z0-9]{4,32}$/.test(chatId) ? chatId : `c${Date.now().toString(36)}${(++seq).toString(36)}`;
          chat = { id, title: "New chat", created: Date.now(), updated: Date.now(), scope: sc, messages: [], ccSession: null };
          chats.unshift(chat);
          chats = chats.slice(0, MAX_CHATS);
        }
        if (!chat.messages.length) chat.title = text.replace(/\s+/g, " ").slice(0, 60);
        const history = chat.messages.filter((m) => !m.streaming && !m.error && m.content).map((m) => ({ role: m.role, content: m.content }));
        chat.messages.push({ role: "user", content: text });
        const answer = { role: "assistant", content: "", streaming: true };
        chat.messages.push(answer);
        chat.scope = sc;
        chat.updated = Date.now();
        // Most recent first
        chats = [chat, ...chats.filter((c) => c !== chat)];
        save();
        byRequest.set(requestId, { chat, answer });
        const clean = cleanMessages([...history, { role: "user", content: text }]);
        if (engine() === "claude-code") runClaudeCode(requestId, clean, sc, chat);
        else run(requestId, clean, sc);
        return { requestId, chatId: chat.id };
      },
      // One question, one answer, for other apps .
      // Goes to the engine Ask is set to: the Claude Code on this PC (no
      // tools, nothing saved) or the Claude API with your key. Not a chat.
      async once({ prompt, system, timeoutMs } = {}) {
        prompt = String(prompt || "");
        if (!prompt.trim()) throw new Error("Nothing to send");
        const wait = Math.max(10000, Math.min(10 * 60 * 1000, Number(timeoutMs) || 180000));
        if (engine() === "claude-code") {
          ctx.log.info("claude once", { engine: "claude-code", chars: prompt.length });
          const model = ctx.settings.get("claudeCode.quickModel");
          return askOnce({ exe: ccExe(), prompt, system, model, spawn: spawnImpl, kill: (child) => ccKill({ child, dead: false }), timeoutMs: wait });
        }
        const c = getClient();
        if (!c) throw new Error("Add a Claude API key in Settings first, or switch Ask to Claude Code");
        ctx.log.info("claude once", { engine: "api", chars: prompt.length });
        try {
          const r = await c.messages.create({ model: ctx.settings.get("claude.model"), max_tokens: 4096, ...(system ? { system } : {}), messages: [{ role: "user", content: prompt }] }, { timeout: wait });
          if (r.stop_reason === "refusal") throw new Error("Claude declined to answer that");
          return (r.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
        } catch (err) { throw new Error(friendlyError(err)); }
      },
      // Resolve on an error notification: Claude Code, headless, in the Ivri
      // repo, fixing what broke. Returns as soon as it starts; what it found
      // comes back later as another notification.
      fix(note = {}) {
        const title = String(note.title || "Something in Ivri").slice(0, 160);
        const key = String(note.group || note.key || title);
        if (fixing.has(key)) return { started: false, already: true };
        const exe = ccExe();
        if (!exe) throw new Error("Claude Code isn't installed on this PC");
        const jobId = /^job:(.+)$/.exec(String(note.group || ""))?.[1] || "";
        const prompt = fixPrompt({ title, body: note.body, jobId, at: note.at });
        ctx.log.info("resolve: claude code on it", { key, jobId });
        const done = runFix({ exe, prompt, model: ctx.settings.get("claudeCode.quickModel"), spawn: spawnImpl, kill: (child) => ccKill({ child, dead: false }) });
        fixing.set(key, done);
        done.then(
          (text) => report(title, { text }),
          (err) => report(title, { error: err.message }),
        ).finally(() => fixing.delete(key));
        return { started: true, already: false };
      },
      termStart: async (size) => { await attached; return termStart(size); },
      termState: async () => { await attached; return { running: !!term, buffer: term ? term.buffer : "" }; },
      termWrite(data) {
        if (!term || typeof data !== "string") return !!term;
        // The terminal's own replies (they start with Esc) never wait
        if (sayRun && !data.startsWith("\x1b")) { heldKeys += data; return true; }
        noteTyped(data); term.p.write(data);
        return true;
      },
      async termSay({ text, send = false } = {}) {
        text = String(text || "").replace(/\s*[\r\n]+\s*/g, " ");
        if (send) text = text.trim();
        if (!text) return false;
        saying.push({ text, send: !!send });
        if (!sayRun) sayRun = sayAll();
        await sayRun;
        return true;
      },
      termDebug(note, data) { ctx.log.info("term " + String(note).slice(0, 60), data && typeof data === "object" ? data : {}); return true; },
      termResize(cols, rows) { if (term && cols > 0 && rows > 0) { try { term.p.resize(cols | 0, rows | 0); } catch {} } return !!term; },
      // Wait for the old session's host to go away before starting the new
      // one. Starting at once connected to the dying host, which then sent
      // "ended" to the new session and left the panel at "Press Enter".
      async termRestart(size) {
        await attached;
        const old = term;
        if (old) {
          term = null;
          const gone = old.p.whenGone ? old.p.whenGone() : new Promise((r) => old.p.onExit(r));
          try { old.p.kill(); } catch {}
          await Promise.race([gone, new Promise((r) => setTimeout(r, 4000))]);
        }
        return termStart(size);
      },
      // A question is about to be asked: have Claude Code ready
      warm: () => warmSpare(),
      chats: () => chats.filter((c) => c.messages.length).map(summary),
      chat: (id) => copy(findChat(id)),
      latest: () => copy(chats.find((c) => c.messages.length)),
      cancelChat(chatId) {
        let any = false;
        for (const [rid, t] of byRequest) if (t.chat.id === chatId) { const s2 = running.get(rid); if (s2) { s2.abort(); any = true; } }
        return any;
      },
      deleteChat(chatId) {
        for (const [rid, t] of byRequest) if (t.chat.id === chatId) { const s2 = running.get(rid); if (s2) s2.abort(); byRequest.delete(rid); }
        chats = chats.filter((c) => c.id !== chatId);
        save();
        return true;
      },
      cancel(requestId) {
        const s = running.get(requestId);
        if (!s) return false;
        s.abort();
        return true;
      },
    },
  };
}

// Keystrokes that turn the typed text `was` into `next`: a DEL (\x7f) per
// character past the shared start, then the new tail. Counted in code points.
function liveDiff(was, next) {
  const a = Array.from(was), b = Array.from(next);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return "\x7f".repeat(a.length - i) + b.slice(i).join("");
}

// "send this message" (or "send the message") said at the end of, or in the
// middle of, a dictation. Returns the words before it (without trailing
// punctuation) and where the command ends, or null.
function findSendCommand(text) {
  const m = /(^|[\s,.;:!?])send (?:this|the) message\b[.!?,;:]*/i.exec(text);
  if (!m) return null;
  return { before: text.slice(0, m.index).replace(/[\s,;:]+$/, "").trim(), end: m.index + m[0].length };
}

module.exports = create;
module.exports.findSendCommand = findSendCommand;
module.exports.liveDiff = liveDiff;
module.exports.cleanMessages = cleanMessages;
module.exports.scopeNote = scopeNote;
module.exports.pageContext = pageContext;
module.exports.parseClaudeLine = parseClaudeLine;
