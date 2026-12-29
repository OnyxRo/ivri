// Suggested tags for a saved page, from simple keyword extraction over the
// title and the URL. No model, no network. Tags you've used before get a
// boost so the list stays consistent.
const STOP = new Set(`a about above after again against all am an and any are as at be because been before being below between both but by
can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in
into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should
so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what
when where which while who whom why will with would you your yours yourself yourselves new best top guide how-to vs via get got make using use
gets makes made says said one two three first last next page home index html htm php aspx www com org net io co uk edu gov amp utm ref id post posts article articles
blog news story stories update updates read watch video videos official site web online free day week year today com/ http https
de la le el en et des les der die das und`.split(/\s+/).filter(Boolean));

function singular(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("s") && !/(ss|us|is|ws)$/.test(w)) return w.slice(0, -1);
  return w;
}

function words(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/['’]s\b/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && w.length <= 20 && !/^\d+$/.test(w) && !STOP.has(w))
    .map(singular)
    .filter((w) => !STOP.has(w));
}

// Windows' own folders (after singular), never a tag for a file on this PC
const WIN_FOLDERS = new Set(["document", "desktop", "download", "appdata", "local", "roaming", "program", "file", "onedrive", "windows", "user", "public", "picture", "music"]);

function urlParts(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\d?\./, "").split(".");
    // The registrable name: "github" from github.com, "bbc" from bbc.co.uk
    const site = host.length >= 3 && host[host.length - 2].length <= 3 ? host[host.length - 3] : host[host.length - 2] || host[0];
    let path = decodeURIComponent(u.pathname).replace(/\.[a-z0-9]{2,5}$/i, "");
    // A file on this PC: the drive and the Users\<you> part say nothing about it
    if (u.protocol === "file:") path = path.replace(/^\/[a-z]:/i, "").replace(/^\/users\/[^/]+/i, "");
    return { site: site || "", path, local: u.protocol === "file:" };
  } catch {
    return { site: "", path: "" };
  }
}

// Returns up to `count` tags, best first
function suggestTags({ title = "", url = "", known = [] } = {}, count = 3) {
  const score = new Map();
  const add = (w, s) => score.set(w, (score.get(w) || 0) + s);
  const titleWords = words(title);
  titleWords.forEach((w, i) => add(w, 3 + (i < 3 ? 0.5 : 0)));
  const { site, path, local } = urlParts(url);
  const pathWords = words(path.replace(/[-_/]+/g, " ")).filter((w) => !(local && WIN_FOLDERS.has(w)));
  for (const w of pathWords) add(w, 1.5);
  if (site && !STOP.has(site) && site.length >= 3) add(site, 1);
  const knownSet = new Set(known.map((t) => String(t).toLowerCase()));
  for (const w of score.keys()) if (knownSet.has(w)) add(w, 3);
  const first = new Map();
  [...titleWords, ...pathWords, site].forEach((w, i) => { if (!first.has(w)) first.set(w, i); });
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || (first.get(a[0]) ?? 99) - (first.get(b[0]) ?? 99))
    .slice(0, count)
    .map(([w]) => w);
}

// Clean up a tag the user typed
function normalizeTag(t) {
  return String(t || "").toLowerCase().trim().replace(/^#/, "").replace(/\s+/g, "-").replace(/[^a-z0-9\-]/g, "").slice(0, 24);
}

function normalizeTags(list) {
  return [...new Set((list || []).map(normalizeTag).filter(Boolean))].slice(0, 12);
}

module.exports = { suggestTags, normalizeTag, normalizeTags, words };
