"""Fast reads of a window: one batched UI Automation call instead of one per element.

tree() asks Windows for every property of every element separately, which
takes seconds on a busy page. snapshot() asks for all of them at once
(FindAllBuildCache), so a page's links, buttons and fields come back in a few
tenths of a second, ready to press. No picture and no pointer involved.
"""
import re
import time

import uiautomation as auto

CONTROL, NAME, OFFSCREEN, ENABLED = 30003, 30005, 30022, 30010
VALUE, TOGGLE, SELECTED, EXPAND = 30045, 30086, 30079, 30070
ROLES = {50000: "Button", 50002: "CheckBox", 50003: "ComboBox", 50004: "Edit", 50005: "Link", 50007: "ListItem",
         50011: "MenuItem", 50013: "Radio", 50019: "Tab", 50020: "Text", 50024: "TreeItem", 50030: "Document",
         50031: "SplitButton"}
HAS_VALUE = {50003, 50004, 50005, 50030}
SUBTREE, ELEMENT = 7, 1

_conditions = {}


def _client():
    c = auto.uiautomation._AutomationClient.instance()
    return c.IUIAutomation


def _condition(ia, text):
    if text not in _conditions:
        cond = None
        for ct in ROLES:
            if ct == 50020 and not text:
                continue
            one = ia.CreatePropertyCondition(CONTROL, ct)
            cond = one if cond is None else ia.CreateOrCondition(cond, one)
        _conditions[text] = cond
    return _conditions[text]


def _prop(e, pid):
    try:
        v = e.GetCachedPropertyValue(pid)
    except Exception:
        return None
    return v if isinstance(v, (str, int, bool)) else None


def _page(ia, root):
    """The web page inside a browser window (its Document element), or None."""
    try:
        req = ia.CreateCacheRequest()
        req.AddProperty(VALUE)
        docs = root.FindAllBuildCache(SUBTREE, ia.CreatePropertyCondition(CONTROL, 50030), req)
        docs = [docs.GetElement(i) for i in range(docs.Length)]
        # Chrome's own popups (address suggestions) are documents too, with chrome:// addresses
        for d in docs:
            if str(_prop(d, VALUE) or "").startswith(("http", "file:")):
                return d
        return None
    except Exception:
        return None


def snapshot(hwnd, text=False, page=True):
    """[{role, name, value, state, off, el}] for everything usable in the window, in page order.
    A browser window gives just its web page, unless page=False (then tabs and toolbar too)."""
    ia = _client()
    req = ia.CreateCacheRequest()
    for p in (CONTROL, NAME, OFFSCREEN, ENABLED, VALUE, TOGGLE, SELECTED, EXPAND):
        req.AddProperty(p)
    req.TreeScope = ELEMENT
    root = ia.ElementFromHandle(hwnd)
    found = ((page and _page(ia, root)) or root).FindAllBuildCache(SUBTREE, _condition(ia, text), req)
    out = []
    for i in range(found.Length):
        e = found.GetElement(i)
        ct = e.CachedControlType
        name = re.sub(r"\s+", " ", e.CachedName or "").strip()
        value = (_prop(e, VALUE) or "") if ct in HAS_VALUE else ""
        state = []
        if ct in (50002, 50000) and _prop(e, TOGGLE) in (0, 1):
            on = _prop(e, TOGGLE)
            if ct == 50002 or on:
                state.append("on" if on else "off")
        if ct in (50007, 50013, 50019, 50024) and _prop(e, SELECTED) is True:
            state.append("selected")
        if ct in (50003, 50011, 50024) and _prop(e, EXPAND) == 1:
            state.append("expanded")
        if not e.CachedIsEnabled:
            state.append("disabled")
        if not name and not value and ct != 50004:
            continue
        out.append({"role": ROLES[ct], "name": name, "value": str(value), "state": " ".join(state),
                    "off": bool(e.CachedIsOffscreen), "el": e})
    return out


def key(r):
    return (r["role"], r["name"], r["value"], r["state"])


def line(r, id_):
    parts = [id_, r["role"], f'"{r["name"][:120]}"' if r["name"] else ""]
    if r["value"] and r["value"] != r["name"]:
        parts.append(("-> " if r["role"] == "Link" else "= ") + r["value"][:160])
    if r["state"]:
        parts.append(f"[{r['state']}]")
    if r["off"]:
        parts.append("(offscreen)")
    return " ".join(p for p in parts if p)


def diff(old, new):
    """Rows added and rows gone, counting repeats."""
    from collections import Counter
    before, after = Counter(map(key, old)), Counter(map(key, new))
    seen, added = Counter(), []
    for r in new:
        k = key(r)
        seen[k] += 1
        if seen[k] > before[k]:
            added.append(r)
    seen, gone = Counter(), []
    for r in old:
        k = key(r)
        seen[k] += 1
        if seen[k] > after[k]:
            gone.append(r)
    return added, gone


def match(rows, text, role="", nth=0):
    """The row a person would mean by text: exact name first, then starts-with, then contains; visible before offscreen."""
    t, role = text.strip().lower(), role.lower()
    role = {"hyperlink": "link", "tabitem": "tab", "radiobutton": "radio"}.get(role, role)
    ranked = []
    for i, r in enumerate(rows):
        if role and r["role"].lower() != role:
            continue
        if not role and r["role"] in ("Text", "Document"):
            continue
        n = r["name"].lower()
        rank = 0 if n == t else 1 if n.startswith(t) else 2 if t in n else None
        if rank is not None:
            ranked.append((rank, r["off"], i, r))
    ranked.sort(key=lambda x: x[:3])
    return ranked[nth][3] if nth < len(ranked) else None


def settle(hwnd, before, timeout=6.0, quiet=0.35, text=False):
    """Read until the window differs from before and then holds still for quiet seconds, or timeout runs out.
    Returns the last read; an unchanged window returns after 1.5 seconds."""
    start = time.time()
    base = [key(r) for r in before]
    last, last_keys, still_since = before, base, start
    while time.time() - start < timeout:
        time.sleep(0.1)
        try:
            rows = snapshot(hwnd, text)
        except Exception:  # the page is being replaced
            still_since = time.time()
            continue
        keys = [key(r) for r in rows]
        if keys != last_keys:
            last, last_keys, still_since = rows, keys, time.time()
        else:
            last = rows
            changed = keys != base
            if changed and time.time() - still_since >= quiet:
                break
            if not changed and time.time() - start >= 1.5:
                break
    return last
