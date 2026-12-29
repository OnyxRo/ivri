"""Fast helpers for Browser Harness: read a page as a list of named controls, act by name,
and return as soon as the page has settled. Loaded into every browser-harness script."""
import json as _json
import time as _time
from browser_harness.helpers import js, new_tab, goto_url, page_info, press_key, click_at_xy

_LIB = r"""
const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
const clean = s => (s || '').replace(/\s+/g, ' ').trim();
const label = e => clean(e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || e.innerText
  || e.placeholder || e.title || e.alt || (e.type === 'submit' ? e.value : '') || e.name
  || (e.querySelector && e.querySelector('img[alt]') || {}).alt);
const role = e => e.getAttribute('role') || ({A:'link', BUTTON:'button', SELECT:'select', TEXTAREA:'field', SUMMARY:'button'})[e.tagName]
  || (e.tagName === 'INPUT' ? (['submit','button','image'].includes(e.type) ? 'button' : ['checkbox','radio'].includes(e.type) ? e.type : 'field') : 'field');
const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=combobox],[contenteditable=true]';
const all = () => { const out = []; const walk = root => { out.push(...root.querySelectorAll(SEL)); root.querySelectorAll('*').forEach(e => e.shadowRoot && walk(e.shadowRoot)); }; walk(document); return out.filter(vis); };
const pick = (name, kinds, nth) => { const t = name.toLowerCase(); const hits = [];
  all().forEach((e, i) => { if (kinds && !kinds.includes(role(e))) return; const n = label(e).toLowerCase();
    const k = n === t ? 0 : n.startsWith(t) ? 1 : n.includes(t) ? 2 : -1; if (k >= 0) hits.push([k, i, e]); });
  hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]); return (hits[nth || 0] || [])[2]; };
"""


def look(filter="", limit=200):
    """Every visible link, button and field on the page: one line each."""
    rows = js("(() => {" + _LIB + "return all().map(e => [role(e), label(e).slice(0, 120), e.href || (e.type === 'password' ? '' : e.value) || '']).filter(r => r[1] || r[2]); })()")
    f = filter.lower()
    rows = [r for r in rows if not f or f in r[1].lower() or f in r[2].lower()]
    info = page_info()
    return f"{info.get('title')} {info.get('url')} ({len(rows)})\n" + "\n".join(f'{r[0]} "{r[1]}" {r[2][:140]}'.rstrip() for r in rows[:limit])


def text(selector="main,article,body", limit=6000):
    """Readable text of the first match, in selector order."""
    return js(f"(() => {{ for (const s of {_json.dumps(selector)}.split(',')) {{ const e = document.querySelector(s); if (e) return e.innerText.slice(0, {int(limit)}); }} return ''; }})()")


def ready(timeout=10):
    """Return once the page is usable: parsed, then no DOM change for 150 ms (1.5 s at most on pages that never rest)."""
    end = _time.time() + timeout
    while _time.time() < end:
        try:
            ok = js("(async () => { if (document.readyState === 'loading' || !document.body) return false;"
                    "await new Promise(done => { let t = setTimeout(done, 150); const cap = setTimeout(done, 1500);"
                    "new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, 150); }).observe(document, {subtree: true, childList: true}); });"
                    "return true; })()")
            if ok:
                return True
        except Exception:  # the page was replaced while waiting
            pass
        _time.sleep(0.05)
    return False


def _try(body, timeout):
    end = _time.time() + timeout
    while True:
        try:
            r = js("(() => {" + _LIB + body + "})()")
        except Exception:
            r = None
        if r or _time.time() > end:
            return r
        _time.sleep(0.05)


def do(*steps, timeout=8, show=True):
    """Steps by visible name: {"go": url}, {"click": name}, {"fill": name, "text": value}, {"key": "Enter"}, {"wait": text}.
    Optional nth and, for click, role ("button", "link"). Each waits for its target to exist, so no pauses are needed. Raises at the first step that fails."""
    for s in steps:
        nth = int(s.get("nth", 0))
        if "go" in s:
            goto_url(s["go"]); ready()
        elif "click" in s:
            kinds = _json.dumps([s["role"]]) if s.get("role") else "null"
            if not _try(f"const e = pick({_json.dumps(s['click'])}, {kinds}, {nth}); if (!e) return false; e.scrollIntoView({{block:'center'}}); e.click(); return true;", timeout):
                raise RuntimeError(f"nothing to click named {s['click']!r}")
            _time.sleep(0.05); ready()
        elif "fill" in s:
            r = _try(f"const e = pick({_json.dumps(s['fill'])}, ['field','combobox','searchbox','textbox'], {nth}); if (!e) return false;"
                     "if (e.type === 'password') return 'password'; e.focus();"
                     f"const v = {_json.dumps(str(s.get('text', '')))};"
                     "if (e.isContentEditable) { document.execCommand('selectAll'); document.execCommand('insertText', false, v); return true; }"
                     "const P = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;"
                     "Object.getOwnPropertyDescriptor(P.prototype, 'value').set.call(e, v);"
                     "e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true})); return true;", timeout)
            if r == "password":
                raise RuntimeError("That's a password field; the user signs in themselves")
            if not r:
                raise RuntimeError(f"no field named {s['fill']!r}")
        elif "key" in s:
            press_key(s["key"]); _time.sleep(0.1); ready()
        elif "wait" in s:
            if not _try(f"return document.body && document.body.innerText.toLowerCase().includes({_json.dumps(s['wait'].lower())});", timeout):
                raise RuntimeError(f"{s['wait']!r} never appeared")
        else:
            raise ValueError(f"unknown step {s}")
    return look() if show else page_info()
