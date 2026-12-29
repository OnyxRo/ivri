// The text of a web page, for Ask's Page scope. core/browser.js knows which
// tab you're on (its address and title); this fetches that address and boils
// the HTML down to readable text, trimmed so it fits in a prompt.
//
// The page is fetched fresh by Ivri, without your browser's cookies, so a
// page that needs you signed in (or sits behind a paywall) comes back as its
// signed-out version. Pages that build everything with scripts may have
// little text; the caller then falls back to the address alone.
const MAX_CHARS = 12000;
const MAX_BYTES = 3 * 1024 * 1024;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "\u2013", mdash: "\u2014", hellip: "...", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', copy: "(c)", reg: "(r)", trade: "(tm)", middot: "·", bull: "·" };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ""; } catch { return ""; }
    }
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

// The biggest <article>, else <main>, else <body>, else the whole thing
function mainPart(html) {
  const pick = (tag) => {
    const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
    let best = "";
    for (let m = re.exec(html); m; m = re.exec(html)) if (m[1].length > best.length) best = m[1];
    return best;
  };
  for (const tag of ["article", "main"]) {
    const part = pick(tag);
    // Only when it holds a real share of the page's text (some sites wrap a
    // teaser in <article> and the story elsewhere)
    if (part && plain(part).length > 600) return part;
  }
  return pick("body") || html;
}

// Tags to blocks of text: block elements become line breaks, the rest is
// dropped, whitespace is tidied
function plain(html) {
  return decodeEntities(String(html)
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|select|button)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|header|footer|aside|form|dialog)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/?(p|div|section|article|main|h[1-6]|ul|ol|li|tr|table|blockquote|pre|figure|figcaption|dd|dt|dl)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<[^>]+>/g, ""))
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Readable text from a page's HTML, at most maxChars long
function htmlToText(html, maxChars = MAX_CHARS) {
  return trim(plain(mainPart(String(html || ""))), maxChars);
}

// Cut at a paragraph or sentence end near the limit, and say it was cut
function trim(text, maxChars = MAX_CHARS) {
  if (text.length <= maxChars) return text;
  let cut = text.lastIndexOf("\n", maxChars);
  if (cut < maxChars * 0.8) cut = text.lastIndexOf(". ", maxChars) + 1;
  if (cut < maxChars * 0.8) cut = maxChars;
  return text.slice(0, cut).trim() + "\n\n[Page text trimmed]";
}

// { text, chars, trimmed } for a web address, or { error }. Never throws.
async function fetchPageText(url, { fetchImpl = globalThis.fetch, maxChars = MAX_CHARS, timeoutMs = 6000 } = {}) {
  if (!/^https?:\/\//i.test(String(url || ""))) return { error: "Only web pages have text to read" };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: ac.signal, redirect: "follow",
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5", "accept-language": "en-US,en;q=0.9" },
    });
    if (!res.ok) return { error: `The page answered ${res.status}` };
    const type = String(res.headers.get("content-type") || "").toLowerCase();
    const isHtml = !type || /html|xml/.test(type);
    if (!isHtml && !/^text\//.test(type)) return { error: `The page is ${type.split(";")[0]}, not text` };
    const body = await readCapped(res, MAX_BYTES);
    const text = isHtml ? htmlToText(body, maxChars) : trim(body.trim(), maxChars);
    if (!text) return { error: "The page had no readable text" };
    return { text, chars: text.length, trimmed: text.endsWith("[Page text trimmed]") };
  } catch (err) {
    return { error: err && err.name === "AbortError" ? "The page took too long" : (err && err.message) || "Couldn't read the page" };
  } finally {
    clearTimeout(timer);
  }
}

// The body as text, stopping after maxBytes
async function readCapped(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== "function") return String(await res.text()).slice(0, maxBytes);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); size += value.length;
    if (size >= maxBytes) { try { await reader.cancel(); } catch {} break; }
  }
  return new TextDecoder("utf-8").decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

module.exports = { htmlToText, fetchPageText, decodeEntities, MAX_CHARS };
