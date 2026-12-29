// One Gmail message (format=full) as the mail reader shows it: headers,
// the body part worth showing, attachments, and the HTML cleaned so it can
// be drawn safely. Pure functions, no Electron or network.
//
// The cleaning is one of three layers. The reader also draws the body in an
// iframe sandboxed without scripts, under a Content-Security-Policy that
// allows no scripts and (until you press Show images) no remote images.
const { headers, sender, threadLink } = require("./mail");

// ---------- Decoding ----------
// Gmail sends part bodies as base64url of the raw bytes
function b64urlBytes(data) {
  return Buffer.from(String(data || "").replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function charsetOf(contentType) {
  const m = String(contentType || "").match(/charset\s*=\s*"?([\w.:-]+)"?/i);
  return m ? m[1].toLowerCase() : "utf-8";
}

function decodeText(data, charset = "utf-8") {
  const bytes = b64urlBytes(data);
  try { return new TextDecoder(charset).decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}

// ---------- Addresses ----------
// "Ann <a@x.org>, "Lee, Bo" <b@y.com>" -> [{ name, addr }, ...]
function addressList(value) {
  const out = [];
  let cur = "", quoted = false, angle = false;
  for (const ch of String(value || "")) {
    if (ch === '"' && !angle) quoted = !quoted;
    else if (ch === "<" && !quoted) angle = true;
    else if (ch === ">" && !quoted) angle = false;
    if (ch === "," && !quoted && !angle) { if (cur.trim()) out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => sender(s)).filter((a) => a.addr || a.name).slice(0, 100);
}

// ---------- Parts ----------
const partHeader = (part, name) => {
  const h = ((part && part.headers) || []).find((x) => String(x.name).toLowerCase() === name);
  return h ? String(h.value) : "";
};

// Walks the MIME tree. The body is the first text/html part that isn't an
// attachment (Gmail's multipart/alternative puts plain text first and HTML
// second), else the first text/plain. Parts with a file name or
// "Content-Disposition: attachment" are attachments; images with a
// Content-ID are kept as inline images for cid: links in the HTML.
function walkParts(payload) {
  const found = { html: null, text: null, attachments: [], inline: [] };
  const visit = (p, depth) => {
    if (!p || depth > 30) return;
    const mime = String(p.mimeType || "").toLowerCase();
    const disp = partHeader(p, "content-disposition").toLowerCase();
    const cid = partHeader(p, "content-id").replace(/^<|>$/g, "").trim();
    const body = p.body || {};
    if (mime.startsWith("multipart/") && Array.isArray(p.parts)) { p.parts.forEach((c) => visit(c, depth + 1)); return; }
    const isFile = !!p.filename || disp.startsWith("attachment");
    if (cid && mime.startsWith("image/") && !disp.startsWith("attachment")) {
      found.inline.push({ cid, mimeType: mime, data: body.data || null, attachmentId: body.attachmentId || null, size: body.size || 0 });
      if (!p.filename) return;
    }
    if (isFile) {
      found.attachments.push({
        filename: cleanFilename(p.filename || "attachment"), mimeType: mime || "application/octet-stream",
        size: body.size || 0, attachmentId: body.attachmentId || null, partId: p.partId || "", cid: cid || "", inline: !!cid && !disp.startsWith("attachment"),
        data: !body.attachmentId && body.data ? body.data : undefined,
      });
      return;
    }
    if (mime === "text/html" && !found.html && body.data) found.html = { data: body.data, charset: charsetOf(partHeader(p, "content-type")) };
    else if (mime === "text/plain" && !found.text && body.data) found.text = { data: body.data, charset: charsetOf(partHeader(p, "content-type")) };
    else if (mime === "message/rfc822" && Array.isArray(p.parts)) p.parts.forEach((c) => visit(c, depth + 1));
  };
  visit(payload, 0);
  return found;
}

// A name that's safe to save as: no folders, no characters Windows refuses
function cleanFilename(name) {
  let n = String(name || "").split(/[\\/]/).pop().replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 150);
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = "attachment" + (n ? "_" + n : "");
  return n;
}

// Files that run something when opened. The reader only offers to save these.
const RISKY = /\.(exe|com|bat|cmd|msi|msp|scr|pif|cpl|vbs|vbe|js|jse|wsf|wsh|hta|ps1|psm1|lnk|reg|jar|appx|msix|iso|img|vhd|vhdx|dll|sys|chm|url|scf|inf|application|gadget)$/i;
const isRisky = (filename) => RISKY.test(String(filename || ""));

// Attachments Claude may read as text when turning an email into a case
const isTextual = (a) => /^text\/(plain|csv|calendar)$/i.test(a.mimeType) || /\.(txt|csv|ics|eml)$/i.test(a.filename);

// ---------- HTML cleaning ----------
// Elements dropped along with everything inside them
const DROP = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "noscript", "template", "title", "svg", "math", "canvas", "audio", "video", "source", "track", "select", "textarea", "option", "datalist",
  "noembed", "noframes", "xmp", "plaintext", "portal", "dialog", "slot"]);
// Elements kept (their attributes filtered). Anything else is unwrapped:
// the tag goes, its text stays.
const KEEP = new Set(["a", "abbr", "address", "b", "bdi", "bdo", "big", "blockquote", "br", "caption", "center", "cite", "code", "col",
  "colgroup", "dd", "del", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr",
  "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup",
  "table", "tbody", "td", "tfoot", "th", "thead", "tr", "tt", "u", "ul", "var", "wbr", "style", "section", "article", "header",
  "footer", "main", "nav", "aside", "time", "picture", "summary", "details"]);
const VOID = new Set(["br", "hr", "img", "col", "wbr"]);
const ATTRS = new Set(["style", "class", "id", "align", "valign", "width", "height", "bgcolor", "color", "border", "cellpadding",
  "cellspacing", "colspan", "rowspan", "dir", "lang", "title", "alt", "face", "size", "start", "type", "summary", "nowrap",
  "background-color", "span", "scope", "headers", "abbr", "datetime", "cite", "reversed", "open"]);

const escAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Entities in an attribute value, decoded so "jav&#x61;script:" is seen for what it is
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp|colon|tab|newline);?/gi, (_, n) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n" }[n.toLowerCase()]));
}
function safeChar(n) { try { return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ""; } catch { return ""; } }

