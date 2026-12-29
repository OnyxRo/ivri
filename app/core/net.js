// Is the machine online?
//
// Jobs that download data fail with "getaddrinfo failed" when they catch up
// right after the laptop wakes and Wi-Fi hasn't connected yet. `waitOnline`
// gives the network a few minutes to come up and tells the caller whether it
// did, so a job can skip with a reason instead of failing.
const dns = require("dns");
const net = require("net");
const testmode = require("./testmode");

const HOSTS = ["github.com", "cloudflare.com"];

// One DNS lookup, true if any host resolves.
function online() {
  return new Promise((resolve) => {
    let left = HOSTS.length;
    let done = false;
    const finish = (ok) => { if (!done && (ok || --left === 0)) { done = true; resolve(ok); } };
    for (const host of HOSTS) dns.lookup(host, { family: 4 }, (err) => finish(!err));
  });
}

// Waits up to `minutes` for the network, checking every `everyMs`.
// Resolves true as soon as a lookup works, false when the time runs out or
// the signal aborts.
async function waitOnline({ minutes = 10, everyMs = 30_000, signal, log } = {}) {
  if (testmode.on) return true;          // the harness blocks the network itself
  const until = Date.now() + minutes * 60_000;
  let told = false;
  for (;;) {
    if (await online()) {
      if (told) log?.info("network is back");
      return true;
    }
    if (signal?.aborted || Date.now() + everyMs > until) return false;
    if (!told) { log?.warn("no network, waiting for it", { minutes }); told = true; }
    await new Promise((r) => {
      const t = setTimeout(r, everyMs);
      signal?.addEventListener?.("abort", () => { clearTimeout(t); r(); }, { once: true });
    });
  }
}

// Does this one site take a connection? A site can be down while the rest of
// the internet works, and its name still resolves then.
function reachable(host, { port = 443, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const finish = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => finish(false));
    s.once("connect", () => finish(true));
    s.once("error", () => finish(false));
  });
}

// Waits up to `minutes` for that site, like waitOnline.
async function waitReachable(host, { minutes = 30, everyMs = 60_000, signal, log, check = reachable } = {}) {
  if (testmode.on) return true;
  const until = Date.now() + minutes * 60_000;
  for (let told = false; ;) {
    if (await check(host)) {
      if (told) log?.info("site is back", { host });
      return true;
    }
    if (signal?.aborted || Date.now() + everyMs > until) return false;
    if (!told) { log?.warn("site isn't answering, waiting for it", { host, minutes }); told = true; }
    await new Promise((r) => {
      const t = setTimeout(r, everyMs);
      signal?.addEventListener?.("abort", () => { clearTimeout(t); r(); }, { once: true });
    });
  }
}

// The country this connection comes out in when it isn't the US ("IL"), or null.
// Some government sites don't answer connections from abroad at all.
async function abroad({ get = fetch, tries = 3, everyMs = 3000 } = {}) {
  if (testmode.on) return null;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await get("https://www.cloudflare.com/cdn-cgi/trace", { signal: AbortSignal.timeout(10_000) });
      const loc = /^loc=([A-Z]{2})$/m.exec(await r.text())?.[1];
      return loc && loc !== "US" && loc !== "XX" ? loc : null;
    } catch { if (i < tries) await new Promise((r) => setTimeout(r, everyMs)); }
  }
  return null;
}

module.exports = { online, waitOnline, reachable, waitReachable, abroad };
