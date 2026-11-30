# Website-intelligence boundary

## Status

LeadSense includes **Website Intelligence** as a separate page in the existing application frontend, plus the original bounded scan action on a saved CRM prospect. The separate page can inspect up to 5 or 10 selected same-site public HTML pages. It reports source-linked SEO metadata, headings, mobile viewport, image alternative text, link names, form labels, contact/CTA signals, selected-page HTTP errors, common response security headers, technology markers, and approximate HTML response timing and byte counts. It groups some signals into possible freelancer service matches. It does not claim that a site is poor or that a business will buy.

Reports are returned to the signed-in user for review and are not stored as verified evidence or scan history. The scanner does not execute JavaScript, download images, collect emails or phone numbers, inspect YouTube creator sites, measure full page speed/Core Web Vitals, run Lighthouse, or capture screenshots. The independent CRM remains separate from YouTube-derived data. LeadSense's current Node service and original UI remain in place; the Python runtime, Ollama integrations, database, PDF generator, and standalone WebSignal frontend have not been added.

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

The implementation reports observable page signals, not a universal quality or purchase-intent score. A scan does not prove that a contact route is absent; it reports only what it found within the pages inspected. Each result names its source URL and scan time.

## Integration path

1. Keep the scanner isolated from YouTube and independent CRM evidence classification.
2. If reports become persistent, create a separate user-owned report table only after retention, deletion, re-scan, and source-provenance behavior are defined.
3. Add checks only when their evidence can be observed without executing site code or inventing a metric. Mark incomplete checks as not checked and heuristic signals as review.
4. Keep the scanner's page, byte, redirect, request-time, DNS, and per-IP scan limits in place and add tests for any change.

## Security and operations requirements

- Accept only `http` and `https`, reject credentials and unsupported ports, and resolve and block loopback, private, link-local, multicast, and reserved addresses for both IPv4 and IPv6.
- Revalidate every redirect target and every resolved address; pin each request to checked public IPs; cap redirects, DNS lookups, response bytes, and total scan time.
- Do not fetch arbitrary page resources, execute page JavaScript, follow forms, or run browser automation by default.
- Do not send cookies, user credentials, or internal network headers to target sites.
- Store short, source-backed observations only. Define retention and deletion before persisting reports.
- Treat a scan as technical evidence, not proof that a business needs or will buy a service.

No background worker, historical scan store, full-site crawler, Lighthouse run, or fabricated website result is included in the current product.