// A link address worth keeping: web, mail and phone links only
function cleanHref(v) {
  const s = decodeEntities(v).replace(/[\x00-\x20\x7f]+/g, "");
  if (/^(https?:|mailto:|tel:)/i.test(s)) return s;
  if (s.startsWith("#")) return null;
  return null;
}
// An image address: web images, small embedded ones, or a cid: part
function cleanSrc(v) {
  const s = decodeEntities(v).replace(/[\x00-\x20\x7f]+/g, "");
  if (/^https?:/i.test(s)) return { src: s, remote: true };
  if (/^data:image\/(png|gif|jpe?g|webp|bmp);base64,[a-z0-9+/=]+$/i.test(s)) return { src: s, remote: false };
  if (/^cid:/i.test(s)) return { src: s, remote: false };
  return null;
}

// CSS from a style attribute or a <style> block, minus the parts that can
// run code or pull in other sheets. Remote url()s are left for the CSP.
function cleanCss(css) {
  let s = decodeCssEscapes(String(css || ""));
  s = s.replace(/\/\*[\s\S]*?\*\//g, "");
  if (/expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|@import|@charset|@namespace/i.test(s)) {
    s = s.replace(/@import[^;]*;?/gi, "").replace(/@charset[^;]*;?/gi, "").replace(/@namespace[^;]*;?/gi, "")
      .replace(/expression\s*\([^)]*\)?/gi, "").replace(/(java|vb)script:/gi, "").replace(/behavior\s*:[^;}]*/gi, "").replace(/-moz-binding[^;}]*/gi, "");
  }
  return s.replace(/<\/?\s*style/gi, "");
}
function decodeCssEscapes(s) {
  return s.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, h) => safeChar(parseInt(h, 16))).replace(/\\(.)/g, "$1");
}

