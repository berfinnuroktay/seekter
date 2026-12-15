# LinkedIn

## The rule, and why

LinkedIn's help page on prohibited software says it does not permit "browser plug-ins, or browser extensions that scrape, modify the appearance of, or automate activity on LinkedIn's website", and that members using them "risk having their accounts restricted or shut down" ([help article](https://www.linkedin.com/help/linkedin/answer/a1341387), [User Agreement §8.2](https://www.linkedin.com/legal/user-agreement)). Seekter drives the browser through an extension, so anything it does on LinkedIn falls inside that sentence. The risk is to the user's account, not to one application. The User Agreement also rules out the obvious workaround: one account per person, and none for someone LinkedIn has already restricted.

The useful work is filling forms, not finding postings, so Seekter treats LinkedIn as a place to **read from at most**, never to act on.

**Never, in any mode, even when asked:**
- fill or submit **Easy Apply**, or open its modal;
- any action that writes: apply, save, dismiss, follow, connect, message, react, create or edit an alert, resume or discard a draft.

**What it may do depends on `linkedin.mode` in `profile/settings.json`:**

| Mode | LinkedIn pages and APIs | Where LinkedIn postings come from |
|---|---|---|
| `email` (**default**) | Never opened, never called, not even with `curl` | Job-alert emails in the inbox, plus links the user brings (`your-links.md`) |
| `read` (opt-in) | Read only, within the limits in `linkedin-read.md` | All of the above, plus searches, the notification feed and job details |

`read` is only ever switched on by the user, after `/seekter-init` (or a chat request) has told them in plain words that it is against LinkedIn's terms and that the risk to their account is theirs. Record their answer, quoted, in the profile. A run never switches it on by itself.

**In `read` mode, also read `linkedin-read.md`:** its limits, stop signals, searches, the notification feed, the detail endpoint and the geoIds. In `email` mode that file is not needed.

## Mode `email`: alert emails

The user's own job alerts, delivered **by email**, arrive in the inbox without anyone touching LinkedIn. Seekter reads the mail, not the site.

1. **Read the alert mails** with the method in `inbox.md`. From each card take the company, the title, the location line and the job id (the number in the `/jobs/view/<id>` href, read from the mail's HTML, never by opening the link).
2. **Dedup on the id first:** `node scripts/seekter.mjs check --json <file>` with `{"url": "https://www.linkedin.com/jobs/view/<id>/", "company": "<company>"}` (the company name comes from the mail, so it goes in a file, not on the command line). Writing the URL as a string is how `check` keys it (`linkedin:<id>`); it is not opened. A bare number is only normalised by `check-many`, not by `check`, and passes as new. Most records are keyed on the employer's apply URL, so the id check is the cheap first filter and step 4's check on the apply URL is the real one.
3. **Resolve the employer's own posting off LinkedIn.** Probe the public board APIs, matching the title:
   - `boards-api.greenhouse.io/v1/boards/<co>/jobs`
   - `api.ashbyhq.com/posting-api/job-board/<co>`
   - `api.lever.co/v0/postings/<co>?mode=json`
   - `POST apply.workable.com/api/v3/accounts/<co>/jobs`
   - the company's own `/careers` page, or a web search for `"<title>" "<company>"`.

   The slug is usually the company name lower-cased, with or without hyphens; try two or three spellings before giving up.
4. **Found** → an ordinary candidate from here: dedup again on the apply URL, filter (`/seekter-run` §2), fill. Put the LinkedIn id in `--notes` so a later alert for the same job dedups.
4b. **A job board can post on LinkedIn under its own name.** "Mobile Career" cards are reposts by the mobile.career board (`mobile-career.md`), not an employer: resolve the employer there before dedup, and never record the board as the company.
5. **Not found, or Easy Apply** → the report's **"On LinkedIn, yours to send"** list with the LinkedIn URL, and `pending` in the tracker.

**A digest mail is a sample, not the list.** Measured 4 Oct: a mail headed "30+ new jobs match your preferences" carried 6 job cards and a "See all jobs" link. The other 24 are only on LinkedIn. Narrow alerts that match a handful of postings a day lose almost nothing to this cap; broad ones lose most of their matches. In `email` mode that is the main lever, and it is the user's to pull (next section).

## Setting up the alerts (the user does this, on LinkedIn)

Seekter cannot create or edit alerts. It tells the user what to set up: one alert per row of `linkedin.searches`, delivered by **Email**, to the address the inbox step reads. What was measured about alert quality:

- **No quotes.** Measured over 7 days:

  | Query shape | Quoted | Unquoted |
  |---|---|---|
  | Two-word niche title · EEA · remote | **0** | 25 |
  | Two-word niche title · Worldwide · remote | 7 | 25 |
  | Title with a slash variant · EEA · remote | 13 | 25 |
  | Common two-word title · EEA · remote | 25 | 25 |

- **LinkedIn does not stem or merge title variants.** Each variant the candidate's field uses needs its own alert.
- **EEA excludes the UK, Switzerland and every non-EEA European country.**
- **The Remote filter hides hybrid and on-site roles**, so a relocation geography needs a second alert without it.
- **Small markets:** alert on the broadest single word of the discipline; local postings use local title conventions.
- **Narrow beats broad** because of the six-card cap above. Prefer several narrow alerts to one broad one.
- **Worldwide may not be available for an alert any more.** Measured 11 Dec 2026, by a candidate in Türkiye: the location field no longer offered "Worldwide", and a search URL carrying `geoId=92000000` (with and without `location=Worldwide`, with `f_WT=2`) opened with the location switched to the member's own country. Do not plan an alert set around Worldwide rows: use EMEA (or the widest region that holds the home country) for remote alerts, and keep Worldwide only as a read-mode row (no alert). Read mode is not affected by what the alert UI offers.
- **LinkedIn caps a member at 20 job alerts** (measured 11 Dec 2026). With the six-card digest cap, spend the slots on narrow title x region rows and drop rows a wider alert already covers before adding near-duplicates.
- **Alert URLs now use `/jobs/search-results/`**, and the saved alert shows its filters ("Filters: Remote", "Hybrid · On-site") in Manage job alerts. The filter is carried in an `f_SAL` parameter on those URLs, not `f_WT`; read the filter from the alert list, not from the parameter.
- **Writing a whole sentence into the new search box makes the sentence the keyword.** An alert saved from a natural-language search ("Full-time iOS Engineer… open to remote roles in …") kept the full sentence as its keywords and matched almost nothing. Type one title per alert.
- **Job preferences ("Open to work") titles are a closed taxonomy**, max 5. Pick the nearest standard title and note the substitution in the profile.

## Easy Apply

Listed, never filled, in both modes. The report gives each one's LinkedIn URL and the CV to pick, and the user sends them.

**Before listing an Easy Apply posting, look for the same role on the employer's own board.** An empty `companyApplyUrl` only says how LinkedIn takes the application, not that the employer has no form of its own. When the job page's URL carries `applicantTrackingSystemName=Greenhouse` (or another ATS), LinkedIn is feeding that ATS, and the employer usually publishes the same posting there. Measured 5 Nov 2026: ESW's "Senior Product Design Engineer" was listed as Easy Apply at fit 3 from the alert card alone; `boards-api.greenhouse.io/v1/boards/esw/jobs` held the identical role, whose full posting read as fit 5 and which was submitted as a company form the same day. Probe the board API (tenant = the company's slug) before writing the Easy Apply list, and fill the company form instead when it exists.
