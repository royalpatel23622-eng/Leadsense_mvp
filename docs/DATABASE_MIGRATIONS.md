# Supabase database setup and migrations

This guide describes the migration files in this repository. Applying migrations to a live Supabase project is a separate operation; this repository has not been used to verify your live database.

## Before you start

1. Open the correct Supabase project and confirm its project reference.
2. Take a database backup or use a staging project first.
3. Open **SQL Editor** and create a new query for each file.
4. Apply each file in the order below. Wait for a success message before moving on.
5. Do not paste service keys into SQL or commit them to the repository.

## Order

For a new project, apply:

1. `schema.sql`
2. `migrations/002_accounts_search_history.sql`
3. `migrations/003_youtube_quota_accounting.sql`
4. `migrations/004_creator_workspace.sql`
5. `migrations/005_creator_workspace_retention.sql`
6. `migrations/006_shared_api_rate_limits.sql`
7. `migrations/007_restrict_profile_trigger_rpc.sql`
8. `migrations/008_ai_usage_limits.sql` (only when enabling Groq; it is safe to leave unapplied while AI is disabled)
9. `migrations/009_public_contact_enquiries.sql` (required for the public contact form)

For an existing project that has already applied migrations 002–006, apply 007, then 008 if enabling AI, and 009 to enable contact-form submissions. For a project partway through the order, continue with the first missing migration. Do not rerun earlier files to try to repair a failed migration.

Migrations 004 and 005 schedule `pg_cron` jobs. Supabase must support and have the `pg_cron` extension enabled. If the extension or the `cron` schema is unavailable, stop and enable the supported extension in the Supabase dashboard before retrying the failed migration.

Migration 004 contains the old cleanup function that deletes expired creator leads and cascades their user-created notes, evidence, and contacts. Migration 005 replaces that behavior: it clears only YouTube-sourced channel ID, URL, and name fields after 29 days. Apply migration 005 immediately after 004 and before using the creator workspace. If migration 004's scheduled job has already deleted records, this migration cannot restore them; use a database backup if recovery is required.

## Verify

Run these read-only checks in SQL Editor after applying the migrations:

```sql
select to_regclass('public.creator_leads') as creator_leads,
       to_regclass('public.api_rate_limit_windows') as api_rate_limit_windows,
       to_regclass('public.youtube_api_usage') as youtube_api_usage;

select routine_name
from information_schema.routines
where routine_schema = 'public'
  and routine_name in (
    'take_youtube_api_slot',
    'take_user_youtube_api_slot',
    'save_creator_lead_profile',
    'purge_expired_creator_workspace',
    'take_api_rate_limit_slot'
  )
order by routine_name;

select jobname, schedule, command
from cron.job
where jobname in (
  'leadsense-purge-expired-creator-workspace',
  'leadsense-purge-api-rate-limits'
)
order by jobname;
```

The expected objects are present and both scheduled jobs appear. These checks confirm database definitions, not that the jobs have already run. The app's `/api/health` endpoint checks connectivity only; it does not prove every migration or cron job is correct.

Verify the profile trigger remains attached and the trigger function is unavailable to API roles:

```sql
select exists (
  select 1 from pg_trigger
  where tgname = 'create_app_user_profile_after_signup'
    and not tgisinternal
) as signup_profile_trigger_exists;

select has_function_privilege('anon', 'public.create_app_user_profile()', 'EXECUTE') as anon_can_call,
       has_function_privilege('authenticated', 'public.create_app_user_profile()', 'EXECUTE') as signed_in_can_call,
       has_function_privilege('service_role', 'public.create_app_user_profile()', 'EXECUTE') as service_role_can_call;
```

The trigger should exist and each `*_can_call` value should be `false`. Migration 007 only revokes function execution; it does not remove the signup trigger or alter account records.

## If a migration fails

- Read the first SQL error and identify the statement that failed.
- Do not run a destructive `drop`, broad `delete`, or table recreation to make the script pass.
- Most DDL statements use `if not exists` or `create or replace`, but not every statement is safely repeatable after partial execution. Check which statements succeeded before retrying.
- If a cron job was created before the failure, inspect `cron.job` and remove or update only the named LeadSense job after confirming it is the affected one.
- For production data or uncertain partial state, stop and use a staging clone or ask a database administrator to review the project.

## YouTube quota RPC missing

If discovery reports `QUOTA_MIGRATION_REQUIRED` or Supabase says it cannot find `public.take_user_youtube_api_slot(p_daily_limit, p_user_id)` in the schema cache, the database does not currently expose the quota functions expected by this version of the app. Do not disable the quota guard or call YouTube without reserving quota.

1. Open **Supabase → SQL Editor** for the same project configured in the app.
2. Check whether migration `003_youtube_quota_accounting.sql` has been applied. For a new database, apply it after `002_accounts_search_history.sql`; for a database already migrated, confirm it has the quota columns and both functions listed in the verification section above.
3. If it is missing, review the complete file in this repository, then run it in SQL Editor. Do not paste a similarly named or partial migration.
4. In SQL Editor, refresh the schema cache if Supabase still reports a missing function, then retry discovery.
5. Verify the functions with `to_regprocedure('public.take_user_youtube_api_slot(uuid,integer)')` and `to_regprocedure('public.take_youtube_api_slot(text,integer,integer)')`.

The app turns the raw PostgREST schema-cache message into this migration-specific guidance. It does not silently skip the atomic user/app quota reservation. The local mocked test verifies this error path; only the configured Supabase project can confirm its migration state.

## Optional Groq usage RPC missing

Before setting `GROQ_API_KEY` in production, apply `008_ai_usage_limits.sql` to staging and verify the objects below. It stores daily request/token/latency aggregates only, prunes rows older than 90 days during AI slot reservation, and does not store prompts or model output.

```sql
select to_regclass('public.ai_usage_daily') as ai_usage_daily,
       to_regprocedure('public.take_ai_usage_slot(uuid,text,integer,integer,integer,integer)') as take_ai_usage_slot,
       to_regprocedure('public.record_ai_usage_metrics(uuid,text,integer,integer,integer)') as record_ai_usage_metrics;

select has_function_privilege('anon', 'public.take_ai_usage_slot(uuid,text,integer,integer,integer,integer)', 'EXECUTE') as anon_can_call,
       has_function_privilege('authenticated', 'public.take_ai_usage_slot(uuid,text,integer,integer,integer,integer)', 'EXECUTE') as signed_in_can_call,
       has_function_privilege('service_role', 'public.take_ai_usage_slot(uuid,text,integer,integer,integer,integer)', 'EXECUTE') as service_role_can_call;
```

The table and functions should exist; anon and authenticated execution should be `false`, and service-role execution should be `true`. Do not apply this migration to a live project without first reviewing the target project and taking a backup.

## Ownership and retention

Tables are accessed by the Node server using its server-only Supabase key. Browser roles do not receive that key. User-owned rows are scoped by the authenticated user ID in API queries and by ownership constraints in creator child records. The `creator_leads` foreign keys intentionally cascade evidence and contact rows only when the parent lead itself is explicitly deleted (or its owning account is deleted). Expiry scrubs only fields sourced from YouTube.

YouTube usage and per-user quota counters reset on the Pacific calendar date. `api_rate_limit_windows` stores HMAC-hashed client buckets, not raw IP addresses, and the hourly cron job removes old buckets.
