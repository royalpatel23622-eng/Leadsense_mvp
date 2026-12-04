# Production launch checklist

## Before publishing

- [ ] Review the entire Git diff and confirm no `.env`, Supabase key, YouTube key, Groq key, WebSignal token, or Search Console token is included.
- [ ] Run `npm run check`, `npm test`, `npm run test:browser`, and Python WebSignal `pytest -q`.
- [ ] Confirm `/` shows the public marketing home and `/app` still shows the sign-in gate for a signed-out visitor.
- [ ] Confirm public pages are indexable and `/app`, `/login`, `/signup`, and `/index.html` return `noindex`.
- [ ] In Supabase, back up or use staging first. Apply `migrations/009_public_contact_enquiries.sql` to enable the contact form. Do not paste service keys into SQL.
- [ ] Sign in as an admin and confirm **Admin → Enquiries** shows messages and can delete one. Keep this panel admin-only.
- [ ] In the public contact form, submit a test message and then remove it from the admin panel.
- [ ] Set Render `APP_URL` to the public HTTPS origin (custom domain if connected).
- [ ] Optionally set `GA_MEASUREMENT_ID`. Verify analytics requests do not occur before consent, and no sensitive form/query data is sent.
- [ ] Optionally set `SEARCH_CONSOLE_VERIFICATION_TOKEN`, or verify the domain through DNS TXT instead.
- [ ] Verify logo, favicons, social preview, and mobile navigation on the deployed public domain.
- [ ] Check `/robots.txt`, `/sitemap.xml`, `/favicon.ico`, and `/favicon.svg` return HTTP 200. Check sitemap URLs use the final domain.
- [ ] Verify auth, logout, YouTube discovery, Website Intelligence, CRM save/edit/delete, and mobile layout after deployment.

## Search visibility

- [ ] Verify the domain in Google Search Console using DNS TXT or a URL-prefix verification method.
- [ ] Submit `/sitemap.xml` from the verified property.
- [ ] Inspect the homepage and feature routes; request indexing only for public pages.
- [ ] Review indexing reports after Google recrawls. Do not treat sitemap submission as proof of indexing.

## Known launch dependencies

- Contact submission requires migration 009 to be applied to the intended Supabase project.
- Google Analytics is not active until a valid measurement ID is configured and each visitor consents.
- Search Console verification and indexing requests are owner actions.
- A custom domain must be configured in Render and DNS before its URL is used as `APP_URL`.
- This checklist does not state that any live service, domain, database migration, analytics property, or Search Console property has been verified.
