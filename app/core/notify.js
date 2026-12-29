// Notification dots. Any app can set its own 6px dot on the capsule. The spec:
// an accent dot, one 600ms scale pulse when it arrives, no counts, cleared
// when that app's panel opens. Each app's dot can be muted in settings
// ("notifications.muted": { "<id>": true }).
//
// This module keeps the state and emits "core:dot" on the bus; the renderer
// draws it. Setting a dot that is already on doesn't pulse again.
function createNotifications({ bus, settings, log, isOpen = () => false }) {
  const dots = new Map(); // id -> { since, reason }

  const muted = (id) => !!(settings.get("notifications.muted") || {})[id];

  function publish(id, on, pulse) {
    bus.emit("core:dot", { id, on, pulse }, { toRenderer: true });
  }

  function set(id, reason = "") {
    if (muted(id)) {
      log?.debug("dot muted", { id });
      return false;
    }
    if (dots.has(id) || isOpen(id)) return false;
    dots.set(id, { since: Date.now(), reason: String(reason).slice(0, 120) });
    publish(id, true, true);
    return true;
  }

  function clear(id) {
    if (!dots.delete(id)) return false;
    publish(id, false, false);
    return true;
  }

  function list() {
    return [...dots.keys()].filter((id) => !muted(id));
  }

  function setMuted(id, on) {
    const next = { ...(settings.get("notifications.muted") || {}) };
    if (on) next[id] = true; else delete next[id];
    settings.set("notifications.muted", next);
  }

  // Muting hides a dot that's already showing; unmuting brings it back quietly
  settings.onChange("notifications.muted", (now, before) => {
    for (const id of dots.keys()) {
      const was = !!(before || {})[id], is = !!(now || {})[id];
      if (was !== is) publish(id, !is, false);
    }
  });

  return { set, clear, list, muted, setMuted, has: (id) => dots.has(id) && !muted(id) };
}

module.exports = { createNotifications };
