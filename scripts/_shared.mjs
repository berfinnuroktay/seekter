// Helpers the sweep and import scripts share. Node 20+, no packages.
import { pathToFileURL } from "node:url";
import { die } from "./seekter.mjs";

export const UA = "Mozilla/5.0 seekter";

let mock;
// One request, with its status. SEEKTER_HTTP names a module whose default export answers
// instead of the network, which is how the tests run without it. `post` sends a JSON body instead (Workday's public job search is a POST); the fake gets it as
// its second argument and may answer a string (status 200) or {status, body}.
export async function fetchResult(url, timeoutSec = 40, post = null) {
  if (process.env.SEEKTER_HTTP) {
    mock ??= (await import(pathToFileURL(process.env.SEEKTER_HTTP).href)).default;
    const r = await mock(url, post);
    return r !== null && typeof r === "object" ? { status: r.status ?? 200, body: String(r.body ?? "") } : { status: 200, body: String(r ?? "") };
  }
  try {
    const init = { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(timeoutSec * 1000) };
    if (post) Object.assign(init, { method: "POST", body: JSON.stringify(post),
      headers: { ...init.headers, "content-type": "application/json", accept: "application/json" } });
    const res = await fetch(url, init);
    return { status: res.status, body: await res.text() };
  } catch {
    return { status: 0, body: "" };
  }
}

// GET a URL and return its body as text, or "" on any failure (like `curl -sS` did: the
// body of a 404 is still returned, a dead connection returns nothing).
export async function getText(url, timeoutSec = 40, post = null) {
  return (await fetchResult(url, timeoutSec, post)).body;
}

// Where a redirect points, without following it: one request to `url`, none to the target.
// Returns "" when the answer is not a redirect. The fake network answers {status, location}.
export async function redirectTarget(url, timeoutSec = 20) {
  if (process.env.SEEKTER_HTTP) {
    mock ??= (await import(pathToFileURL(process.env.SEEKTER_HTTP).href)).default;
    const r = await mock(url, null);
    return r !== null && typeof r === "object" && r.location ? String(r.location) : "";
  }
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(timeoutSec * 1000) });
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") || "" : "";
    return loc ? new URL(loc, url).href : "";
  } catch {
    return "";
  }
}

export async function getJson(url, timeoutSec, fallback, post = null) {
  try { return JSON.parse(await getText(url, timeoutSec, post)); } catch { return fallback; }
}

// Run `fn` over `items` with at most `n` in flight; results keep the input order.
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What a sweep prints. Everything it found is already in its JSON file, and every printed line
// is read by the agent again on each step of a run, so by default only the rows that match
// `title_focus` (settings) are printed, or the first `cap` rows without one. Each row keeps its
// index in the file, which is what `--detail N` takes. `all` prints every row, as before.
// Measured 14 Dec 2026: one run's employer sweep printed 905 rows, most of them roles no one
// would open, and the sweeps' output was about a quarter of the session's token use.
export function printRows(rows, line, { all = false, focus = null, cap = 40, file = "" } = {}) {
  let shown = rows.map((r, i) => [r, i]);
  if (!all) shown = focus ? shown.filter(([r]) => focus.test(r.title ?? r.header ?? "")) : shown.slice(0, cap);
  for (const [r, i] of shown) console.log(line(r, i));
  const hidden = rows.length - shown.length;
  if (hidden) {
    const why = focus ? "outside title_focus" : `past the first ${cap}`;
    console.log(`… ${hidden} more not printed (${why}); all ${rows.length} are in ${file}, --all prints them`);
  }
}

// The optional `title_focus` setting as a pattern, or null when it is not set.
export const focusRegex = (cfg) => (cfg.title_focus ? pyRegex(cfg.title_focus, "title_focus") : null);

// The profile's title filters were written for Python's `re`. Translate the few spellings
// JavaScript reads differently, and say which setting is broken rather than crash on it.
export function pyRegex(src, name) {
  const js = src.replace(/\(\?P</g, "(?<").replace(/\(\?P=(\w+)\)/g, "\\k<$1>").replace(/\\Z/g, "$(?![\\s\\S])").replace(/\\A/g, "^");
  try { return new RegExp(js, "i"); } catch (e) {
    die(`problem: ${name} in profile/settings.json is not a valid pattern: ${e.message}`);
  }
}

// json.dumps(obj) for a flat object: Python's default separators put a space after , and :.
export function pyDumps(obj) {
  return "{" + Object.entries(obj).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ") + "}";
}

// str() of a value the way Python would print it inside an f-string.
export function pyStr(v) {
  if (v === undefined || v === null) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (Array.isArray(v)) return "[" + v.map(pyRepr).join(", ") + "]";
  return String(v);
}
function pyRepr(v) {
  if (typeof v === "string") return v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replace(/'/g, "\\'")}'`;
  return pyStr(v);
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…", bull: "•", middot: "·", copy: "©", reg: "®",
  trade: "™", euro: "€", pound: "£", times: "×", eacute: "é", egrave: "è", uuml: "ü", ouml: "ö", auml: "ä",
  ccedil: "ç", szlig: "ß" };
// Readable text from an HTML fragment or page: scripts and styles dropped, block ends kept as
// line breaks. Unescaped before and after the tags go, because some APIs (Greenhouse) send the
// HTML itself escaped.
export function htmlText(s) {
  return htmlUnescape(htmlUnescape(String(s || ""))
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|li|\/p|\/li|\/h\d|\/div|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t ]+/g, " ").replace(/ *\n[\s]*/g, "\n").trim();
}

export function htmlUnescape(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}
