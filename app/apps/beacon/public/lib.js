// Helpers shared by the query modules in tabs/.

// One spelling for a Massachusetts town across sources: ElectionStats writes
// "N. Andover", MassGIS "North Andover", DLS "Manchester By The Sea" (the
// state budget writes plain "Manchester").
function townKey(name) {
  return String(name || "").toLowerCase()
    .replace(/^e\.\s*/, "east ").replace(/^n\.\s*/, "north ").replace(/^s\.\s*/, "south ").replace(/^w\.\s*/, "west ")
    .replace(/[-\s]+/g, " ").replace(/[^a-z0-9 ]/g, "").replace(/ by the sea$/, "").trim();
}

// D, R or I for a party name
const partyCode = (p) => (/^dem/i.test(p || "") ? "D" : /^rep/i.test(p || "") ? "R" : "I");

const median = (xs) => {
  const v = xs.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

// Town outlines from ma_districts, keyed by townKey. Cached per worker.
function townShapes(d) {
  return d.memo("townShapes", () => (d.has("ma_districts")
    ? d.all("select name, county, geometry from ma_districts.towns").map((t) => ({ name: t.name, key: townKey(t.name), county: t.county, geometry: t.geometry }))
    : []));
}

module.exports = { townKey, partyCode, median, townShapes };
