# Known limitations

## External verification still required

- Supabase migrations and `pg_cron` execution require staging/live verification. The connected Supabase project has the quota RPCs and was checked for the profile-trigger function ACL; retention-job execution and all ownership paths still require staging tests.
- YouTube integration is tested with mocked API responses. A live authorized search and comparison against Google Cloud quota reporting remain outstanding.
- Render has reported the current application commit as live. Proxy-header behavior at the edge, HSTS at the edge, and multi-instance behavior still require deployed verification.

## Product scope

- YouTube discovery and on-demand inspection use the official YouTube Data API. Exact matches and related candidates are separate; YouTube search order does not guarantee lead quality.
- Subscriber counts can be hidden. Country is shown only when declared by the channel and is distinct from the search region.
- LeadSense cannot determine retention, editing quality, thumbnail quality, willingness to hire, revenue, or a reliable service gap from the available fields. It does not fabricate these scores or contact details.
- Channel contact routes, evidence, and notes are manually entered. LeadSense does not crawl creator pages, discover email addresses, verify creator contact routes, or run background refresh. Optional Groq filter interpretation is server-side, signed-in only, and does not invent channels or contact information.
- Billing, subscriptions, email sending, and notifications are not implemented. AI usage requires `GROQ_API_KEY` and the separate AI usage migration. Without it, the deterministic filter helper still works.
- Website Intelligence reads only a bounded set of public HTML pages. It reports metadata, mobile, basic accessibility, contact/CTA, selected-page HTTP, security-header, technology-marker, and HTML response observations. Timing and byte counts are not full-page performance measurements. It does not run site scripts, use Lighthouse, capture screenshots, crawl every link, collect contact details, or save scan history. Service scores rank scan evidence and service fit, not lead willingness or website quality. Optional AI interpretation uses server-side Groq after the user clicks Explain; the server performs a fresh bounded scan and sends compact summaries, not raw HTML. This focused Node implementation does not yet include all analyzer and report features from the ZIP reference. See [website-intelligence-architecture.md](website-intelligence-architecture.md).
- Discovery responses are not cached or stored as API snapshots. Saved creator YouTube ID, URL, and name are scrubbed after 29 days; user-authored labels, notes, evidence, contacts, and stages stay until the user deletes the lead or account.
- Search and quota safeguards are app-side limits, not Google's complete quota usage. Each search results page is a separate request; `search.list` has a separate daily quota bucket. Check the current Google documentation and Cloud Console before setting limits.
- The app shell and UI scripts load from same-origin files, and CSP limits scripts to `'self'`. Inline style attributes remain allowed for existing component styling. Auth animation CSS is injected locally by the auth module, so `style-src` still allows inline styles.
- Render free instances may sleep while idle. The first request after sleep can take longer.
