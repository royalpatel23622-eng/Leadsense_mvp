# Deployment guide

LeadSense is a Node.js web service with a static HTML/JavaScript frontend. Render deployment is configured in `render.yaml`. `render.yaml` sets `autoDeploy: true`, so eligible pushes to the connected branch can trigger a deployment. Review the diff and CI before pushing. This guide does not claim that the current Supabase or Render services have been live-verified.

## Required services

- A Supabase project with the migrations in [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md) applied.
- A server that runs the Node app and can reach Supabase and Google's YouTube Data API.
- A YouTube Data API key for live channel discovery and inspection. Without it, the app reports that live search is not configured.
- Optional Groq API account and server-side key for AI interpretation. Without it, deterministic filters and website reports remain available.

## Deploy to Render

1. Confirm the intended commit is on GitHub and CI passes.
2. In Render, open the LeadSense web service or create it from the repository's Blueprint (`render.yaml`).
3. Set the required environment variables in the service's **Environment** page. Keep secrets in Render's secret fields; do not put them in `render.yaml` or browser code.
4. Set `APP_URL` to the exact public HTTPS origin, without a path, for example `https://your-service.onrender.com`.
5. Keep `TRUSTED_CLIENT_IP_HEADER=cf-connecting-ip` only when deployed behind Render's documented proxy path. Do not trust arbitrary `X-Forwarded-For` values.
6. Run the build command `npm ci && npm run check && npm test`. The service starts with `npm start` and binds to Render's supplied `PORT`.
7. After Render finishes the deploy triggered by an eligible push, open `/api/health` and confirm `ok`, database connectivity, and YouTube configuration as applicable.
8. Test signup, login, logout, search, saved creator notes, and phone-sized layouts on the deployed service. Use a staging Supabase project for database changes first.

## Environment variables

### Required for production app data and accounts

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SECRET_KEY` | Server-only Supabase secret key; legacy `SUPABASE_SERVICE_ROLE_KEY` is also accepted |
| `APP_URL` | Public HTTPS origin used for write-origin checks and HSTS configuration |
| `PORT` | Supplied by Render; local default is 3000 |

The public marketing website is served at `/`; the signed-in workspace remains at `/app`. Before accepting public contact messages, apply `migrations/009_public_contact_enquiries.sql` to the intended Supabase project (prefer a backed-up staging project first). Administrators can review and delete messages in **Admin → Enquiries**. Do not apply migrations to production without reviewing the target project and taking a backup.

Optional public launch settings:

| Variable | Purpose |
|---|---|
| `GA_MEASUREMENT_ID` | Optional Google Analytics 4 `G-...` identifier; the tag loads only after visitor consent |
| `SEARCH_CONSOLE_VERIFICATION_TOKEN` | Optional meta-tag verification token for a Search Console URL-prefix property; DNS TXT verification is configured at the domain provider instead |

### Required for live YouTube discovery

| Variable | Purpose |
|---|---|
| `YOUTUBE_API_KEY` | Server-only key for the official YouTube Data API |

### Optional Groq interpretation

Apply `migrations/008_ai_usage_limits.sql` to Supabase before enabling AI. Then set `AI_PROVIDER=groq` and `GROQ_API_KEY` in Render Environment. `GROQ_MODEL` defaults to `openai/gpt-oss-20b`; `AI_TIMEOUT_SECONDS`, `AI_MAX_RETRIES`, and the `AI_*_DAILY_*_LIMIT` settings are bounded server-side. The Groq key must remain in Render's secret environment field; never add it to frontend files or `render.yaml`.

### Optional safeguards and proxy settings

See `.env.example` for defaults and bounds: `TRUSTED_CLIENT_IP_HEADER`, `YOUTUBE_DAILY_SEARCH_LIMIT`, `YOUTUBE_DAILY_OTHER_UNITS_LIMIT`, `USER_DAILY_SEARCH_LIMIT`, `USER_DAILY_ANALYSIS_LIMIT`, `USER_DAILY_API_CALL_LIMIT`, `API_RATE_LIMIT_PER_MINUTE`, `API_AUTH_LOGIN_RATE_LIMIT`, `API_AUTH_SIGNUP_RATE_LIMIT`, `API_YOUTUBE_SEARCH_RATE_LIMIT`, `API_YOUTUBE_INSPECT_RATE_LIMIT`, and `YOUTUBE_OPERATION_TIMEOUT_MS`.

The API key should have only the required YouTube Data API access. Never use a browser-exposed key or commit `.env`.

## Render free plan

The free web service can sleep after inactivity and may take time to wake for the next request. This is a hosting-plan limitation, not an application health check failure. Do not add artificial uptime pings to hide it.

## Rollback

Render can deploy a prior application commit, but database migrations may not be reversible. Back up or stage the database first. Do not roll back schema changes by dropping user tables. If a release fails after a migration, keep the compatible database schema and deploy a code fix unless an administrator has reviewed a safe rollback plan.
