// Liquid glass for Chromium. Refraction happens only in a band along the
// edge (the "bezel"), like light bending through the rounded rim of a lens.
// The center stays clear. Each surface gets its own SVG filter with a
// displacement map generated for its exact size, plus a slight per-channel
// offset for the color fringe at the rim.
(function () {
  const NS = "http://www.w3.org/2000/svg";
  let defs = null;
  let count = 0;

  function ensureDefs() {
    if (defs) return defs;
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.setAttribute("aria-hidden", "true");
    svg.style.position = "absolute";
    defs = document.createElementNS(NS, "defs");
    svg.appendChild(defs);
    document.body.appendChild(svg);
    return defs;
  }

  // Signed distance to a rounded rectangle centered in a w x h box. Negative inside.
  function sdRoundRect(px, py, w, h, r) {
    const qx = Math.abs(px - w / 2) - (w / 2 - r);
    const qy = Math.abs(py - h / 2) - (h / 2 - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  }

  // R and G hold x and y displacement (128 means none). Inside the bezel the
  // map points inward along the surface normal, rising steeply at the rim.
  function makeMap(w, h, o) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    const img = g.createImageData(w, h);
    const d = img.data;
    const bh = h - o.insetTop - o.insetBottom;
    const r = Math.min(o.radius, w / 2, bh / 2);
    const b = Math.max(1, o.bezel);
    const sd = (x, y) => sdRoundRect(x, y - o.insetTop, w, bh, r);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        let R = 128, G = 128;
        const px = x + 0.5, py = y + 0.5;
        const s = sd(px, py);
        if (s < 0 && s > -b) {
          const t = 1 + s / b;                   // 0 at inner bezel line, 1 at rim
          const m = t * t;                       // rises toward the rim without folding
          let nx = sd(px + 1, py) - sd(px - 1, py);
          let ny = sd(px, py + 1) - sd(px, py - 1);
          const len = Math.hypot(nx, ny) || 1;
          nx /= len; ny /= len;
          R = 128 - nx * m * 127;
          G = 128 - ny * m * 127;
        }
        d[i] = R; d[i + 1] = G; d[i + 2] = 128; d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    return c.toDataURL();
  }

  function el(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }

  function buildFilter(id, w, h, o) {
    // Keep the warp monotonic: with m = t^2 the image folds over once scale reaches the bezel width.
    o = Object.assign({}, o, { scale: Math.min(o.scale, o.bezel * 0.95) });
    const f = el("filter", { id, x: 0, y: 0, width: w, height: h, filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" });
    f.appendChild(el("feImage", { href: makeMap(w, h, o), x: 0, y: 0, width: w, height: h, preserveAspectRatio: "none", result: "map" }));
    const ch = [
      ["r", o.scale, "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"],
      ["g", o.scale * (1 - o.chroma), "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"],
      ["b", o.scale * (1 - 2 * o.chroma), "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"],
    ];
    ch.forEach(([k, sc, m]) => {
      f.appendChild(el("feDisplacementMap", { in: "SourceGraphic", in2: "map", scale: sc, xChannelSelector: "R", yChannelSelector: "G", result: "d" + k }));
      f.appendChild(el("feColorMatrix", { in: "d" + k, type: "matrix", values: m, result: k }));
    });
    f.appendChild(el("feBlend", { in: "r", in2: "g", mode: "screen", result: "rg" }));
    f.appendChild(el("feBlend", { in: "rg", in2: "b", mode: "screen" }));
    return f;
  }

  const DEFAULTS = { radius: 22, bezel: 16, scale: 36, chroma: 0.08, blur: 1, saturate: 1.6, brightness: 1.04, insetTop: 0, insetBottom: 0 };

  function attach(target, opts) {
    const o = Object.assign({}, DEFAULTS, opts);
    const id = "lg" + ++count;
    let last = "";
    let queued = false;

    function render() {
      queued = false;
      const w = Math.round(target.offsetWidth), h = Math.round(target.offsetHeight);
      if (!w || !h) return;
      const key = w + "x" + h + ":" + o.radius + ":" + o.insetTop;
      if (key === last) return;
      last = key;
      const old = document.getElementById(id);
      if (old) old.remove();
      ensureDefs().appendChild(buildFilter(id, w, h, o));
      target.style.backdropFilter =
        `url(#${id}) blur(${o.blur}px) saturate(${o.saturate}) brightness(${o.brightness})`;
    }
    function schedule() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(render);
    }
    new ResizeObserver(schedule).observe(target);
    schedule();
    return {
      set(next) { Object.assign(o, next); last = ""; schedule(); },
      refresh() { last = ""; schedule(); },
    };
  }

  window.LiquidGlass = { attach };
})();
