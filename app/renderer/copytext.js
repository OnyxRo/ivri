// Text copied out of the Claude Code terminal, made to paste like normal
// text. The terminal draws everything at a fixed width, so a copy carries a
// line break and indent wherever a sentence happened to wrap, Claude Code's
// prompt and bullet marks, the input box's border, and padding spaces.
// clean() takes that back out: wrapped lines are joined with one space,
// the shared indent and the marks are dropped, and runs of spaces in
// ordinary text become one. Code (indented further than the text around it)
// and blank lines between paragraphs are left alone.
((root) => {
  const LEAD = /^\s*(?:[>❯›]|[●⏺✻✶✳·*]\s)\s*/;           // prompt or bullet mark at the start of a block
  const BOX = /^\s*[│┃|]\s?|\s?[│┃|]\s*$/g;              // input box sides
  const QUOTE = /^\s*[▌▍▎▏▐█┃]\s?/;                        // the bar Claude Code draws beside a quote
  const RULE = /^\s*[─━╭╮╰╯┌┐└┘═\-]{3,}\s*$/;            // box tops, bottoms and rules
  const ITEM = /^\s*(?:[-*•+]\s|\d+[.)]\s|#{1,6}\s|```|>\s|\|)/;

  function clean(text, cols = 0) {
    let lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    lines = lines.filter((l) => !RULE.test(l)).map((l) => l.replace(QUOTE, "").replace(BOX, "").replace(/\s+$/, "").replace(/ /g, " "));
    // The width the lines were wrapped at, from the longest when not given
    const width = cols > 0 ? cols : Math.max(0, ...lines.map((l) => l.length));
    const raw = lines.slice();
    lines = lines.map((l, i) => (i === 0 || !raw[i - 1].trim() ? l.replace(LEAD, (m) => " ".repeat(m.length)) : l));
    const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length);
    const cut = indents.length ? Math.min(...indents) : 0;
    lines = lines.map((l) => l.slice(Math.min(cut, l.match(/^ */)[0].length)));

    const out = [];
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) { inFence = !inFence; out.push(line); continue; }
      const prev = out.length ? out[out.length - 1] : null;
      const rawPrev = i > 0 ? raw[i - 1] : "";
      const word = line.trim().split(/\s+/)[0] || "";
      const indent = line.match(/^ */)[0].length;
      // Joined when the line before is text that ran up to the edge, so
      // this line's first word wouldn't have fit on it
      const wrapped = !inFence && prev != null && prev.trim() && line.trim() && !ITEM.test(line)
        && (indent === 0 || indent <= (prev.match(/^ */)[0].length + 4))
        && rawPrev.length + 1 + word.length > width - 3;
      if (wrapped) out[out.length - 1] = prev.replace(/\s+$/, "") + " " + line.trim();
      else out.push(line);
    }
    let fence = false;
    return out
      .map((l) => {
        if (/^\s*```/.test(l)) { fence = !fence; return l; }
        return !fence && inProse(l) ? l.replace(/^(\s*)(.*)$/, (_m, sp, rest) => sp + rest.replace(/ {2,}/g, " ")) : l;
      })
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^\n+|\s+$/g, "");
  }
  // Lines that start at the left edge (or are list items) are prose; deeper ones may be code
  const inProse = (l) => !/^ {4,}/.test(l) && !/^\s*```/.test(l);

  const api = { clean };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.IvriCopyText = api;
})(typeof window !== "undefined" ? window : globalThis);
