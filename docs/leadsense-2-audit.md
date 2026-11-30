# LeadSense 2.0 repository audit

## Repository inspected

This is the single Node.js repository. Its public entry point is `server.mjs`; the existing UI lives in `outputs/`; YouTube discovery and website scanning use the official YouTube Data API and `lib/website-intelligence.mjs`. Database definitions are in `schema.sql` and versioned SQL files in `migrations/`. Automated coverage is in `test/` and `e2e/`.

The inspected tree contains **no Python WebSignal package, Python AI provider, Pydantic schemas, Playwright scan worker, screenshot capture pipeline, durable job queue, private report store, or source-code scanner**. Playwright is present only as a development dependency for browser tests. The separate WebSignal implementation described in the request cannot be reused from this checkout; the Node scanner is the only available scanning engine. This audit does not silently substitute a second scanner or claim absent features work.

## Work implemented in this branch

- Added a Groq-compatible structured JSON provider with a server-only key, configurable model, bounded timeout/retries, Retry-After support, safe errors, and token usage extraction.
- Added evidence validation for website scan interpretation: the model can refer only to scan finding/opportunity IDs; unsupported business-intent claims and unobserved measurements cause the generated interpretation to be discarded.
- Connected YouTube natural-language interpretation to Groq for signed-in users. The result remains a draft for review; the deterministic parser remains the fallback and search execution stays a separate user action.
- Replaced the browser-to-local-Ollama integration with same-origin server requests. WebSignal analysis re-runs a bounded scan on the server and sends compact finding summaries rather than raw HTML.
- Added shared daily global, per-feature, and per-user counters plus token/latency totals. Usage data stores no prompts or model outputs and prunes daily rows after 90 days. The migration has not been applied to any Supabase project.
- Added Render environment entries for the server-only Groq key and bounded configuration.
- Added mocked provider, grounding, and HTTP route integration tests.

## Current WebSignal capabilities and boundaries

The existing Node scanner is a bounded public-HTML scanner with source-linked metadata, mobile, accessibility, enquiry-path, response-header, technology-marker, and HTML response observations. It supports quick and wider scans (up to 5 or 10 pages), filters unsafe addresses and redirects, and labels potential service matches from observed evidence. AI is an optional explanation layer and cannot change the deterministic scan or score.

It does not execute website JavaScript, capture desktop/mobile screenshots, measure browser runtime/API traffic, run OWASP ZAP, capture TLS/cookie/DNS-security evidence comprehensively, export PDF/JSON reports, compare saved scans, or run in a durable worker. Reports are transient. The requested 5/10/20/30 crawl modes, discovered/skipped coverage and cancellation are not implemented. The existing scan route must not be described as a full-site audit.

Source Code Intelligence, infrastructure integrations, durable job recovery, private screenshot storage, exports, and report history are not present. Implementing those safely requires a separate approved design and isolated worker/storage components; no infrastructure or new public attack surface was added in this milestone.

## Security and rollout notes

- Groq calls run on the Node server and require authenticated users. No Groq key is embedded in browser assets.
- Search interpretation only returns draft filters. No AI-created channels, contacts, retention estimates, creator scores, or purchase-intent estimates are introduced.
- WebSignal sends compact scan summaries to Groq only when the user asks. Raw page HTML is not sent.
- `migrations/008_ai_usage_limits.sql` must be applied to the intended staging database before enabling Groq in production. `schema.sql` includes the same AI usage objects for new databases.
- No live migration, Git push, or production deployment was performed.
- Browser end-to-end tests could not run because this environment has no installed Playwright Chromium binary. Unit/API tests ran with mocked external services.
