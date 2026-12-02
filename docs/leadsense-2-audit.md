# LeadSense engineering audit

## Repository and architecture

This repository contains the Node.js application (`server.mjs`, `lib/`, and `outputs/`), Supabase schema and migrations (`schema.sql`, `migrations/`), and the Python WebSignal service (`python/websignal/`). Render defines the Node and Python web services in `render.yaml`. The Python service owns WebSignal crawling, deterministic analysis, report generation, report history, and its leased worker. Node owns sign-in, workspace ownership checks, CRM, YouTube API access, and the browser-facing API.

The Website Intelligence page, compatibility routes, and CRM website scans use Node's authenticated proxy to queue, poll, and read owner-scoped reports from Python. CRM scans first verify the prospect belongs to the signed-in account. The old Node scanner module remains as unreferenced legacy code and compatibility tests, but no active website-analysis route uses its findings.

## Existing protections and limits

- Node requires an authenticated LeadSense session for workspace, YouTube, and WebSignal operations. Prospect operations include an owner filter. Node passes the verified user ID to Python server-to-server; the browser cannot choose it.
- WebSignal requests require the shared bearer token. Its scan records and reports are scoped by that forwarded owner ID.
- Python validates target URLs and resolved addresses, blocks private destinations, checks redirects, limits scan size, and runs browser inspection only when its isolated browser configuration allows it.
- YouTube result fields are mapped consistently, hidden counts remain unavailable, filters use the original public fields, and quota accounting is bounded by persistent app/user limits. YouTube search and metadata request counts are not the same as Google's quota-unit estimate.
- Groq is optional and server-side. Website analysis uses the report findings as grounded input; the model does not change deterministic scanner results.

## Changes in this work

- Centralized YouTube API calls through `lib/youtube.mjs` and channel normalization through `mapChannel()`.
- Added selectable channel, recent-video, and hybrid discovery. Recent-video search uses a bounded 30- or 60-day window, deduplicates channel IDs, carries the selected filters and exact time window through pagination, and reports partial outcomes.
- Added bounded manual channel import for IDs, supported channel URLs, handles, and legacy usernames. Results are deduplicated and report invalid, unavailable, duplicate, and quota-limited inputs separately.
- Added optional, bounded latest-public-upload enrichment for up to a configurable number of exact matches per result page. The response includes the latest playlist item fields and retrieval timestamp; unavailable upload data is not described as inactivity. These fields are transient search data and are not copied into saved creator records.
- Added optional PageSpeed Insights mobile and desktop Lighthouse lab results for the main website page. The API key stays in Python service configuration, requests have a timeout and one-hour in-process cache, and provider failures do not fail the WebSignal scan. Field measurements are explicitly left unavailable rather than inferred.
- Expanded country parsing with an explicit ISO 3166-1 alpha-2 list, full English display names, and common aliases. Arbitrary two-letter words are not treated as country codes.
- Routed saved CRM website scans to the same authenticated Python WebSignal queue as the standalone Website Intelligence page. The CRM report uses the shared scan/report mapper.
- Added mocked tests for YouTube pagination, recent-video discovery, channel imports, API method accounting, and the shared channel mapper.

## Known gaps

- WebSignal's `lib/website-intelligence.mjs` remains unreferenced legacy code. Route tests verify active compatibility paths enqueue Python scans. Removal of this dead module is a later cleanup.
- Latest-upload date filters are applied to public upload metadata when available; optional enrichment is capped. No upload-quality or activity score is derived.
- Groq query expansion, configurable raw-field filtering/sorting, and an authenticated pre-search quota estimate are implemented and covered with mocks. YouTube response caching remains disabled; no cache or retention exception was introduced.
- PageSpeed Insights mobile/desktop lab results and optional CrUX phone/desktop field results are separate. CrUX remains disabled by default; no live key-backed CrUX request was verified.
- A 32-case synthetic offline matrix measures five core HTML checks with confusion counts. It is not a representative cross-platform 30–50 real-site corpus and does not measure all analyzers, severity accuracy, evidence correctness, or field accuracy. Broader CMS/SPA/consent/redirect fixtures remain a gap.
- CSV prospect import and bounded service-profile overrides are implemented. Public contact discovery remains intentionally unimplemented; correction/deletion controls and the requested legal review are absent. Browser screenshots remain disabled in production. Report/PDF support exists, but screenshot files are local and ephemeral on Render.
- CI, pull-request, production database, and live Render checks are not established by local tests. No production migration is needed for these code changes; deployment still requires a post-merge Render deploy and live health/API checks.

## Rollout and data handling

No credentials belong in source code. Configure YouTube, Supabase, Groq, and WebSignal values in the appropriate server-side Render environment or environment group. Apply only reviewed, versioned Supabase migrations and verify the migration state in the intended project before enabling a feature that depends on it.

The user must apply YouTube API data retention and deletion according to the current YouTube Developer Policies. Do not store videos, audio, or thumbnails. User notes and independently gathered records must remain separate from API-derived channel fields. This work did not push, deploy, or alter production data.
