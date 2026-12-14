# freehire.me

Use the **API from the cloud shell with `curl`**. No key, no browser, no login. Base `https://freehire.me/api/v1` (docs `https://freehire.me/docs/api`).

| Endpoint | Purpose |
|---|---|
| `GET /jobs/search` | `q`, `limit` (max 100), `offset`, plus every facet as a filter |
| `GET /agent/jobs/search` | same, plus `description_format=text|markdown|html` for full descriptions |
| `GET /jobs/facets?q=...` | available filter values with counts |
| `GET /jobs/{slug}` | one posting, full description + `enrichment` (closed postings too) |
| `GET /jobs/{slug}/apply-form` | **ATS provider + required fields + screening questions**, before opening the form |

Response shape: `{ data: [...], meta: { limit, offset, total } }`.

**Ordering — measured, important.** Leave the default ordering (relevance). With default ordering 100 of the first 100 titles matched the query and the results were still fresh (median age 2–15 days). With `sort=posted_at&order=desc` only 19–56 of 100 matched, which floods the run with title collisions from unrelated industries. For a daily run: query by relevance, then drop anything whose `posted_at` is older than the run window on your side.

**`q` orders but does not narrow.** A two-word job title reported ~366k total. Combine `q` with `category` and keep a title filter as a second pass.

Filter keys: `category`, `countries`, `regions`, `work_mode`, `posting_language`, `domains`, `seniority`, `employment_type`, `english_level`, `salary_currency`, `salary_period`, `company_size`, `company_type`, `relocation`, `requires_clearance`, `role_type`, `skills`, `source`, `visa_sponsorship`, `is_tech`, `cities`, `collections`, `ai_interview`, `auto_apply_available`, `reality`.
- `regions`: there is **no `worldwide`**; use `global`. Others: `eu`, `uk`, `mena`, `emea`, `europe`, `turkey`, `north_america`, `latam`, `apac`, `africa`, `cis`.
- **`regions=turkey` returned 0** (6 Oct 2026) while `countries=TR` returned 314 for a two-word backend title. For a home-country-only candidate, leave `regions` empty and set `home_country`; the sweep then runs only the `countries` pass.
- **Turkish postings are mostly `source: whatjobs-tr`** and their `url` is a `tr.whatjobs.com/pub_api__cpl__…` link that redirects to a JobLeads sign-up wall. The record carries no original URL. Treat each as a lead: resolve the employer's own posting (LinkedIn, the company careers page, Kariyer.net) or skip it. Measured 17 Oct 2026: `tr.whatjobs.com` stopped resolving at all (DNS NXDOMAIN), so the link cannot even be opened; the title and company in the freehire record are the only lead.
- Design work is spread across `category` = `design`, `frontend`, `engineering_design`, `product`. Query each.

Per-record fields worth using:
- `enrichment.domains` → sector. `gambling` is tagged; drop it before anything else.
- `enrichment.posting_language` → drop postings not in the profile's accepted languages.
- `countries`, `regions`, `visa_sponsorship` → pre-filter only. **Not authoritative:** "global" has repeatedly turned out to be an explicit country list on the ATS page.
- `closed_at` → drop if set.
- `reality` → `{class: fresh|stale, age_days, repost_count, mass_posting_count, fake_freshness}`. `mass_posting_count ≥ 3` is the "one text republished under many titles" pattern (EWOR: 10+ variants, every apply URL 404). Push these to the end or skip; a legitimate multi-team hire can also trip it, so check before discarding.
- **`url` is empty in search results** (measured 14 Dec 2026: 309 of 312 records had `url: ""`). Records carry `apply_url` instead, freehire's own redirect `freehire.me/api/v1/go/<slug>?src=web`, whose `Location` header is the employer's posting. `freehire_sweep.mjs` reads that header (one request to freehire, none to the employer), caches it per slug in `runs/freehire-urls.json`, and dedups on it; a record with neither link gets `freehire.me/jobs/<slug>`. Before the fix the sweep's tracker check saw nothing: the same day's sweep dropped 0 tracked postings, after it 44.
- `url` → the apply link. It can be the employer's ATS, **another aggregator (Adzuna seen as the top result)**, or a Telegram post (`t.me/...`, skip: no messaging on the user's behalf). Resolve to the real employer before applying.
- **`arc.dev/remote-jobs/j/…` records are LinkedIn postings.** Measured 5 Nov 2026: 17 of a day's 37 candidates came through arc.dev, and every one resolved to a LinkedIn job. The page carries the source in its embedded JSON as `"url":"https://<cc>.linkedin.com/jobs/view/<slug>-<id>"` (fetch with a browser user agent and take the first `"url"` that is not arc.dev). Dedup on `https://www.linkedin.com/jobs/view/<id>/`, not on the arc.dev link, and read them in the LinkedIn step: through a detail request in `read` mode, or as unresolved leads in `email` mode. Five of the 17 were already in the tracker under their LinkedIn id.

Pitfalls:
- **Rate limit: 300 requests a minute per anonymous client** (headers `x-ratelimit-limit: 300`, `x-ratelimit-reset: 60`). Past it the API answers **429** `{"code":"rate_limited","retry_after_seconds":N,"limit":300,"budget":"publicread"}`. Measured 14 Dec 2026: one sweep sends 182 searches (14 queries × 4 categories × 3 regions + 14 country searches) plus the `/go/` lookups, so a second sweep soon after found 2,434 raw postings instead of 3,277, and later none, because each 429 was read as an empty result. `freehire_sweep.mjs` now pauses every search until `retry_after_seconds` is up and asks the same search again (5 tries); a search that still fails is counted in a `problem: N of M freehire searches failed` line. Treat that line as postings not yet read, never as a quiet market: run the sweep again a minute later. The `/go/` lookups count toward the same budget and get the same pause and retries; a link still unread keeps its row on `freehire.me/jobs/<slug>` (uncached, asked again next sweep) and is named in a `problem: N freehire apply links could not be read` line, because the tracker check cannot match that row to an application made on the employer's link.
- The API returns **403 to Python's default user agent**. curl and Node `fetch` pass. Always send an explicit `User-Agent`.
- The Pro plan's "unattended applications" bypasses dedup and every filter. Don't use it. CLI install or API keys are the user's call.

Sweep: `node scripts/freehire_sweep.mjs` runs the pattern below with the profile's own values and writes `runs/<date>/freehire.json`; `--detail <n>` greps one candidate's eligibility lines.
- One search per query × category × region with `work_mode=remote`, then one per query with `countries=<home country>` and no work mode (for the on-site and hybrid exceptions in the profile). `limit=100`, default ordering (relevance); never sort by date.
- Then drop `closed_at`, a blocked domain, a language outside the profile's list, anything older than the window, the title filters, and anything already in the tracker.

UI fallback (browser): `https://freehire.me/jobs?q=<search>&regions=europe,global&posted=1w`. `categories=design` is ignored in the UI; use `q`. Cards: `[...document.querySelectorAll('a')].filter(a=>/^\/jobs\//.test(a.getAttribute('href')||''))`. Real apply link on a detail page: `[...document.querySelectorAll('a')].filter(e=>/^apply$/i.test(e.innerText.trim())).map(e=>e.getAttribute('href'))`.

- **Himalayas links are a dead end twice over.** Measured 19 Oct 2026 on three candidates (`himalayas.app/companies/<co>/jobs/<slug>`): each page carried a "<Country> only" badge that the freehire record did not show (one description even promised remote work across several countries), and every Apply button led to `himalayas.app/signup/talent`, an account wall. Read the badge before anything else; with a single-country badge the posting is closed without opening a form.
