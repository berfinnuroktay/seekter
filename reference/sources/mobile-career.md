# Mobile.Career

A job board for mobile engineers only (iOS, Android, Flutter, React Native, mobile leads). It collects postings from employers' own systems (Greenhouse, Lever, Ashby, Workday, Teamtailor, SmartRecruiters…) and links each one back to the employer's form. No account is needed to read it, and applying happens on the employer's site.

## It is not an employer

**Mobile.Career reposts its jobs on LinkedIn under the name "Mobile Career".** Measured 15 Dec 2026: one "Senior iOS Engineer · Mobile Career · Remote" card came in through six of one candidate's alerts in a single day. The posting behind it was an employer's own job, open to the US and Canada only. Treat a LinkedIn card from "Mobile Career" like an aggregator card: the company on the card is the board. Find the employer on mobile.career (same title, same date) and dedup and filter against the employer's posting. Never record "Mobile Career" as the company.

## Reading it without a browser

- **`https://mobile.career/sitemap.xml` lists every job** (706 `/jobs/<slug>` URLs on 15 Dec 2026, plus `/companies/`, `/locations/` and category pages). The slug is `<company>-<title>-<id>`, so title filters run on the slug before any page is fetched.
- **A job page is server-rendered HTML** and carries everything triage needs:
  - a `JobPosting` JSON-LD block: `title`, `hiringOrganization.name`, `datePosted`, `validThrough`, `jobLocationType` (`TELECOMMUTE` for remote);
  - the location line, a `<span class="text-sm text-gray-600">` right after the map-pin icon (`<path d="M20 10c0 4.993…">`), e.g. `Canada - Remote (ON, AB, BC, or NS Only)`;
  - the employer's apply link with `utm_source=mobile_career` appended. Strip the `utm_` parameters, then run `check`, `live.mjs` and `posting.mjs` on that URL, not on the mobile.career page.
- The `/jobs` and category pages (`/remote-ios-jobs`, `/swift-developer-jobs`…) render only 20 rows server-side; use the sitemap, not them. A country page (`/locations/<country>`) can render no jobs at all, even when jobs open to that country exist. There is no feed or public API (`/feed`, `/rss`, `/api/jobs` are 404). `robots.txt` allows everything except `/_next/static/` and the admin paths.
- Pace the page fetches (about 300 ms apart worked) and fetch only slugs not seen on an earlier run.

## What it held, 15 Dec 2026

- 706 jobs. 359 passed a mobile/iOS title filter on the slug (junior, staff, Android-only and Flutter-only dropped). 203 of the 359 were `TELECOMMUTE`.
- **It is not fresh.** By `datePosted`: Aug 104, Sept 36, Oct 161, Nov 48, Dec (to the 15th) 10. Every run should read only the slugs new since the last one, and expect a handful.
- Locations lean US, Germany, UK, Brazil and Asia. Of the 359, about a dozen were open to Europe or worldwide.
- It found postings no other source had that day: three Raya Senior iOS roles (Lever, `Remote`, Lever `country: US`) and SimpleStudy's Senior iOS Engineer (Ashby, "Remote in Europe", Portugal relocation possible). Two other Europe/EMEA rows were really a Portugal-residence role and a hybrid Tbilisi/Limassol office role, so the location still has to be read from the employer's posting.

## Each run

1. Fetch the sitemap; keep the `/jobs/` URLs not in the previous run's `runs/<date>/mobile-career.urls`; save today's full list the same way.
2. Title filter on the slug (the profile's `title_keep` / `title_drop`), then fetch only those pages and read title, company, date, location and apply link as above.
3. From there the employer's posting is an ordinary candidate: `check`, `live.mjs`, `posting.mjs` on the apply URL. The source in the tracker is `mobile-career`.
