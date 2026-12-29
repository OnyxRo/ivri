// Sign-up codes sent to the catch-all domain (any address yours,
// forwarded to Gmail). The google service checks for new ones
// every 10 seconds; this file finds the code. Pure functions, no network.
//
// Most codes are found by the rules below in under a millisecond. Only a mail
// that reads like a verification email but has no clear code goes to Claude
// (the chat app's `once`), which takes a few seconds.

const DOMAIN = process.env.IVRI_CODE_DOMAIN || ""; // your own catch-all domain; empty turns this off
const QUERY = `to:${DOMAIN} -from:me newer_than:1d`; // not mail you sent to an alias yourself
const FRESH_MS = 30 * 60 * 1000; // older mail never pops up (a restart, a late catch-up)

const WORDS = /\b(code|otp|one[- ]time|passcode|pin|verif\w*|confirm\w*|security|sign[- ]?in|log[- ]?in|2fa|two[- ]factor|authenticat\w*)\b/i;

// The alias it was sent to: "netflix@example.com"
function aliasOf(addrs) {
  for (const a of addrs || []) {
    const addr = String((a && a.addr) || a || "").toLowerCase();
    if (DOMAIN && addr.endsWith("@" + DOMAIN)) return addr;
  }
  return "";
}

// "Netflix <info@account.netflix.com>" -> "Netflix"
function serviceName(from) {
  const name = String((from && from.name) || "").trim();
  const addr = String((from && from.addr) || "");
  if (name && !name.includes("@")) return name.replace(/\s*(team|support|no-?reply)$/i, "").trim() || name;
  const host = addr.split("@")[1] || "";
  const parts = host.split(".").filter((p) => !/^(mail|email|e|account|accounts|noreply|no-reply|info|notify|notifications|auth|id|com|net|org|io|co|uk|app)$/i.test(p));
  const w = parts[parts.length - 1] || host || "a service";
  return w.charAt(0).toUpperCase() + w.slice(1);
}

const looksLikeCodeMail = (subject, text) => WORDS.test(`${subject}\n${String(text || "").slice(0, 3000)}`);

// Candidates: 4 to 8 digits (also "123 456" and "123-456"), or 5 to 10
// letters and digits with at least one digit ("A7K-29Q"). Scored by how near
// they sit to words like "code", with years, prices, phone numbers and
// address-looking numbers pushed down.
function findCode(subject, text) {
  const body = String(text || "").replace(/https?:\/\/\S+/g, " ").replace(/ /g, " ").slice(0, 20000);
  const all = `${subject || ""}\n${body}`;
  const out = [];
  const re = /(?<![\w$#.,/:@-])(\d{3}[ -]\d{3}|\d{4,8}|(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9]{3,5}-?[A-Z0-9]{2,5})(?![\w%$@/.,:-]\d|[\w%@/])/g;
  let m;
  while ((m = re.exec(all))) {
    const raw = m[1];
    const code = raw.replace(/[ ]/g, "");
    const digits = code.replace(/\D/g, "");
    const at = m.index;
    const before = all.slice(Math.max(0, at - 80), at).toLowerCase();
    const after = all.slice(at + raw.length, at + raw.length + 40).toLowerCase();
    let score = 0;
    if (/\b(code|otp|passcode|pin)\b[^\n]{0,40}$/.test(before)) score += 6;
    else if (WORDS.test(before)) score += 3;
    if (/^\s*(is|was)\s+(your|the)\b/.test(after)) score += 4;
    if (at < (subject || "").length + 1) score += 2;           // in the subject line
    if (/^\s*$/.test(all.slice(all.lastIndexOf("\n", at) + 1, at)) && /^\s*(\n|$)/.test(after)) score += 2; // alone on its line
    if (/^\d+$/.test(code) && code.length === 6) score += 1;
    if (/^(19|20)\d\d$/.test(code)) score -= 6;                // a year
    if (/[$€£]\s*$/.test(before) || /^\s*(usd|dollars|%)/.test(after)) score -= 6;
    if (/\b(suite|ste|st|street|ave|road|rd|box|floor|unit|apt|zip)\.?\s*$/i.test(before) || /^\s+(\w+\s+){0,2}(st|street|ave|avenue|road|rd|blvd|way|lane|ln|drive|dr|parkway|pkwy)\b/.test(after)) score -= 6;
    if (/\b(phone|call|tel|fax)\b[^\n]{0,15}$/.test(before)) score -= 5;
    if (digits.length > 8 || code.length > 11) score -= 6;
    out.push({ code, score });
  }
  out.sort((a, b) => b.score - a.score);
  const best = out[0];
  if (!best || best.score < 3) return null;
  return { code: best.code, sure: best.score >= 6 && !(out[1] && out[1].score === best.score && out[1].code !== best.code) };
}

// For Claude, when the rules aren't sure
const SYSTEM = "You read one email and find a sign-up or sign-in verification code in it. Answer with the code alone, exactly as written in the email, on one line. If there is no code (only a link, or not a verification email), answer NONE.";
function aiPrompt({ subject, from, text }) {
  return `From: ${from}\nSubject: ${subject}\n\n${String(text || "").replace(/\s+\n/g, "\n").slice(0, 6000)}`;
}
function parseAi(answer) {
  const s = String(answer || "").trim().split(/\s*\n/)[0].replace(/^["'`]+|["'`.]+$/g, "").trim();
  if (!s || /^none$/i.test(s) || s.length > 12 || !/\d/.test(s) || /\s/.test(s)) return null;
  return s;
}

// The notification for one code
function note({ id, code, service, alias }) {
  return {
    kind: "code", key: `code:${id}`, code,
    title: `${code}  ·  ${service}`,
    body: `${alias ? `Sent to ${alias}. ` : ""}Copied, paste it with Ctrl+V`,
  };
}

module.exports = { DOMAIN, QUERY, FRESH_MS, aliasOf, serviceName, looksLikeCodeMail, findCode, SYSTEM, aiPrompt, parseAi, note };
