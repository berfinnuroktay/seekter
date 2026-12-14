#!/usr/bin/env node
// Step 1 of a run: sweep the freehire.me API with the queries in profile/settings.json,
// drop closed / sensitive / wrong-language / stale / off-title / already-tracked postings,
// and print the candidates. Node 20+, no packages.
//
//   node scripts/freehire_sweep.mjs              # sweep, write runs/<today>/freehire.json (--all prints every row)
//   node scripts/freehire_sweep.mjs --detail N   # grep eligibility lines for candidate N (or all)
import fs from "node:fs";
import path from "node:path";
import { ROOT, TODAY, settings, SettingsError, allApps, jobKey, die, runMain, parseArgs } from "./seekter.mjs";
import { fetchResult, sleep, pool, pyRegex, pyDumps, pyStr, htmlUnescape, redirectResult, printRows, focusRegex, markSeen } from "./_shared.mjs";

const OUT = path.join(ROOT, "runs", TODAY);
const ELIG = /[^.\n]*(based in|authori[sz]ed to work|eligible to work|residen|time ?zone|GMT|CET|UTC|countr|relocat|sponsor|visa|hybrid|office|remote|years)[^.\n]*/gi;
let CFG, FH, ALL = false;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// freehire allows an anonymous client 300 requests a minute (x-ratelimit-reset: 60) and then
// answers 429 {"code":"rate_limited","retry_after_seconds":N}. One sweep sends ~180 searches,
// so a second sweep soon after runs into it. A 429 pauses every worker until freehire's own
// time is up, then the same request is asked again; it is never read as "no postings".
const TRIES = 5, MAX_WAIT = 120;
let resumeAt = 0;
// A 429 sets one pause for every request in flight: freehire's budget is per client, not per URL.
function limited(body) {
  let d = null;
  try { d = JSON.parse(body); } catch { /* no body: freehire's default */ }
  const n = Number(isObj(d) ? d.retry_after_seconds : NaN);
  resumeAt = Math.max(resumeAt, Date.now() + Math.min(Number.isFinite(n) && n >= 0 ? n : 10, MAX_WAIT) * 1000);
}
const waitTurn = () => (resumeAt > Date.now() ? sleep(resumeAt - Date.now()) : null);

async function api(url) {
  for (let i = 0; i < TRIES; i++) {
    await waitTurn();
    const { status, body } = await fetchResult(url, 40);
    let d = null;
    try { d = JSON.parse(body); } catch { /* not JSON: a failure, not an empty result */ }
    if (status === 200 && isObj(d)) return d;
    if (status === 429) {
      limited(body);
    } else if (status === 404) {
      return null;
    } else {
      await sleep(1000 * (i + 1)); // a dropped connection or a 5xx: a short pause, then again
    }
  }
  return null;
}

// Where freehire's /go/ redirect points: the employer's link, "" when it is not a redirect,
// or null when freehire would not say (rate limit or network) after every try.
async function goTarget(url) {
  for (let i = 0; i < TRIES; i++) {
    await waitTurn();
    const { status, location, body } = await redirectResult(url);
    if (location) return location;
    if (status === 429) limited(body);
    else if (status === 0 || status >= 500) await sleep(1000 * (i + 1));
    else return "";
  }
  return null;
}

async function search(kw) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(kw)) params.append(k, String(v));
  // default ordering = relevance. Never sort by date (floods off-topic titles).
  if (!("limit" in kw)) params.append("limit", "100");
  const d = await api("https://freehire.me/api/v1/jobs/search?" + params.toString());
  return d && Array.isArray(d.data) ? d.data : null;
}

// Every search term is the candidate's, so an unfilled config stops the run instead of
// sweeping with a default that belongs to someone else's field.
function require(...keys) {
  const missing = keys.filter((k) => !truthy(k in FH ? FH[k] : CFG[k]));
  if (missing.length) {
    die("No freehire " + missing.join(", ") + " in profile/settings.json" +
      " yet. Run /seekter-init, or fill them in by hand (see templates/settings.json).");
  }
}

// Python's truthiness, which the settings checks were written against: [] and {} are false.
const truthy = (v) => !(v === undefined || v === null || v === false || v === 0 || v === "" ||
  (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length));

// Whole days between `iso` and now, or 99 when the date is missing, unparseable or has no
// time zone (Python refused to subtract a naive date from an aware one, and so do we).
function ageDays(iso, now) {
  if (typeof iso !== "string" || !/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(iso) || !/T|\s\d/.test(iso)) return 99;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 99 : Math.floor((now - t) / 86400000);
}

// slug -> resolved apply URL, kept in runs/ (git-ignored) so each posting is resolved once.
const CACHE = path.join(ROOT, "runs", "freehire-urls.json");
function readCache() {
  try { const c = JSON.parse(fs.readFileSync(CACHE, "utf8")); return isObj(c) ? c : {}; } catch { return {}; }
}
function writeCache(c) {
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(c, null, 1), "utf8");
}

