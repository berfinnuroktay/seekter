// Helpers the sweep and import scripts share. Node 20+, no packages.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { die, ROOT, TODAY } from "./seekter.mjs";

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
  return (await redirectResult(url, timeoutSec)).location;
}

// The same request with its status and body, so a caller can tell a 429 from "no redirect".
// `location` is "" when the answer is not a redirect; status 0 is a dead connection.
export async function redirectResult(url, timeoutSec = 20) {
  if (process.env.SEEKTER_HTTP) {
    mock ??= (await import(pathToFileURL(process.env.SEEKTER_HTTP).href)).default;
    const r = await mock(url, null);
    if (r === null || typeof r !== "object") return { status: 200, location: "", body: String(r ?? "") };
    const location = r.location ? String(r.location) : "";
    return { status: r.status ?? (location ? 302 : 200), location, body: String(r.body ?? "") };
  }
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(timeoutSec * 1000) });
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") || "" : "";
    return { status: res.status, location: loc ? new URL(loc, url).href : "", body: loc ? "" : await res.text() };
  } catch {
    return { status: 0, location: "", body: "" };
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
// Rows marked `seen_before` (see markSeen) were in an earlier day's file: they stay in this
// one and are counted in one line instead of printed again. `same` gives a row's printed fields
// without its link: rows that would print the same company, title and location under different
// links are printed once, with the other indexes after it (measured 14 Dec 2026: Tether's
// Recruitee board lists one role 5-11 times, a separate link per country).
export function printRows(rows, line, { all = false, focus = null, cap = 40, file = "", same = null } = {}) {
  if (all) { rows.forEach((r, i) => console.log(line(r, i))); return; }
  const inFocus = rows.map((r, i) => [r, i]).filter(([r]) => !focus || focus.test(r.title ?? r.header ?? ""));
  const fresh = inFocus.filter(([r]) => !r.seen_before);
  const shown = focus ? fresh : fresh.slice(0, cap);
  const groups = new Map();
  for (const [r, i] of shown) {
    const k = same ? same(r) : i;
    if (groups.has(k)) groups.get(k).more.push(i); else groups.set(k, { r, i, more: [] });
  }
  for (const { r, i, more } of groups.values()) {
    console.log(line(r, i) + (more.length ? `  (+${more.length} same role, other links: ${more.join(",")})` : ""));
  }
  const outside = rows.length - inFocus.length, seen = inFocus.length - fresh.length, past = fresh.length - shown.length;
  const tail = `all ${rows.length} are in ${file}, --all prints them`;
  if (seen) console.log(`… ${seen} seen in earlier runs not printed; ${tail}`);
  if (outside) console.log(`… ${outside} more not printed (outside title_focus); ${tail}`);
  if (past) console.log(`… ${past} more not printed (past the first ${cap}); ${tail}`);
}

// Which rows a sweep has already put in an earlier day's file. runs/seen-<name>.json (git-ignored,
// like all of runs/) keeps key -> {first, last} dates; each row gets `seen_before` (first seen
// before today) and `first_seen`. A row only changes how it is printed: it stays in the day's
// file, and no filter or dedup reads these fields. A second sweep on the same day prints the
// same rows as the first, so a run that stopped half-way loses nothing. Keys not seen for
// 60 days are dropped; if one comes back it is simply new again.
export function markSeen(rows, name, keyOf) {
  const file = path.join(ROOT, "runs", `seen-${name}.json`);
  let rec = {};
  try { rec = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch { rec = {}; }
  for (const r of rows) {
    const k = keyOf(r);
    if (!k) { r.seen_before = false; r.first_seen = TODAY; continue; }
    const e = rec[k] ?? (rec[k] = { first: TODAY, last: TODAY });
    r.seen_before = e.first < TODAY;
    r.first_seen = e.first;
    e.last = TODAY;
  }
  const cutoff = new Date(Date.parse(TODAY) - 60 * 86400000).toISOString().slice(0, 10);
  for (const [k, e] of Object.entries(rec)) if (!(e && e.last >= cutoff)) delete rec[k];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rec), "utf8");
  return rows;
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
