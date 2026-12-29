// Renderer side of the app registry. Each app's panel.js calls
// IvriApps.define(id, { mount(body, ctx), unmount(handle, body, ctx) }).
// The overlay asks main for the manifests, loads each app's panel script and
// stylesheet, then builds the capsule from them.
(() => {
const defs = new Map();

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Couldn't load ${src}`));
    document.body.appendChild(s);
  });
}

function loadStyle(href) {
  const l = document.createElement("link");
  l.rel = "stylesheet";
  l.href = href;
  document.head.appendChild(l);
}

async function load() {
  const manifests = await window.ivri.apps.call("core", "manifests");
  for (const m of manifests) {
    if (m.panel.style) loadStyle(m.panel.style);
    if (!m.panel.script) continue;
    try {
      await loadScript(m.panel.script);
    } catch (err) {
      console.error("Ivri:", err.message);
      window.ivri.apps.call("core", "log", "error", "panel script failed", { id: m.id, error: err.message }).catch(() => {});
    }
  }
  return manifests;
}

window.IvriApps = {
  define(id, def) {
    if (!def || typeof def.mount !== "function") throw new Error(`${id}: define() needs a mount function`);
    defs.set(id, def);
  },
  get: (id) => defs.get(id),
  has: (id) => defs.has(id),
  load,
};
})();
