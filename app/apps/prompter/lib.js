// Teleprompter logic that needs no Electron: turning .txt, .md and .docx into
// plain paragraphs, word counts and reading time. Shared by the service and
// the panel (the panel loads it as a plain script, so no require here).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PrompterLib = factory();
})(typeof self !== "undefined" ? self : this, function () {

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });
}

// Markdown to plain text for reading aloud: keep the words, drop the markup.
// Headings, list items and quotes become their own paragraphs.
function textFromMarkdown(md) {
  let s = String(md || "").replace(/\r\n?/g, "\n");
  s = s.replace(/^---\n[\s\S]*?\n---\n/, "");                      // front matter
  s = s.replace(/<!--[\s\S]*?-->/g, "");                            // comments
  const out = [];
  let fence = false;
  for (let line of s.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (!fence) {
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(""); continue; } // rule
      const heading = /^\s*#{1,6}\s+/.test(line);
      const item = /^\s*([-*+]|\d+[.)])\s+/.test(line);
      line = line
        .replace(/^\s*#{1,6}\s+/, "").replace(/\s+#+\s*$/, "")
        .replace(/^\s*>\s?/, "")
        .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
        .replace(/^\s*\[[^\]]+\]:\s*\S+.*$/, "")
        .replace(/<[^>]+>/g, "")
        .replace(/(\*\*|__)(.+?)\1/g, "$2")
        .replace(/(\*|_)(?=\S)(.+?)(?<=\S)\1/g, "$2")
        .replace(/~~(.+?)~~/g, "$1")
        .replace(/`([^`]+)`/g, "$1");
      line = decodeEntities(line);
      // A heading or list item stands on its own
      if ((heading || item) && out.length && out[out.length - 1] !== "") out.push("");
      out.push(line);
      if (heading) out.push("");
    } else out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------- .docx ----------
// A .docx is a zip; the words are in word/document.xml. Just enough of a zip
// reader to get one file out (stored or deflated), using the zlib passed in.
function unzipEntry(buf, name, zlib) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("That file isn't a Word document");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (entry === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error("That Word document is packed in a way Ivri can't read");
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

// Paragraphs from word/document.xml: <w:p> is a paragraph, <w:t> its text,
// <w:tab/> a space and <w:br/> a line break
function textFromDocxXml(xml) {
  const body = String(xml).replace(/<w:(del|instrText)\b[\s\S]*?<\/w:\1>/g, "");
  const paras = [];
  for (const m of body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)) {
    let t = "";
    for (const r of m[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>/g)) {
      t += r[1] != null ? decodeEntities(r[1]) : r[2] === "tab" ? " " : "\n";
    }
    paras.push(t.trim());
  }
  return paras.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

function textFromDocx(buf, zlib) {
  const xml = unzipEntry(buf, "word/document.xml", zlib);
  if (!xml) throw new Error("That file isn't a Word document");
  return textFromDocxXml(xml.toString("utf8"));
}

// ---------- Reading ----------
// Paragraphs split on blank lines. Text with no blank lines at all (pasted
// from somewhere that uses single breaks) splits on every line instead.
function paragraphs(text) {
  const s = String(text || "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").trim();
  if (!s) return [];
  const parts = /\n\s*\n/.test(s) ? s.split(/\n\s*\n/) : s.split("\n");
  return parts.map((p) => p.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim()).filter(Boolean);
}

const wordCount = (text) => (String(text || "").match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length;

// Seconds to read `words` at `wpm` words a minute
const readSeconds = (words, wpm = 150) => Math.round((words / Math.max(60, Math.min(300, wpm || 150))) * 60);

function clock(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + ":" + String(s).padStart(2, "0");
}

// A title for a script: its first line, cut at a word near 60 characters
function titleFrom(text, fallback = "Untitled script") {
  const first = paragraphs(text)[0];
  if (!first) return fallback;
  const line = first.split("\n")[0].trim();
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 60).replace(/[,;:.\s]+$/, "") + "…";
}

// Listen reads one piece at a time, and the speech app reads at most 2000
// characters of a piece. A longer paragraph is cut at sentence ends (or, for
// one endless sentence, at a space) so none of it is dropped. Each piece keeps
// the index of its paragraph, for moving the view along.
function speakPieces(paras, max = 1800) {
  const out = [];
  (paras || []).forEach((p, i) => {
    let rest = String(p || "").trim();
    while (rest.length > max) {
      const head = rest.slice(0, max);
      let cut = Math.max(head.lastIndexOf(". "), head.lastIndexOf("? "), head.lastIndexOf("! "), head.lastIndexOf("\n"));
      if (cut < max / 3) cut = head.lastIndexOf(" ");
      if (cut < max / 3) cut = max - 1;
      out.push({ para: i, text: rest.slice(0, cut + 1).trim() });
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) out.push({ para: i, text: rest });
  });
  return out;
}

// What kind of file a name is, for opening
function kindOf(file) {
  const m = /\.(txt|md|markdown|docx)$/i.exec(String(file || ""));
  return m ? (m[1].toLowerCase() === "markdown" ? "md" : m[1].toLowerCase()) : null;
}

// Reading view settings, kept in range
const PREFS = { fontSize: 44, lineWidth: 34, speed: 5, wpm: 150, mirror: false, line: true, countdown: 3, x: null, y: null, w: 720, h: 320 };
function cleanPrefs(p = {}) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, +v)) : d);
  return {
    fontSize: num(p.fontSize, 20, 120, PREFS.fontSize),
    lineWidth: num(p.lineWidth, 16, 80, PREFS.lineWidth),
    speed: num(p.speed, 1, 20, PREFS.speed),
    wpm: num(p.wpm, 60, 300, PREFS.wpm),
    mirror: !!p.mirror,
    line: p.line === undefined ? PREFS.line : !!p.line,
    countdown: num(p.countdown, 0, 10, PREFS.countdown),
    x: p.x == null ? null : num(p.x, -10000, 10000, null),
    y: p.y == null ? null : num(p.y, -10000, 10000, null),
    w: num(p.w, 320, 4000, PREFS.w),
    h: num(p.h, 160, 3000, PREFS.h),
  };
}

// Where the window goes: the saved spot kept on screen, else top center
// (closest to a webcam on top of the screen)
function placeView(prefs, screen) {
  const w = Math.min(prefs.w, screen.w - 16), h = Math.min(prefs.h, screen.h - 16);
  const x = prefs.x == null ? Math.round((screen.w - w) / 2) : Math.min(Math.max(0, prefs.x), screen.w - w);
  const y = prefs.y == null ? 12 : Math.min(Math.max(0, prefs.y), screen.h - h);
  return { x, y, w, h };
}

// The paragraph to jump to from scroll position `pos`, given each
// paragraph's top. Back goes to the start of the current paragraph first,
// unless we're already within `slack` pixels of it.
function jumpTarget(tops, pos, dir, slack = 24) {
  if (!tops.length) return pos;
  let i = 0;
  for (let k = 0; k < tops.length; k++) if (tops[k] <= pos + 1) i = k;
  if (dir > 0) return i + 1 < tops.length ? tops[i + 1] : pos;
  if (pos - tops[i] > slack) return tops[i];
  return tops[Math.max(0, i - 1)];
}

// ---------- Following your voice ----------
// a dictation app streams what it hears while you read (see README.md, Follow my voice).
// The script's words are kept with the paragraph each is in and how far into
// that paragraph it sits (0 to 1), so the view can put that line on the
// reading line.
const NUMBER = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18", nineteen: "19",
  twenty: "20", thirty: "30", forty: "40", fifty: "50", sixty: "60", seventy: "70", eighty: "80", ninety: "90", hundred: "100", percent: "%" };
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’.%-]*/gu;
function speechWord(w) {
  const s = String(w).toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}%]/gu, "");
  return NUMBER[s] || s;
}
const heardWords = (text) => (String(text || "").match(WORD_RE) || []).map(speechWord).filter(Boolean);

function scriptWords(paras) {
  const out = [];
  (paras || []).forEach((p, para) => {
    const ws = heardWords(p);
    ws.forEach((w, k) => out.push({ w, para, at: k / ws.length }));
  });
  return out;
}

// Same word, or close enough that a plural or a tense doesn't lose your place
function sameWord(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  if (n < 4) return false;
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i >= Math.max(4, Math.max(a.length, b.length) - 3);
}

// Where you are: the index of the script word you just said, from what a dictation app
// heard so far in this phrase. Looks from `back` words behind `from` to
// `ahead` words past it, lines up the last `tail` words heard (allowing a
// couple of skipped or extra words), and returns null unless at least `need`
// of them match, ending on the last word heard. Ties go to the nearest spot.
function matchSpoken(words, heard, from = 0, { tail = 6, back = 20, ahead = 80, need = 3 } = {}) {
  const h = heardWords(heard).slice(-tail);
  const enough = Math.min(need, h.length);
  if (!words.length || h.length < 2) return null;
  const last = h[h.length - 1];
  const lo = Math.max(0, from - back), hi = Math.min(words.length - 1, from + ahead);
  let best = null;
  for (let j = lo; j <= hi; j++) {
    if (!sameWord(last, words[j].w)) continue;
    let i = h.length - 2, k = j - 1, score = 1, misses = 0;
    while (i >= 0 && k >= 0 && misses <= 2) {
      if (sameWord(h[i], words[k].w)) { score++; i--; k--; }
      else if (i > 0 && sameWord(h[i - 1], words[k].w)) { i--; misses++; }   // a word said that isn't in the script
      else if (k > 0 && sameWord(h[i], words[k - 1].w)) { k--; misses++; }   // a script word skipped
      else { i--; k--; misses++; }
    }
    const dist = Math.abs(j - from) + (j < from ? 5 : 0); // forward is likelier than back
    if (score >= enough && (!best || score > best.score || (score === best.score && dist < best.dist))) best = { j, score, dist };
  }
  return best ? best.j : null;
}

return { textFromMarkdown, textFromDocx, textFromDocxXml, unzipEntry, decodeEntities, paragraphs, wordCount, readSeconds, clock, titleFrom, kindOf, speakPieces, cleanPrefs, placeView, jumpTarget, PREFS, heardWords, scriptWords, matchSpoken };
});