const TAG = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?|\s*\/(?!>))*)\s*(\/?)>/y;
const ATTR = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

// Returns { html, remoteImages }. Only whitelisted elements and attributes
// survive; links open in a new window (the reader sends those to the
// browser); comments, scripts, forms, frames, meta and base tags go.
function sanitizeHtml(input, { maxLength = 1500000 } = {}) {
  let src = String(input || "");
  if (src.length > maxLength) src = src.slice(0, maxLength);
  // Only the body's insides matter; <head> styles are kept separately
  const out = [];
  const stack = [];
  let remoteImages = 0;
  let i = 0;
  const text = (t) => out.push(t.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) { text(src.slice(i)); break; }
    if (lt > i) text(src.slice(i, lt));
    i = lt;
    // Comments, doctype, CDATA, processing instructions: dropped
    if (src.startsWith("<!--", i)) { const e = src.indexOf("-->", i + 4); i = e < 0 ? src.length : e + 3; continue; }
    if (src.startsWith("<!", i) || src.startsWith("<?", i)) { const e = src.indexOf(">", i); i = e < 0 ? src.length : e + 1; continue; }
    TAG.lastIndex = i;
    const m = TAG.exec(src);
    if (!m) { text("<"); i += 1; continue; }
    i = TAG.lastIndex;
    const closing = !!m[1];
    const name = m[2].toLowerCase();
    // Elements whose insides are raw text: skip to their end tag
    if (!closing && (DROP.has(name) || name === "style")) {
      const end = src.toLowerCase().indexOf(`</${name}`, i);
      const inner = end < 0 ? src.slice(i) : src.slice(i, end);
      if (end < 0) i = src.length; else { const gt = src.indexOf(">", end); i = gt < 0 ? src.length : gt + 1; }
      if (name === "style") out.push(`<style>${cleanCss(inner)}</style>`);
      continue;
    }
    if (DROP.has(name)) continue;
    if (!KEEP.has(name)) continue; // unwrap: html, body, head, form, input, button, meta, link, base, unknown tags
    if (closing) {
      if (VOID.has(name)) continue;
      const at = stack.lastIndexOf(name);
      if (at < 0) continue;
      while (stack.length > at) out.push(`</${stack.pop()}>`);
      continue;
    }
    const attrs = [];
    let href = null, imgSrc = null;
    ATTR.lastIndex = 0;
    let a;
    while ((a = ATTR.exec(m[3] || ""))) {
      const an = a[1].toLowerCase();
      const av = a[2] ?? a[3] ?? a[4] ?? "";
      if (an.startsWith("on")) continue;
      if (an === "href" && name === "a") { href = cleanHref(av); continue; }
      if (an === "src" && name === "img") { imgSrc = cleanSrc(av); continue; }
      if (!ATTRS.has(an)) continue;
      if (an === "style") { const css = cleanCss(decodeEntities(av)); if (css.trim()) attrs.push(`style="${escAttr(css)}"`); continue; }
      if (an === "class" || an === "id") { attrs.push(`${an}="${escAttr(decodeEntities(av).replace(/[^\w\s-]/g, "").slice(0, 200))}"`); continue; }
      attrs.push(`${an}="${escAttr(decodeEntities(av).slice(0, 500))}"`);
    }
    if (name === "a") {
      if (href) attrs.unshift(`href="${escAttr(href)}"`, `target="_blank"`, `rel="noopener noreferrer"`);
    }
    if (name === "img") {
      if (!imgSrc) continue;
      if (imgSrc.remote) remoteImages++;
      attrs.unshift(`src="${escAttr(imgSrc.src)}"`);
    }
    out.push(`<${name}${attrs.length ? " " + attrs.join(" ") : ""}>`);
    if (!VOID.has(name)) stack.push(name);
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return { html: out.join(""), remoteImages };
}