async function sweep() {
  require("queries", "categories", "title_keep");
  // A home-country-only candidate sweeps by `countries` alone; one of the two must be set.
  if (!(truthy(FH.regions) || truthy(FH.home_country))) require("regions");
  const jobs = [];
  for (const q of FH.queries) for (const c of FH.categories) for (const r of FH.regions || []) {
    jobs.push({ q, category: c, work_mode: "remote", regions: r });
  }
  if (FH.home_country) for (const q of FH.queries) jobs.push({ q, countries: FH.home_country });
  const rows = new Map();
  let failed = 0;
  for (const res of await pool(jobs, 8, search)) {
    if (!res) { failed++; continue; }
    for (const j of res) rows.set(j.public_slug || j.slug, j);
  }
  const keep = pyRegex(CFG.title_keep, "title_keep");
  const drop = pyRegex(CFG.title_drop || "(?!)", "title_drop");
  const blocked = new Set(CFG.blocked_domains ?? ["gambling"]);
  const langs = new Set(CFG.languages ?? ["en"]);
  const window = parseInt(FH.window_days ?? 3, 10);
  const tracked = new Set(allApps().map((r) => r.job_key));
  const now = Date.now();
  const kept = [];
  const stats = { raw: rows.size, closed: 0, sector: 0, language: 0, title: 0, stale: 0, tracked: 0 };
  for (const [s, j] of rows) {
    const e = j.enrichment || {};
    if (j.closed_at) { stats.closed++; continue; }
    if ((e.domains || []).some((d) => blocked.has(d))) { stats.sector++; continue; }
    if (e.posting_language && !langs.has(e.posting_language)) { stats.language++; continue; }
    const t = j.title ?? "";
    if (!keep.test(t) || drop.test(t)) { stats.title++; continue; }
    const age = ageDays(j.posted_at || j.created_at, now);
    if (age > window) { stats.stale++; continue; }
    kept.push([s, j, t, e, age]);
  }
  // Since Dec 2026 search records carry an empty `url` and only `apply_url`, freehire's own
  // redirect (/api/v1/go/<slug>). Read where it points, once per slug (cached across runs),
  // so dedup and the run see the employer's posting instead of nothing.
  const cache = readCache();
  let unread = 0;
  await pool(kept, 4, async ([s, j]) => {
    if (j.url || !j.apply_url || cache[s]) return;
    const target = await goTarget(j.apply_url);
    if (target) cache[s] = target;
    else if (target === null) unread++;
  });
  writeCache(cache);
  const out = [];
  for (const [s, j, t, e, age] of kept) {
    let url = (j.url || cache[s] || "").replace(/[?&]utm_[^&]*/g, "");
    if (!url.includes("?")) url = url.replace("&", "?");
    if (!url && s) url = `https://freehire.me/jobs/${s}`;
    if (tracked.has(jobKey(url))) { stats.tracked++; continue; }
    const co = j.company;
    out.push({ slug: s ?? null, title: t, company: (isObj(co) ? co.name : co) ?? null, location: j.location ?? null,
      countries: j.countries ?? null, regions: j.regions ?? null, work_mode: j.work_mode ?? null, age, url,
      domains: e.domains ?? null, reality: (j.reality || {}).class ?? null });
  }
  out.sort((a, b) => a.age - b.age);
  markSeen(out, "freehire", (o) => o.slug || o.url);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "freehire.json"), JSON.stringify(out, null, 1), "utf8");
  console.log(pyDumps(stats), `→ ${out.length} candidates  (runs/${TODAY}/freehire.json)`);
  // A search that failed after its retries is postings nobody looked at: say so, so a run does
  // not read a throttled sweep as a quiet market. Running the sweep again a minute later fills it.
  if (failed) console.log(`problem: ${failed} of ${jobs.length} freehire searches failed (rate limit or network); ` +
    "their postings are missing from this sweep. Run it again in a minute.");
  // The row is kept on its freehire link, so it is not lost; but the tracker check cannot match it
  // to an application made on the employer's link. The next sweep asks for that link again.
  if (unread) console.log(`problem: ${unread} freehire apply link${unread === 1 ? "" : "s"} could not be read (rate limit or network); ` +
    "those rows carry freehire.me/jobs/<slug>, so check them against the tracker on the employer's link before a form.");
  printRows(out, (o, i) => `${String(i).padStart(2)} | ${o.age}d | ${pyStr(o.company)} | ${o.title} | ${pyStr(o.location)} | ${[...o.url].slice(0, 80).join("")}`,
    { all: ALL, focus: focusRegex(CFG), file: `runs/${TODAY}/freehire.json` });
}

async function detail(which) {
  const cand = JSON.parse(fs.readFileSync(path.join(OUT, "freehire.json"), "utf8"));
  const idx = which === "all" ? cand.map((_, i) => i) : which.split(",").map((x) => parseInt(x, 10));
  for (const i of idx) {
    const o = cand[i];
    let j = await api("https://freehire.me/api/v1/jobs/" + o.slug);
    if (!j) { console.log(`===== ${i} | ${pyStr(o.company)} | ${o.title}\nproblem: could not read freehire.me/jobs/${o.slug}`); continue; }
    j = isObj(j) && "data" in j ? j.data : j;
    const d = htmlUnescape((j.description || "").replace(/<[^>]+>/g, " "));
    console.log(`===== ${i} | ${pyStr(o.company)} | ${o.title} | ${pyStr(j.countries)} ${pyStr(j.regions)}\n${o.url}`);
    const seen = [];
    for (const m of d.matchAll(ELIG)) {
      const s = [...m[0].replace(/\s+/g, " ").trim()].slice(0, 220).join("");
      if (!seen.includes(s)) { seen.push(s); console.log("  -", s); }
      if (seen.length >= 12) break;
    }
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2), { usage: "node scripts/freehire_sweep.mjs [--detail N] [--all]",
    options: { detail: { default: null }, all: { flag: true } } });
  ALL = a.all;
  try { CFG = settings(); } catch (e) {
    if (e instanceof SettingsError) die(`problem: profile/settings.json is not valid: ${e.message}`);
    throw e;
  }
  FH = CFG.freehire || {};
  return a.detail ? detail(a.detail) : sweep();
}

await runMain(main);
