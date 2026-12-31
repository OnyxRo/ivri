// Point in polygon for GeoJSON district shapes (ma_districts stores each one
// as a Polygon or MultiPolygon string, longitude first). Used to find the
// House, Senate and Congressional districts for a geocoded address.

// Ray casting over one ring of [lon, lat] points
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// A polygon is an outer ring and any holes
const inPolygon = (pt, rings) => rings.length > 0 && inRing(pt, rings[0]) && !rings.slice(1).some((h) => inRing(pt, h));

function polygonsOf(geometry) {
  const g = typeof geometry === "string" ? JSON.parse(geometry) : geometry;
  if (!g || !g.coordinates) return [];
  if (g.type === "Polygon") return [g.coordinates];
  if (g.type === "MultiPolygon") return g.coordinates;
  return [];
}

function contains(geometry, pt) {
  try { return polygonsOf(geometry).some((p) => inPolygon(pt, p)); } catch { return false; }
}

// Distance in km from a point to a shape's edge (0 inside). The shapes are
// simplified, so an address on a coast or a border can fall just outside every
// district; the nearest one within a short distance is the answer then.
function kmTo(geometry, [x, y]) {
  let best = Infinity;
  const kx = 111.32 * Math.cos((y * Math.PI) / 180), ky = 110.57;
  let polys;
  try { polys = polygonsOf(geometry); } catch { return Infinity; }
  for (const rings of polys) {
    if (inPolygon([x, y], rings)) return 0;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const ax = (ring[j][0] - x) * kx, ay = (ring[j][1] - y) * ky, bx = (ring[i][0] - x) * kx, by = (ring[i][1] - y) * ky;
        const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
        const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
  }
  return best;
}

// The row whose geometry holds the point, else the nearest within maxKm.
// rows are { geometry, ... }; returns { row, km } or null.
function locate(rows, pt, maxKm = 1.5) {
  const hit = rows.find((r) => contains(r.geometry, pt));
  if (hit) return { row: hit, km: 0 };
  let best = null;
  for (const r of rows) {
    const km = kmTo(r.geometry, pt);
    if (km <= maxKm && (!best || km < best.km)) best = { row: r, km };
  }
  return best;
}

module.exports = { inRing, contains, kmTo, locate };
