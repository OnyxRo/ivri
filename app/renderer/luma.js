// How dark is the screen behind the capsule? Average relative luminance of a
// few sampled pixels, and a decision with hysteresis so the capsule doesn't
// flicker when the content behind it is in between.
// Loaded as a plain script in the renderer and with require() in tests.
(function (root) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const LUT = new Float32Array(256);
  for (let i = 0; i < 256; i++) LUT[i] = lin(i);

  // data: RGBA bytes (ImageData.data). Transparent pixels are skipped.
  // Returns 0 (black) to 1 (white), or null when nothing was opaque.
  function average(data) {
    let sum = 0, n = 0;
    for (let i = 0; i + 3 < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      sum += 0.2126 * LUT[data[i]] + 0.7152 * LUT[data[i + 1]] + 0.0722 * LUT[data[i + 2]];
      n++;
    }
    return n ? sum / n : null;
  }

  // Go dark below `enter`, back to light only above `exit`
  function decide(isDark, luma, { enter = 0.18, exit = 0.28 } = {}) {
    if (luma == null) return isDark;
    if (isDark) return luma < exit;
    return luma < enter;
  }

  const api = { average, decide };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.IvriLuma = api;
})(typeof window !== "undefined" ? window : globalThis);
