// Event bus with namespaced names: "<namespace>:<event>", for example
// "people:imported" or "core:dot". The namespace is the app id, or "core".
//
//   bus.on("people:imported", fn)   one event
//   bus.on("people:*", fn)          everything from one app
//   bus.on("*", fn)                 everything (logging, the renderer bridge)
//
// Handlers get (payload, meta). meta has { name, source } where source is
// "main" or "renderer", plus whatever the emitter passed (toRenderer, ...).
// A handler that throws is logged and doesn't stop the others.
const NAME = /^[a-z][a-z0-9-]*:[a-z][a-zA-Z0-9.-]*$/;
const PATTERN = /^(\*|[a-z][a-z0-9-]*:(\*|[a-z][a-zA-Z0-9.-]*))$/;

function createBus({ log } = {}) {
  const handlers = new Map(); // pattern -> Set(fn)

  function on(pattern, fn) {
    if (!PATTERN.test(pattern)) throw new Error(`Bad event pattern: ${pattern}`);
    if (typeof fn !== "function") throw new TypeError("handler must be a function");
    if (!handlers.has(pattern)) handlers.set(pattern, new Set());
    handlers.get(pattern).add(fn);
    return () => off(pattern, fn);
  }

  function once(pattern, fn) {
    const stop = on(pattern, (payload, meta) => { stop(); fn(payload, meta); });
    return stop;
  }

  function off(pattern, fn) {
    const set = handlers.get(pattern);
    if (!set) return;
    set.delete(fn);
    if (!set.size) handlers.delete(pattern);
  }

  function emit(name, payload, meta = {}) {
    if (!NAME.test(name)) throw new Error(`Bad event name: ${name} (use "<namespace>:<event>")`);
    const ns = name.slice(0, name.indexOf(":"));
    const full = { source: "main", ...meta, name };
    let count = 0;
    for (const pattern of [name, `${ns}:*`, "*"]) {
      const set = handlers.get(pattern);
      if (!set) continue;
      for (const fn of [...set]) {
        count++;
        try {
          fn(payload, full);
        } catch (err) {
          log?.error("bus: handler failed", { event: name, error: err.message });
        }
      }
    }
    return count;
  }

  // A view of the bus that can only emit inside one namespace
  function scoped(ns) {
    return {
      emit: (event, payload, meta) => emit(`${ns}:${event}`, payload, meta),
      on: (event, fn) => on(event.includes(":") || event === "*" ? event : `${ns}:${event}`, fn),
      off: (event, fn) => off(event.includes(":") || event === "*" ? event : `${ns}:${event}`, fn),
    };
  }

  return { on, once, off, emit, scoped, listenerCount: () => [...handlers.values()].reduce((n, s) => n + s.size, 0) };
}

module.exports = { createBus, NAME, PATTERN };
