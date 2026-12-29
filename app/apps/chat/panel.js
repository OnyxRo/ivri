// Ask panel: the real interactive Claude Code in a terminal (xterm.js over a
// pseudo terminal in the service), so it can ask before editing, run
// subagents, shells and your hooks. The terminal fills the panel; Old chats and
// New conversation sit in the header. The panel is sticky: it opens locked, so
// it stays open while you use other windows and closes with its X, until you
// unlock it in its header.
(() => {
const call = (method, ...args) => window.ivri.apps.call("chat", method, ...args);

let view = null; // { termData, termExit, dispose } while the panel is mounted

window.ivri?.apps.on("chat", "tdata", (p) => view?.termData(p.data));
window.ivri?.apps.on("chat", "texit", () => view?.termExit());

// xterm.js, loaded the first time the terminal shows
function loadOnce(tag, attrs) {
  return new Promise((resolve, reject) => {
    const el = document.createElement(tag);
    Object.assign(el, attrs);
    el.onload = () => resolve(); el.onerror = () => reject(new Error(`Couldn't load ${attrs.src || attrs.href}`));
    (tag === "link" ? document.head : document.body).appendChild(el);
  });
}
let xtermReady = null;
const ensureXterm = () => xtermReady || (xtermReady = Promise.all([
  loadOnce("link", { rel: "stylesheet", href: "../node_modules/@xterm/xterm/css/xterm.css" }),
  loadOnce("script", { src: "../node_modules/@xterm/xterm/lib/xterm.js" }).then(() => loadOnce("script", { src: "../node_modules/@xterm/addon-fit/lib/addon-fit.js" })),
]));

window.IvriApps.define("chat", {
  async mount(body, ctx) {
    body.classList.add("chat");
    ctx.setTitle("Assistant");
    // Its two buttons sit in the header, so the terminal gets the whole panel
    const tools = body.parentElement.querySelector(".p-head .p-extra");
    tools.innerHTML = `<button class="ibtn" data-resume aria-label="Old chats" title="Old chats"><i class="ph-light ph-clock-counter-clockwise"></i></button>
      <button class="ibtn" data-restart aria-label="New conversation" title="New conversation"><i class="ph-light ph-arrow-clockwise"></i></button>`;
    body.innerHTML = `<div class="term"><div class="term-in"></div></div>`;
    const termBox = body.querySelector(".term");
    // xterm goes in an unpadded inner box: the fit addon measures its parent
    // and ignores the parent's padding, which cut off the bottom status line.
    const termIn = body.querySelector(".term-in");
    // ---------- Claude Code terminal ----------
    let xt = null, fit = null, ro = null, ended = false, fitT = 0;
    // Fit the terminal to the panel and tell Claude Code the new size
    function refit() {
      if (!xt || !termBox.isConnected || !termBox.offsetWidth) return;
      const was = xt.cols + "x" + xt.rows;
      try { fit.fit(); } catch { return; }
      if (xt.cols + "x" + xt.rows !== was) call("termResize", xt.cols, xt.rows).catch(() => {});
    }
    // The replayed screen was drawn at whatever width Claude Code had then.
    // A one-column nudge makes it draw its screen again at this width.
    function repaint() {
      if (!xt) return;
      const cols = xt.cols, rows = xt.rows;
      call("termResize", Math.max(20, cols - 1), rows).catch(() => {});
      setTimeout(() => { if (xt) call("termResize", xt.cols, xt.rows).catch(() => {}); }, 120);
    }
    async function startTerm() {
      ended = false;
      try { await call("termStart", { cols: xt.cols, rows: xt.rows }); }
      catch (err) { xt.write(`\r\n  ${err.message}\r\n`); }
    }
    async function showTerm() {
      await ensureXterm();
      if (!xt) {
        xt = new window.Terminal({
          fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, monospace', fontSize: 11, lineHeight: 1.12,
          cursorBlink: true, scrollback: 5000, allowTransparency: false,
          // Claude Code runs under Windows ConPTY, which rewraps lines itself on
          // a resize. Without this xterm rewraps them too, and the two disagree:
          // cut-off lines and leftover copies of the status rows
          windowsPty: { backend: "conpty", buildNumber: 26100 },
          theme: { background: "#161826", foreground: "#e4e7f5", cursor: "#b5abfc", cursorAccent: "#161826", selectionBackground: "#b5abfc55" },
        });
        fit = new window.FitAddon.FitAddon();
        xt.loadAddon(fit);
        xt.open(termIn);
        try { fit.fit(); } catch {}
        xt.onData((d) => {
          if (ended) { if (d === "\r") startTerm(); return; }
          call("termWrite", d).catch(() => {});
        });
        // Lines Claude starts with "Reminder:" are painted yellow, down to the
        // next blank row. A layer over the text, since Claude Code draws on the
        // alternate screen, where xterm's own decorations don't work.
        const marks = document.createElement("div");
        marks.className = "term-marks";
        xt.element.querySelector(".xterm-screen").appendChild(marks);
        let markT = 0, marked = "";
        const paintMarks = () => {
          markT = 0;
          const b = xt.buffer.active, rows = [];
          let on = false;
          for (let i = 0; i < xt.rows; i++) {
            const s = (b.getLine(b.viewportY + i)?.translateToString(true) || "").trim();
            on = /^(?:[●⏺•*-]\s+)?Reminder: /.test(s) || (on && !!s);
            if (on) rows.push(i);
          }
          const h = marks.parentElement.clientHeight / xt.rows, key = `${h}:${rows}`;
          if (key === marked) return;
          marked = key;
          marks.innerHTML = rows.map((i) => `<i style="top:${i * h}px;height:${h}px"></i>`).join("");
        };
        xt.onRender(() => { if (!markT) markT = setTimeout(paintMarks, 60); });
        // Ctrl+A selects everything typed in Claude Code's input box (the rows
        // between its last two ─ rules). Backspace or Delete then clears it, and
        // typing a character replaces it. Clearing sends enough Backspaces and
        // Deletes to cover the text on both sides of the cursor; extras do nothing.
        let allSel = null; // { count } while Ctrl+A's selection is active
        const isRule = (s) => { const t = s.trim(); return t.length > 10 && (t.match(/─/g) || []).length > t.length * 0.6; };
        function inputBox() {
          const b = xt.buffer.active, rows = [];
          for (let i = b.length - 1; i >= 0 && rows.length < 2; i--) {
            const l = b.getLine(i);
            if (l && isRule(l.translateToString(true))) rows.push(i);
          }
          if (rows.length < 2 || rows[0] - rows[1] < 2) return null;
          const top = rows[1] + 1, bottom = rows[0] - 1;
          let count = 0;
          for (let i = top; i <= bottom; i++) count += b.getLine(i).translateToString(true).length + 1;
          return { top, bottom, count };
        }
        function clearInput() {
          const n = Math.max(allSel ? allSel.count : 0, 20);
          call("termWrite", "\x7f".repeat(n) + "\x1b[3~".repeat(n)).catch(() => {});
        }
        function dropAll() { allSel = null; wordSel = null; xt.clearSelection(); }
        xt.onSelectionChange(() => { if (allSel && !xt.hasSelection()) allSel = null; });

        // Double-click a word in the input box, then type, Backspace or Delete:
        // the word is replaced, the way a browser text box does it. Claude Code
        // owns the mouse, so its own highlight is only for show and typing used
        // to insert at the caret. Here the double-click is read off the screen,
        // the caret (Claude Code keeps the terminal cursor on it) is walked to
        // the end of the word with arrow keys, checking where it lands after
        // each step, and the word is erased with Backspaces.
        let wordSel = null; // { row, start, end } in buffer cells, end exclusive
        const isWordCh = (c) => /[\p{L}\p{N}_'’]/u.test(c);
        function cellAt(ev) {
          const scr = xt.element && xt.element.querySelector(".xterm-screen");
          if (!scr) return null;
          const r = scr.getBoundingClientRect();
          const col = Math.floor((ev.clientX - r.left) / (r.width / xt.cols));
          const row = Math.floor((ev.clientY - r.top) / (r.height / xt.rows));
          if (col < 0 || row < 0 || col >= xt.cols || row >= xt.rows) return null;
          return { col, row: xt.buffer.active.viewportY + row };
        }
        termIn.addEventListener("mousedown", (ev) => { if (ev.detail !== 2) { wordSel = null; if (allSel) dropAll(); } }, true);
        termIn.addEventListener("dblclick", (ev) => {
          wordSel = null;
          const at = cellAt(ev), box = inputBox();
          dbg("dblclick", { at, box, caret: caret(), row: at ? xt.buffer.active.getLine(at.row)?.translateToString(true).slice(0, 80) : null });
          if (!at || !box || at.row < box.top || at.row > box.bottom) return;
          // Work in screen cells, never string offsets: a double-width character
          // earlier on the row (an emoji, a border glyph) shifts every string
          // offset by one, which left the last letter behind ("hello" + a gave "ao").
          const line = xt.buffer.active.getLine(at.row);
          const half = (x) => { const c = line.getCell(x); return !!c && c.getWidth() === 0; }; // right half of a wide character
          const ch = (x) => { const c = line.getCell(x); return c ? c.getChars() : ""; };
          let x0 = at.col;
          while (x0 > 0 && half(x0)) x0--;
          if (!isWordCh(ch(x0) || " ")) return;
          let s = x0, e2 = x0 + Math.max(1, line.getCell(x0).getWidth());
          for (let x = s - 1; x >= 0; x--) { if (half(x)) continue; if (!isWordCh(ch(x) || " ")) break; s = x; }
          while (e2 < xt.cols && isWordCh(ch(e2) || " ")) e2 += Math.max(1, line.getCell(e2).getWidth());
          let letters = 0;
          for (let x = s; x < e2; x++) if (!half(x)) letters++;
          wordSel = { row: at.row, start: s, end: e2, letters };
          dbg("word", wordSel);
          setTimeout(() => { if (wordSel) xt.select(s, at.row, e2 - s); }, 0);
        }, true);
        // Temporary: notes about double-click replace go to the Ivri log
        const dbg = (note, data) => call("termDebug", note, data).catch(() => {});
        const caret = () => { const b = xt.buffer.active; return { row: b.baseY + b.cursorY, col: b.cursorX }; };
        const settle = () => new Promise((res) => {
          let t = setTimeout(done, 150);
          const sub = xt.onCursorMove(() => { clearTimeout(t); t = setTimeout(done, 25); });
          function done() { sub.dispose(); res(); }
        });
        let replacing = false, queued = "";
        async function replaceWord(sel, typed) {
          replacing = true;
          try {
            for (let i = 0; i < 300; i++) {
              const c = caret();
              dbg("step", { i, caret: c, sel });
              if (c.row === sel.row && c.col === sel.end) {
                call("termWrite", "\x7f".repeat(sel.letters) + (typed || "")).catch(() => {});
                return;
              }
              const right = c.row < sel.row || (c.row === sel.row && c.col < sel.end);
              call("termWrite", right ? "\x1b[C" : "\x1b[D").catch(() => {});
              await settle();
              const n = caret();
              if (n.row === c.row && n.col === c.col) break; // the caret didn't move: give up rather than erase the wrong text
            }
            if (typed) call("termWrite", typed).catch(() => {});
          } finally {
            replacing = false;
            if (queued) { call("termWrite", queued).catch(() => {}); queued = ""; }
          }
        }

        // Ctrl+V pastes; Ctrl+C copies when text is selected, otherwise it goes to Claude Code
        xt.attachCustomKeyEventHandler((e) => {
          if (e.type !== "keydown") return true;
          const k = e.key.toLowerCase();
          if (replacing) { // keys typed during the replace are held and sent after it
            if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key.length === 1 || k === "backspace")) queued += k === "backspace" ? "\x7f" : e.key;
            return false;
          }
          if (wordSel && !e.ctrlKey && !e.altKey && !e.metaKey) {
            const sel = wordSel;
            // Esc erases the selection too, like Backspace
            if (k === "backspace" || k === "delete" || k === "escape") { dropAll(); replaceWord(sel, ""); return false; }
            if (e.key.length === 1) { dropAll(); replaceWord(sel, e.key); return false; }
          }
          if (wordSel && e.ctrlKey && !e.shiftKey && k === "v") {
            const sel = wordSel; dropAll();
            e.preventDefault(); // stops the browser's own paste event, which xterm would paste a second time
            navigator.clipboard.readText().then(async (t) => { await replaceWord(sel, ""); xt.paste(t); }).catch(() => {});
            return false;
          }
          if (e.ctrlKey && !e.shiftKey && !e.altKey && k === "a") {
            if (ended) return false;
            const box = inputBox();
            if (box) { xt.selectLines(box.top, box.bottom); allSel = { count: box.count }; }
            else allSel = { count: 500 };
            return false;
          }
          if (allSel && !e.ctrlKey && !e.altKey && !e.metaKey) {
            if (k === "backspace" || k === "delete" || k === "escape") { clearInput(); dropAll(); return false; }
            if (e.key.length === 1) { clearInput(); dropAll(); return true; } // typing replaces
          }
          if (e.ctrlKey && !e.shiftKey && k === "v") {
            if (allSel) { clearInput(); dropAll(); }
            e.preventDefault(); // same: one paste, not two
            navigator.clipboard.readText().then((t) => xt.paste(t)).catch(() => {}); return false;
          }
          if (e.ctrlKey && k === "c" && xt.hasSelection()) { navigator.clipboard.writeText(copied()).catch(() => {}); dropAll(); return false; }
          if ((allSel || wordSel) && !["shift", "control", "alt", "meta"].includes(k)) dropAll();
          return true;
        });
        ro = new ResizeObserver(() => {
          // Hidden, or parked off the page while Ask is closed: measuring then
          // would shrink Claude Code to a sliver
          if (!termBox.isConnected || !termBox.offsetWidth) return;
          // Once the size settles (Ask's slide changes it every frame), so the
          // terminal and Claude Code change width together, once
          clearTimeout(fitT); fitT = setTimeout(refit, 150);
        });
        ro.observe(termBox);
        // Copies paste as normal text: no wrap breaks, indents or double spaces (renderer/copytext.js)
        const copied = () => (window.IvriCopyText ? window.IvriCopyText.clean(xt.getSelection(), xt.cols) : xt.getSelection());
        termBox.addEventListener("copy", (e) => { if (!xt.hasSelection()) return; e.preventDefault(); e.stopPropagation(); e.clipboardData.setData("text/plain", copied()); }, true);
        termBox.addEventListener("mousedown", () => { window.ivri?.focus?.(); setTimeout(() => xt && xt.focus(), 0); });
        const st = await call("termState").catch(() => ({ running: false, buffer: "" }));
        // Resolves once xterm has drawn the replayed screen, so Ask slides out finished
        if (st.running) { await new Promise((r) => xt.write(st.buffer, r)); repaint(); }
        else await startTerm();
      }
      try { fit.fit(); } catch {}
      xt.focus();
    }
    function termData(d) { if (xt) xt.write(d); }
    let refreshedAt = 0;
    function termExit() {
      // Right after Refresh, an end is the old session going away: start again
      // without asking for Enter
      if (xt && Date.now() - refreshedAt < 15000) { refreshedAt = 0; xt.reset(); startTerm(); return; }
      ended = true;
      if (xt) xt.write("\r\n\x1b[90m  Claude Code ended. Press Enter to start it again.\x1b[0m\r\n");
    }
    // Old chats: Claude Code's own session picker (/resume). If it has ended,
    // start it again straight into the picker.
    tools.querySelector("[data-resume]").onclick = async () => {
      if (!xt) return;
      if (ended) { xt.reset(); ended = false; try { await call("termStart", { cols: xt.cols, rows: xt.rows, resume: true }); } catch (err) { xt.write(`  ${err.message}\r\n`); } }
      else call("termWrite", "/resume\r").catch(() => {});
      xt.focus();
    };
    // Refresh starts a fresh conversation without typing /clear into the
    // prompt: the service quietly replaces the Claude Code session with a new
    // one (the old chat stays in Old chats) and the screen starts clean.
    tools.querySelector("[data-restart]").onclick = async () => {
      if (!xt) return;
      xt.reset(); ended = false; refreshedAt = Date.now();
      try { await call("termRestart", { cols: xt.cols, rows: xt.rows }); } catch (err) { xt.write(`  ${err.message}\r\n`); }
      xt.focus();
    };

    // Text from elsewhere (typing on Home, the voice button, a dictation app) goes into
    // Claude Code's prompt; send also presses Enter
    async function say(text, send) {
      await ready;
      if (!xt) return;
      if (ended) { xt.reset(); await startTerm(); }
      await call("termSay", { text, send: !!send }).catch((err) => xt.write(`\r\n  ${err.message}\r\n`));
    }
    function receive(opts = {}) {
      if (opts.send) say(opts.send, true);
      else if (opts.draft) say(opts.draft, false);
      if (xt) xt.focus();
    }
    // a dictation app speaking into Jarvis: the service types the words into the prompt
    ctx.on("live", ({ state }) => { if (state === "start" && xt) xt.focus(); });

    view = { termData, termExit,
      dispose() { try { ro && ro.disconnect(); xt && xt.dispose(); } catch {} } };
    // The overlay waits for this before sliding Ask out, so it arrives drawn
    const ready = showTerm().catch((err) => console.error(err));
    receive(ctx.options || {});
    // Ask stays built while closed (keepAlive); coming back only refits the
    // terminal to the panel and puts the cursor back
    function shown() { if (xt) { refit(); xt.focus(); } }
    return { ready, receive, say, shown,
      term: () => xt && { cols: xt.cols, rows: xt.rows, text: (() => { const b = xt.buffer.active, out = []; for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true)); return out.join("\n"); })() } };
  },
  unmount() { view?.dispose(); view = null; },
});
})();