// cid: images swapped for the data the message carries, so they show
// without asking Google again. map: cid -> "data:image/png;base64,..."
function inlineCids(html, map) {
  return String(html).replace(/src="cid:([^"]+)"/gi, (all, cid) => {
    const key = decodeEntities(cid).trim();
    return map[key] ? `src="${escAttr(map[key])}"` : 'src=""';
  });
}

// Plain text as HTML: escaped, links clickable, line breaks kept
function textToHtml(t) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const parts = String(t || "").split(/(https?:\/\/[^\s<>"']+)/g);
  return `<div class="ivri-plain">${parts.map((p, k) => (k % 2 ? `<a href="${esc(p.replace(/[.,;:!?)]+$/, ""))}" target="_blank" rel="noopener noreferrer">${esc(p)}</a>` : esc(p))).join("")}</div>`;
}

// Text from cleaned HTML, for Claude and for searching
function htmlToText(html) {
  return decodeEntities(String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d|hr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, ""))
    .replace(/ /g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------- The whole message ----------
function parseMessage(msg) {
  if (!msg || !msg.payload) throw new Error("That email couldn't be read");
  const h = headers(msg);
  const parts = walkParts(msg.payload);
  let html = "", text = "", remoteImages = 0, kind = "empty";
  if (parts.html) {
    const raw = decodeText(parts.html.data, parts.html.charset);
    const s = sanitizeHtml(raw);
    html = s.html; remoteImages = s.remoteImages; kind = "html";
    text = parts.text ? decodeText(parts.text.data, parts.text.charset) : htmlToText(html);
  } else if (parts.text) {
    text = decodeText(parts.text.data, parts.text.charset);
    html = textToHtml(text); kind = "text";
  }
  const date = msg.internalDate ? new Date(Number(msg.internalDate)).toISOString() : (h.date && !isNaN(Date.parse(h.date)) ? new Date(h.date).toISOString() : "");
  return {
    id: msg.id, threadId: msg.threadId || msg.id,
    subject: String(h.subject || "").trim() || "(no subject)",
    from: sender(h.from), replyTo: h["reply-to"] ? sender(h["reply-to"]) : null,
    to: addressList(h.to), cc: addressList(h.cc),
    date, snippet: msg.snippet || "",
    unread: (msg.labelIds || []).includes("UNREAD"),
    kind, html, text: text.slice(0, 200000), remoteImages,
    attachments: parts.attachments.filter((a) => !(a.inline && a.cid && html.includes(`cid:${a.cid}`))).map((a) => ({ ...a, risky: isRisky(a.filename), textual: isTextual(a) })),
    inline: parts.inline,
    link: threadLink(msg.threadId || msg.id),
  };
}

// The page the reader puts in its sandboxed iframe
function framePage(bodyHtml, { images = false } = {}) {
  // Web images held back: their address is parked, so nothing even asks for
  // them (the CSP below would refuse them anyway)
  if (!images) bodyHtml = String(bodyHtml).replace(/<img src="(https?:[^"]*)"/gi, '<img data-held-src="$1"');
  const csp = `default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:${images ? " https: http:" : ""}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<style>html,body{margin:0}body{padding:16px 18px;font:14px/1.5 "Segoe UI",system-ui,sans-serif;color:#202124;background:#fff;word-wrap:break-word;overflow-wrap:anywhere}
img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}.ivri-plain{white-space:pre-wrap;font:14px/1.5 "Segoe UI",system-ui,sans-serif}
a[href]{color:#1a56c4}</style></head><body>${bodyHtml}</body></html>`;
}

module.exports = {
  b64urlBytes, decodeText, charsetOf, addressList, walkParts, cleanFilename, isRisky, isTextual,
  sanitizeHtml, cleanCss, cleanHref, cleanSrc, inlineCids, textToHtml, htmlToText, parseMessage, framePage,
};
