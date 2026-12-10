# LeadSense 2.1 Foundation

The dashboard is served by the existing Node HTTP server. Its authenticated routes call Supabase REST and the owner-scoped Python WebSignal service. WebSignal stores the scan and its signals, including the source evidence and inspection dates. Foundation uses these reports without a second crawler. CRM businesses with a saved website are the starting point. YouTube-only creator profiles need a separately identified business website.

## Using the workspace

1. Create a service in My Services. Give it a name and describe who you help, what you can deliver and your preferred tone.
2. Open a saved CRM business and select Review opportunities and drafts. Select View latest report or Analyze website. When a scan is queued, use View latest report to check progress.
3. Select a finding. Review its status, date, severity, confidence, evidence and the inspection limits before relying on it.
4. Generate a Fix Prompt or select a service, channel and tone to generate a pitch. Run generation again for a new draft. Edit and copy it, or save the edited version to this prospect. Previous drafts appear under Saved drafts.

## Storage and API

Apply migrations/010_foundation.sql after the existing schema and migrations. It adds service_profiles and prospect_drafts. Drafts reference the CRM prospect and include a snapshot of the selected finding and the service context. Existing WebSignal tables remain the source of the full reports. Service names are unique per account. Users can read their own rows under RLS. Mutations run through authenticated Node routes.

| Route | Methods | Purpose |
| --- | --- | --- |
| /api/foundation/services | GET, POST | List and create the signed-in user's profiles |
| /api/foundation/services/:id | PATCH, DELETE | Replace the editable profile fields or delete a profile |
| /api/foundation/generate | POST | Generate an editable pitch or fix prompt from an owned prospect and scan |
| /api/foundation/drafts | POST | Save edited text and its evidence context |
| /api/foundation/drafts?prospect=:id | GET | Retrieve the latest 100 saved drafts for the prospect |

## Configuration and rollout

Use the existing APP_URL, SUPABASE_URL, SUPABASE_SECRET_KEY, WEBSIGNAL_SERVICE_URL, WEBSIGNAL_INTERNAL_TOKEN, AI_PROVIDER, GROQ_MODEL and GROQ_API_KEY on the appropriate services. Keep the existing WebSignal database connection and authentication configuration. Drafts consume the existing WebSignal AI quota category and global quota. No new paid service or secret is required.

1. On a staging Supabase project with the existing LeadSense schema, run the entire new migration in SQL Editor. Record that it was applied. Use a staging Node service pointed to that project and a staging WebSignal service using the same authentication configuration.
2. Run npm run check, npm test, npm run test:browser and python -m pytest python/websignal/tests. Install the project dependencies and Playwright Chromium first.
3. With two test accounts, verify one account can create, edit and delete a service, inspect its business, generate both draft types, copy and save edited text, and reopen it after signing back in. Confirm the other account cannot read or modify the records using their IDs. Inspect the stored evidence, timestamps and ownership under each account.
4. Try a blocked website, a missing provider key and an exhausted quota. Check that a useful error appears and existing reports and drafts remain accessible. Test phone-width navigation and a long draft.
5. After approval, apply the migration to production, then publish the reviewed application commit to the Render-connected main branch. Check the deployed commit and repeat the account workflow before declaring the release live. The prior application can run with the additive tables present.

## Limits

The report picker searches the most recent 50 scans for the signed-in user. A recent completed scan for the same website can be reused for one hour. A scan cannot establish buying intent, business losses or private analytics. Drafts are suggestions for human review. No messages are sent and no changes are made to the prospect's website.

## Production rollout record — 2026-12-10

Applied migrations/010_foundation.sql through the SQL Editor to project xdbywdvcfzodfsznmuoz after confirming both new tables were absent. The existing external_prospects table was present. Execution succeeded. A catalog query confirmed both tables have RLS enabled, owner-filtered SELECT policies, no anonymous SELECT, no authenticated INSERT, and service-role INSERT permission. No existing records were modified. This manual SQL Editor application does not register a Supabase CLI migration-history entry. Do not rerun the create-table script against these existing tables.

Local verification: 125 Node tests and 15 Playwright tests passed. Live authenticated workflow verification is tracked separately from these automated checks.

Follow-up verification: the live My Services page successfully created and reloaded a disposable service through the actual authenticated Node API and Supabase. A transaction-scoped authenticated-role SQL check confirmed owner visibility and cross-owner denial; the disposable record was then removed by its exact ID. The live browser exposed mixed cached scripts during rollout, so HTML now versions local JS/CSS URLs by deployment commit. Regression test: deployment asset versions prevent cached scripts from mixing releases. Final local counts: 126 Node tests, 15 Playwright tests, 202 Python tests (one existing Starlette deprecation warning). Full live AI draft generation and a two-account browser workflow have not been verified.
