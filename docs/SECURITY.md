# Security notes

## Secrets and data access

- Supabase secret/service-role and YouTube API keys are read only by `server.mjs`; do not expose them in browser assets.
- Database tables are used through the server. RLS is enabled, browser roles have no direct grants to server-owned workspace tables, and server queries scope user records by authenticated ID.
- Creator evidence and contact routes are user-entered. Website scanning is available only from an owned CRM prospect and never changes creator records or marks evidence verified.
- The website scanner blocks private/reserved IPv4 and non-global IPv6, resolves and pins each request to an approved public address, revalidates redirects, rejects credentials and non-standard ports, caps redirects/pages/bytes/time, and does not execute JavaScript or forward cookies.
- The `create_app_user_profile()` SECURITY DEFINER routine is an internal `auth.users` trigger only; migration 007 revokes execute rights from Supabase API roles while keeping the trigger.
- API errors are returned as short messages; secrets and session tokens must not be added to logs.

## Sessions and writes

Auth sessions use HttpOnly cookies, and logout calls Supabase's local logout endpoint with the current access token before clearing both cookies. Production write requests must have an origin matching `APP_URL`. Login and signup are separately rate limited.

## HTTP headers and proxy trust

The app sets CSP, frame, content-type, referrer, and permissions policies. The app shell and UI scripts are same-origin external files; `script-src` is limited to `'self'`. Inline style attributes and the locally-created auth animation stylesheet remain allowed under `style-src 'unsafe-inline'`. Playwright checks that required scripts load without CSP console errors at five viewport sizes. Recheck those browser flows before changing the policy further.

HSTS is set only in production when the app has a configured HTTPS `APP_URL`, a direct TLS socket, or a trusted proxy reports HTTPS. The proxy protocol is considered only when `TRUSTED_CLIENT_IP_HEADER` is configured.

Forwarded client IP headers are ignored by default. The operator may configure one of the supported headers (`cf-connecting-ip`, `x-real-ip`, or `x-forwarded-for`) only when a trusted proxy overwrites/sanitizes that header. Only a single valid IP is accepted. Render's Blueprint selects `cf-connecting-ip`; verify this against the current Render edge configuration before changing it.

## Shared rate limiting

Production API rate limits use the atomic `take_api_rate_limit_slot` Supabase RPC. Each bucket key is HMAC-hashed with a server secret before storage. If the shared rate-limit store is unavailable, production API requests fail closed (health remains available). Development/test can use a bounded process-local fallback, which is not suitable for a multi-instance deployment.

## Review before release

Run `npm run check`, `npm test`, and `npm run test:browser`; inspect the CSP/browser console and verify the database migrations on staging. Automated tests do not replace live session revocation, trusted proxy, Supabase ownership, or scheduled cleanup checks.
