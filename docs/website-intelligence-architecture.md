# Website-intelligence boundary

## Status

LeadSense now includes a bounded public-website HTML scan for a saved independent CRM prospect. It crawls the starting page and up to four selected same-site pages, reports source URLs, and checks basic metadata, headings, mobile viewport, contact page/form signals, common call-to-action wording, and HTTP errors on selected pages. It does not claim that a site is poor or that a business will buy.

Reports are returned to the signed-in user for review and are not stored as verified evidence. The scanner does not execute JavaScript, download images, collect emails or phone numbers, inspect YouTube creator sites, measure page speed, or run Lighthouse. The independent CRM remains separate from YouTube-derived data.

## Boundary

Keep website analysis in the server-side `lib/website-intelligence.mjs` module. The authenticated route accepts a saved prospect id, verifies ownership, then scans the website already stored on that prospect. It does not accept a client-provided URL in the scan request. The scanner returns a versioned report with findings and page provenance. It does not import YouTube discovery code, reuse YouTube API fields, or write to creator records.

Suggested interface:

```js
scanWebsite(url) => Promise<{
  schemaVersion: 1,
  targetUrl: string,
  scannedAt: string,
  checks: Array<{
    id: string,
    status: 'finding' | 'clear' | 'not_checked',
    summary: string,
    evidenceUrl?: string,
    checkedAt: string
  }>
}>
```

The implementation reports observable page signals, not a universal quality or purchase-intent score. A scan does not prove that a contact route is absent; it reports only what it found within the pages inspected. Each result names its source URL and scan time.

## Integration path

1. Keep the scanner isolated from YouTube and independent CRM evidence classification.
2. If reports become persistent, create a separate user-owned report table only after retention, deletion, re-scan, and source-provenance behavior are defined.
3. Add checks only when their evidence can be observed without executing site code or inventing a metric. Mark unavailable checks as not checked.
4. Keep the scanner's page, byte, redirect, request-time, DNS, and per-IP scan limits in place and add tests for any change.

## Security and operations requirements

- Accept only `http` and `https`, reject credentials and unsupported ports, and resolve and block loopback, private, link-local, multicast, and reserved addresses for both IPv4 and IPv6.
- Revalidate every redirect target and every resolved address; pin each request to checked public IPs; cap redirects, DNS lookups, response bytes, and total scan time.
- Do not fetch arbitrary page resources, execute page JavaScript, follow forms, or run browser automation by default.
- Do not send cookies, user credentials, or internal network headers to target sites.
- Store short, source-backed observations only. Define retention and deletion before persisting reports.
- Treat a scan as technical evidence, not proof that a business needs or will buy a service.

No background worker, historical scan store, full-site crawler, Lighthouse run, or fabricated website result is included in the current product.
