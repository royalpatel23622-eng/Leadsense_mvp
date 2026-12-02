# Website Intelligence architecture

## Current production path

The LeadSense website intelligence page and the CRM's saved-website scan both use the Python WebSignal service as their current analysis engine.

1. The browser sends a scan request to the Node app.
2. Node checks the signed-in user and, for a CRM scan, confirms the saved prospect belongs to that user.
3. Node sends the target URL and verified owner ID to Python over the server-to-server interface using the shared bearer token.
4. Python validates and queues the bounded scan, runs its worker, and stores an owner-scoped report.
5. The browser reads status and report through Node's authenticated proxy.

The browser never receives the internal WebSignal token and cannot set the report owner. WebSignal public pages are scanned without sign-in or private page access. Free Render services may sleep; Node allows a bounded cold-start timeout and returns safe service errors.

## Compatibility routes and legacy code

The `/api/website-intelligence` and `/api/website-intelligence/analyze` compatibility routes now enqueue the canonical Python scan and return schema version 2. CRM scans and `/api/websignal/scans*` use the same Python engine. `lib/website-intelligence.mjs` remains as unreferenced legacy code and compatibility tests; no active website-analysis route imports it. Add future analysis rules to Python only.

## Python WebSignal capabilities

The Python service validates public target URLs, rechecks resolved addresses and redirects, pins HTTP connections to checked public addresses, crawls a bounded set of same-site pages, and stores scan status and page outcomes, findings, opportunities, AI interpretation, and reports in its separate database. Its durable worker uses atomic PostgreSQL row locks, leases, retries, and cancellation. Its report includes evidence and limitations. Browser-based inspection remains disabled in production (`USE_BROWSER=false`): Chromium resolves its own DNS and the Render service has no verified network egress isolation.

PageSpeed Lighthouse lab results and optional CrUX real-user field data are separate. CrUX is disabled by default. Service-profile overrides may change mapped opportunity labels, relevance, coverage, or enabled state; they cannot change finding evidence. Business activity and buying intent are not measured. Contact-path extraction with correction/deletion controls is not implemented and must remain off pending that work and a legal review.

The reports can be viewed in LeadSense. The Python service also has its own standalone UI and API. Only the LeadSense Node proxy should be used by the integrated product frontend.

Not every check is available in every environment. Missing or unavailable evidence must not be presented as a confirmed website defect. The scanner does not prove buying intent or financial capacity. AI interpretation is optional and grounded in the saved report.

## Required server settings

Configure these as server-side environment variables in Render:

- `WEBSIGNAL_SERVICE_URL`: the Python WebSignal service's HTTPS URL.
- `WEBSIGNAL_INTERNAL_TOKEN`: the same high-entropy secret on the Node and Python services, preferably through a Render environment group.
- `DATABASE_URL`: Python service database connection.
- `GROQ_API_KEY`: optional, server-only AI provider credential.
- `PAGESPEED_API_KEY`: optional, server-only Google PageSpeed Insights key. If absent or unavailable, the regular scan still completes; the report labels lab data as unavailable. Lab scores are not CrUX or real-user field data.
- `CRUX_ENABLED=false`, `CRUX_API_KEY` (optional), and `CRUX_TIMEOUT_SECONDS`: optional CrUX field-data integration. Leave disabled unless a key is configured.
- `WEBSIGNAL_SERVICE_PROFILES={}` (optional): JSON object keyed by rule ID; see the WebSignal README for bounded supported fields.

Never expose these settings in frontend JavaScript or commit their values. The health endpoint indicates service capabilities, not successful end-to-end scanning; verify by running an authenticated scan and opening its report.

## Remaining compatibility risk

The legacy `lib/website-intelligence.mjs` file and direct unit tests remain in source control. They are not imported by the active server routes. Keep this module out of new runtime paths; remove it only after reviewing downstream consumers and its test coverage.
