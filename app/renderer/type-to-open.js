// Type to open Ask (setting typeToOpen.enabled). In Ivri Home and the
// overlay, typing a character while nothing that takes text has focus opens
// Ask with that character in Claude Code's prompt. The decisions live here,
// with no DOM or Electron, so the unit tests can check them:
// - startChar: does this key start typing into Ask (and with what)
// - isTextTarget: is this element somewhere typing already goes
// - followChar, createBuffer, applyTyped: keys typed while Ask is still
//   opening, kept in order until its box has focus
((root) => {
  // <input> types that take typed text; the rest (checkbox, button, range...) don't
  const TEXT_INPUTS = new Set(["", "text", "search", "email", "url", "tel", "password", "number",
    "date", "datetime-local", "month", "time", "week"]);
  const TEXT_INSIDE = ".xterm, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='searchbox'], [role='combobox']";

  function isTextTarget(el) {
    if (!el) return false;
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") return TEXT_INPUTS.has(String(el.type == null ? "text" : el.type).toLowerCase());
    if (el.isContentEditable) return true;
    try { return !!(el.closest && el.closest(TEXT_INSIDE)); } catch { return false; }
  }

  // One printable character, as the key would type it
  function printable(key) {
    if (typeof key !== "string" || [...key].length !== 1) return false;
    return !/[\u0000-\u001f\u007f-\u009f]/.test(key);
  }
  // Ctrl, Alt or Win held means a shortcut. AltGr (which Windows reports as
  // Ctrl+Alt) types characters like @ and { on many keyboards, so it counts.
  function shortcutHeld(e) {
    const altGr = !!(e.getModifierState && e.getModifierState("AltGraph"));
    return !!e.metaKey || (!altGr && (!!e.ctrlKey || !!e.altKey));
  }
  function plainKey(e) {
    if (!e || e.defaultPrevented || e.isComposing || e.keyCode === 229) return false;
    return !shortcutHeld(e);
  }

  // The character that opens Ask, or "" when this key shouldn't. A space or
  // a held key doesn't start anything (Space presses buttons, a held key repeats).
  function startChar(e) {
    if (!plainKey(e) || e.repeat) return "";
    if (!printable(e.key) || /\s/.test(e.key)) return "";
    return e.key;
  }

  // The full check for a keydown: setting on, nothing blocking (a tool page
  // open in Home, the teleprompter's view), focus not in a text field
  function opens(e, { enabled = true, blocked = false, target } = {}) {
    if (!enabled || blocked) return "";
    if (isTextTarget(target !== undefined ? target : e && e.target)) return "";
    return startChar(e);
  }

  // A key typed after the first while Ask is still opening: any character
  // (spaces too), or "\b" for Backspace; "" for keys that aren't typing
  function followChar(e) {
    if (!plainKey(e)) return "";
    if (e.key === "Backspace") return "\b";
    return printable(e.key) ? e.key : "";
  }

  // Typed text added to a box's value; "\b" takes back one character
  function applyTyped(value, typed) {
    const out = [...String(value || "")];
    for (const ch of String(typed || "")) {
      if (ch === "\b") out.pop(); else out.push(ch);
    }
    return out.join("");
  }

  // While Ask is opening, keys land wherever focus happens to be. They're kept
  // here, in order, and handed to Ask's box once it has focus (applyTyped).
  // Nothing is kept past `ttl` ms after the last key, so a box that never got
  // focus can't receive stale letters later.
  function createBuffer({ ttl = 4000, now = () => Date.now() } = {}) {
    let text = "", at = null;
    const active = () => at !== null && now() - at < ttl;
    return {
      active,
      add(s) {
        if (!active()) text = "";
        text += String(s || "");
        at = now();
      },
      // A keydown while waiting: true when the buffer took it
      key(e) {
        if (!active()) return false;
        const ch = followChar(e);
        if (!ch) return false;
        text += ch; at = now();
        return true;
      },
      take() {
        const t = active() ? text : "";
        text = ""; at = null;
        return t;
      },
      peek: () => (active() ? text : ""),
    };
  }

  const api = { isTextTarget, startChar, followChar, opens, applyTyped, createBuffer, printable };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.IvriTypeToOpen = api;
})(typeof window !== "undefined" ? window : globalThis);
