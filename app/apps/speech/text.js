// Text for reading aloud: out of a file, tidied for the ear, and cut into
// pieces Piper reads one at a time. Pure functions except textOf, which reads
// the file (PDFs through the Files panel's PyMuPDF script).
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { execFile } = require("child_process");
const P = require("../prompter/lib");

const KINDS = ["txt", "md", "markdown", "docx", "pdf", "html", "htm"];
const MAX_BYTES = 50 * 1024 * 1024;
const kind = (file) => path.extname(file).slice(1).toLowerCase();

function stripHtml(html) {
  return String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|h\d|li|tr|br)\s*>|<br\s*\/?>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function pdfText(file, { python = "python", script } = {}) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ivri-read-")), "text.txt");
  return new Promise((resolve, reject) => {
    execFile(python, [script, "txt", file, out], { windowsHide: true, timeout: 5 * 60 * 1000, maxBuffer: 1 << 20 }, (err, _o, stderr) => {
      try {
        if (err) return reject(new Error(`Couldn't read the PDF: ${String(stderr || err.message).trim().split("\n").pop()}`));
        resolve(fs.readFileSync(out, "utf8"));
      } finally { fs.rmSync(path.dirname(out), { recursive: true, force: true }); }
    });
  });
}

async function textOf(file, opts = {}) {
  const k = kind(file);
  if (!KINDS.includes(k)) throw new Error("Read aloud works on text, Markdown, Word, PDF and web page files");
  if (fs.statSync(file).size > MAX_BYTES) throw new Error("That file is too big to read aloud");
  if (k === "pdf") return pdfText(file, opts);
  const buf = fs.readFileSync(file);
  if (k === "docx") return P.textFromDocx(buf, zlib);
  const s = buf.toString("utf8").replace(/^﻿/, "");
  if (k === "md" || k === "markdown") return P.textFromMarkdown(s);
  if (k === "html" || k === "htm") return stripHtml(s);
  return s;
}

// Tidies text for listening: page breaks and PDF line wraps joined back into
// paragraphs, words split across lines rejoined, links and symbols spoken.
function forSpeech(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\f/g, "\n\n")
    .replace(/(\w)-\n(\w)/g, "$1$2")
    .replace(/https?:\/\/\S+/g, " (link) ")
    .replace(/§§\s*/g, "sections ").replace(/§\s*/g, "section ")
    .replace(/[•▪◦●■]\s*/g, "")
    .replace(/\s*\n\s*\n\s*/g, "\u0000")
    .replace(/[ \t]*\n[ \t]*/g, " ")
    .replace(/[ \t]+/g, " ")
    .split("\u0000").map((p) => p.trim()).filter((p) => /[\p{L}\p{N}]/u.test(p))
    .join("\n\n");
}

// Pieces of at most `max` characters, split at paragraph and then sentence
// ends (and at a comma or space when a sentence runs on)
function chunks(text, max = 600) {
  const out = [];
  for (const para of forSpeech(text).split("\n\n")) {
    if (para.length <= max) { out.push(para); continue; }
    const sentences = para.match(/[^.!?;:]+(?:[.!?;:]+["')\]]*|$)\s*/g) || [para];
    let cur = "";
    for (let s of sentences) {
      while (s.length > max) {
        let cut = s.lastIndexOf(", ", max);
        if (cut < max / 3) cut = s.lastIndexOf(" ", max);
        if (cut < max / 3) cut = max;
        if (cur) { out.push(cur.trim()); cur = ""; }
        out.push(s.slice(0, cut + 1).trim());
        s = s.slice(cut + 1);
      }
      if ((cur + s).length > max && cur) { out.push(cur.trim()); cur = ""; }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out.filter(Boolean);
}

module.exports = { KINDS, kind, textOf, forSpeech, chunks, stripHtml };
