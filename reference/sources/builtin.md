# Built In (remote, by country)

`https://builtin.com/jobs/remote/<region>/<country>?search=<keyword>` lists remote postings that Built In tags as open to that country. Free, no login, and plain `curl` with a browser user agent returns the cards; no browser needed.

**Read the cards from the HTML.** Each card's title link carries `data-id="job-card-title"` and `data-alias="/job/<slug>/<id>"`; the job page is `https://builtin.com/job/<slug>/<id>`. That page holds JSON-LD with `hiringOrganization.name` and `datePosted`, which is enough to dedup and to drop stale listings before resolving the employer's own posting.

**Measured 11 Dec 2026** on `remote/mena/turkey?search=ios` (19 cards on the first page): the country tag held up, the iOS cards were genuinely remote roles open to the candidate's country, but every on-target one was either already in the tracker (a posting applied to by hand, one pending hand-off) or 2-4 months old. Built In keeps old cards on the list; filter on `datePosted` (keep the last 14 days) before opening anything. Expect a handful of matches a week, mostly overlap with the watchlist and freehire: a weekly check, not a daily one.

- The search is loose: "ios" also returned design, security, marketing and Android cards. Title-filter with `title_keep` / `title_drop`.
- Resolve the employer's own posting (the job page links out to it) and run `check` on that URL, not on the Built In one.
