// Address to map point for "Find my reps" (main process, so test mode's
// network block sees it). The US Census geocoder is free and needs no key:
// https://geocoding.geo.census.gov/geocoder/. Typed coordinates ("42.358,
// -71.064", as Google Maps copies them) skip the lookup.
const CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";

// Roughly Massachusetts, with a margin for the islands and border towns
const inMA = (lat, lon) => lat > 41.1 && lat < 43 && lon > -73.6 && lon < -69.8;

// "42.3588, -71.0638" (latitude first) -> { lat, lon }, else null
function parseCoords(text) {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(text || ""));
  if (!m) return null;
  let lat = +m[1], lon = +m[2];
  if (!inMA(lat, lon) && inMA(lon, lat)) [lat, lon] = [lon, lat];
  return { lat, lon };
}

function censusUrl(address) {
  const q = new URLSearchParams({ address: String(address).trim(), benchmark: "Public_AR_Current", format: "json" });
  return `${CENSUS}?${q}`;
}

// The Census answer -> up to five matches in Massachusetts
function parseCensus(json) {
  const list = json?.result?.addressMatches;
  if (!Array.isArray(list)) throw new Error("The Census geocoder sent back something unexpected");
  return list.map((m) => ({ address: m.matchedAddress || "", lon: +m.coordinates?.x, lat: +m.coordinates?.y }))
    .filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lon) && inMA(m.lat, m.lon)).slice(0, 5);
}

// text -> { matches: [{ address, lat, lon }] }; throws with a readable message
async function geocode(text, { fetch: get = fetch, signal } = {}) {
  const t = String(text || "").trim().slice(0, 200);
  if (!t) throw new Error("Type an address first");
  const c = parseCoords(t);
  if (c) {
    if (!inMA(c.lat, c.lon)) throw new Error("Those coordinates aren't in Massachusetts");
    return { matches: [{ address: `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`, ...c }] };
  }
  // A street address without a state still means Massachusetts
  const address = /\b(MA|Mass(achusetts)?)\b/i.test(t) ? t : `${t}, MA`;
  let r;
  try { r = await get(censusUrl(address), { signal: signal || AbortSignal.timeout(15000), headers: { "User-Agent": "Ivri Beacon" } }); }
  catch (err) { throw new Error(`Couldn't reach the Census geocoder (${err.message})`); }
  if (!r.ok) throw new Error(`The Census geocoder answered ${r.status}`);
  return { matches: parseCensus(await r.json()) };
}

module.exports = { geocode, parseCoords, parseCensus, censusUrl, inMA };
