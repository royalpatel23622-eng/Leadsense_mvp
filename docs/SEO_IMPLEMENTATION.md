# Public website and SEO implementation

## Public routes

The public marketing site is served by the existing Node service; the authenticated SPA remains at `/app`. Public routes are `/`, `/features`, `/youtube-discovery`, `/website-intelligence`, `/about`, `/contact`, `/faq`, `/privacy.html`, `/data-use.html`, and `/terms.html`. Public pages have distinct titles, descriptions, canonical URLs, Open Graph and X metadata, one H1, responsive navigation, and server-injected JSON-LD. The FAQ page has FAQPage data matching its visible answers. There are no invented prices, testimonials, reviews, or customer counts.

The workspace shell is served at `/app` and legacy `/index.html`, `/login`, and `/signup` routes. It includes `noindex,nofollow` and an `X-Robots-Tag` response header. `robots.txt` disallows those routes and APIs; access control still comes from the existing authentication and authorization checks.

## Crawl assets

- `/robots.txt` is generated from the configured public origin and links to the sitemap.
- `/sitemap.xml` is generated from the curated public route list. It does not include app, API, login, or user-specific routes.
- `/favicon.ico`, `/favicon.svg`, `/brand/favicon-32.png`, `/brand/favicon-180.png`, `/brand/favicon-192.png`, `/brand/favicon-512.png`, `/site.webmanifest`, the horizontal `/brand/leadsense-lockup.png`, and `/brand/social-preview.png` are served by the existing Node app.
- Public HTML is revalidated by browsers/CDNs; static assets are cached for one hour. Private app HTML and API responses are not cached.
- The supplied LeadSense logo is used for the public site and an Open Graph image. A custom domain should be set as the `APP_URL` origin so canonical, sitemap, and generated metadata match that domain.

## Contact and privacy

The contact form validates on the browser and server, uses a hidden honeypot field, shares the app's database-backed request limiting, and stores submitted name, email, subject, and message in `public.contact_enquiries`. Only the server's service key can access this table. Signed-in admins can read and delete messages from the existing Admin panel. Apply `migrations/009_public_contact_enquiries.sql` to the correct Supabase project before enabling contact submissions. This repository does not apply production migrations. Messages remain until an administrator deletes them; set an operational retention schedule and delete old enquiries in the Admin panel.

## Analytics and Search Console

Google Analytics is optional. Set `GA_MEASUREMENT_ID` to a valid `G-...` ID. The tag is not requested or initialized until a visitor accepts optional analytics. Rejecting consent keeps analytics off. Events use generic names only (signup, login, scan started/completed, and CTA/contact events); they do not include email addresses, messages, search phrases, URLs, credentials, or tokens. The ID is returned from `/api/public-config`; no server secrets are exposed there.

For HTML-token Search Console verification, set `SEARCH_CONSOLE_VERIFICATION_TOKEN` in the server environment. Do not commit the token. Domain-property DNS TXT verification is preferred and is configured with the domain registrar instead. See [Google Search Console setup](GOOGLE_SEARCH_CONSOLE_SETUP.md).

## WebSignal regression behavior

WebSignal continues to report observed metadata and crawl findings for fetched public pages. The LeadSense public pages declare that analytics is optional and consent-gated; an HTML-only scan cannot see a tag loaded only after consent, so WebSignal suppresses its “no analytics detected” recommendation for this explicit case. Missing analytics on other sites remains an optional recommendation, not a confirmed failure. The existing crawler's robots, URL bounds, deduplication, redirect validation, and source-linked evidence behavior are preserved.

## Local validation

Run `npm run check`, `npm test`, and `npm run test:browser`. Run WebSignal tests from `python/websignal` with `pytest -q`. Recheck `/robots.txt`, `/sitemap.xml`, the favicon routes, metadata, and `/app` after every public-domain or deployment change. Google Search may take time to crawl and may choose different canonical URLs; valid markup does not guarantee indexing or rich results.
