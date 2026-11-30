# Website-intelligence boundary

## Status

LeadSense includes **Website Intelligence** as a separate page in the existing application frontend, plus the bounded scan action on a saved CRM prospect. The separate page can inspect up to 5 or 10 selected same-site public HTML pages. It reports source-linked SEO metadata, headings, mobile viewport, image alternative text, link names, form labels, contact/CTA signals, selected-page HTTP errors, common response security headers, technology markers, and approximate HTML response timing and byte counts. It groups observed signals into possible freelancer services and assigns a transparent evidence/service-fit score. It does not claim that a site is poor or that a business will buy.

Reports are returned to the signed-in user for review and are not stored as verified evidence or scan history. The scan and scores are deterministic. After a scan, the user can explicitly ask Ollama installed on their own computer to group findings and draft plain-language next steps. Only a compact list of scanner findings and service suggestions is sent to local Ollama; raw HTML and page text are not sent. Chrome may ask for permission to connect to loopback, and Ollama must allow the LeadSense origin through `OLLAMA_ORIGINS`. AI text is shown as interpretation, not evidence.

The scanner does not execute site JavaScript, download images, collect emails or phone numbers, inspect YouTube creator sites, measure full page speed/Core Web Vitals, run Lighthouse, or capture screenshots. This is a focused Node implementation of the original tool's report ideas; it does not yet include every WebSignal analyzer, screenshot marker, saved scan history, PDF export, or 15-section report. The independent CRM remains separate from YouTube-derived data. LeadSense's current Node service and original UI remain in place; the Python runtime and standalone WebSignal frontend have not been added.

## Boundary

Keep website analysis in the server-side `lib/website-intelligence.mjs` module. The authenticated standalone route accepts a URL for a one-time public scan; strict URL, DNS, redirect, page, and byte limits apply. The CRM route verifies prospect ownership and scans only the saved website for that prospect. Both paths return a versioned report with source-page provenance. They do not import YouTube discovery code, reuse YouTube API fields, or write to creator records.

Suggested interface:

```js
scanWebsite(url) => Promise<{
  schemaVersion: 1,
  targetUrl: string,
  scannedAt: string,
  findings: Array<{
    id: string,
    status: 'finding' | 'review' | 'clear' | 'not_checked',
    category: string,
    summary: string,
    sourceUrl: string,
    evidence: string
  }>,
  opportunities: Array<{ service: string, why: string, evidenceIds: string[], intent: 'Unverified...' }>
}>
```

The score follows the original WebSignal weighting idea: problem severity (30%), evidence strength (30%), service relevance (25%), and scan scope (15%). Because this Node scanner checks fewer signal types than the original Python engine, the score ranks only findings in this scan; it is not a universal website quality or purchase-intent score. A scan does not prove that a contact route is absent; it reports only what it found within the pages inspected. Each result names its source URL and scan time.

## Integration path

1. Keep the scanner isolated from YouTube and independent CRM evidence classification.
2. If reports become persistent, create a separate user-owned report table only after retention, deletion, re-scan, and source-provenance behavior are defined.
3. Add checks only when their evidence can be observed without executing site code or inventing a metric. Mark incomplete checks as not checked and heuristic signals as review.
4. Keep the scanner's page, byte, redirect, request-time, DNS, and per-IP scan limits in place and add tests for any change.
5. Keep local Ollama opt-in per report, do not send raw HTML, and validate model IDs against the deterministic findings before rendering AI output.

## Security and operations requirements

- Accept only `http` and `https`, reject credentials and unsupported ports, and resolve and block loopback, private, link-local, multicast, and reserved addresses for both IPv4 and IPv6.
- Revalidate every redirect target and every resolved address; pin each request to checked public IPs; cap redirects, DNS lookups, response bytes, and total scan time.
- Do not fetch arbitrary page resources, execute page JavaScript, follow forms, or run browser automation by default.
- Do not send cookies, user credentials, or internal network headers to target sites.
- Store short, source-backed observations only. Define retention and deletion before persisting reports.
- Treat a scan as technical evidence, not proof that a business needs or will buy a service.

No background worker, historical scan store, full-site crawler, Lighthouse run, or fabricated website result is included in the current product.
