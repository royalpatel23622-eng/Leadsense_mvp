# Deploy WebSignal on Render's free tier

This guide adds the Python WebSignal service as a public Render web service. “Public” means Render gives it an HTTPS address; the API still requires the private shared bearer token. The browser must continue to use LeadSense's Node API.

## 1. Apply the Supabase database migration from Windows

Render's free service does not provide a shell, so run the one-time schema migration from your computer. The migration creates the WebSignal tables in Supabase, enables row-level security and removes access for Supabase's browser roles. LeadSense's server and the Python service connect using their server-side database credentials.

1. In Supabase, open the LeadSense project and choose **Connect**. Copy a PostgreSQL connection URI. Use the session pooler URI if your network cannot connect to the direct database host. Keep this URI private; it contains the database password.
2. Open PowerShell and go to your checkout:

   ```powershell
   cd "$HOME\OneDrive\Desktop\LeadSense-MVP"
   cd python\websignal
   py -m venv .venv
   .\.venv\Scripts\Activate.ps1
   python -m pip install -r requirements.txt
   ```

3. Enter the URI as a masked value into this PowerShell session. It is not written into command history or a project file:

   ```powershell
   $secureUri = Read-Host "Paste the Supabase PostgreSQL URI" -AsSecureString
   $uriPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureUri)
   try {
       $env:DATABASE_URL = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($uriPointer)
   } finally {
       [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($uriPointer)
   }
   ```

4. Confirm the target is the intended Supabase project and run the migration:

   ```powershell
   python -m app.migrate
   ```

   Success prints `Applied WebSignal schema version 1.` If the migration was already applied, it exits successfully without applying it again. Do not paste the database URI into chat, source code, `.env.example`, or GitHub.

5. Remove the URI from this PowerShell session when finished:

   ```powershell
   Remove-Item Env:DATABASE_URL
   deactivate
   ```

## 2. Deploy the Render Blueprint

1. Commit and push the updated `render.yaml` and Python/Node changes to the GitHub branch selected by your Render Blueprint (normally `main`).
2. In Render, open the existing LeadSense Blueprint and choose **Preview changes** / **Apply**. Confirm the plan keeps `leadsense-mvp` and adds `leadsense-websignal-python` as a **free web service**. If Render shows a paid plan, stop and correct the plan before applying.
3. Wait for both services to finish deploying. The Python service builds with `pip install -r requirements.txt && pytest -q`; its start command runs Uvicorn on Render's assigned port.
4. In the Python service's **Environment** page, set `DATABASE_URL` to the same private Supabase PostgreSQL URI used for migration. Add `GROQ_API_KEY` only if you want AI summaries; the scanner can produce deterministic reports without it. Do not create or paste a new `WEBSIGNAL_INTERNAL_TOKEN`: the Blueprint generates it once in the `leadsense-websignal-internal` group and shares it with both services.
5. Leave these protections enabled on the Python service:
   - `NODE_ENV=production`
   - `USE_BROWSER=false`
   - `ALLOW_PRIVATE_NETWORKS=false`
   - `MAX_SCANS_PER_USER_PER_DAY=20`
6. Confirm the Node service's environment shows a `WEBSIGNAL_SERVICE_URL` sourced from the Python service's `RENDER_EXTERNAL_URL`, and the Python service's `LEADSENSE_QUOTA_SERVICE_URL` sourced from the Node service. These values are service URLs, not secrets. Never put the bearer token in the browser or frontend environment.
7. Click **Save, rebuild, and deploy** on the Python service after setting `DATABASE_URL`. A healthy service's public health check returns JSON from `/api/health`. The first request can be slow after inactivity because Render's free instance sleeps; subsequent requests should be faster.

## 3. Test the deployed path

1. Open the Node service's `/api/health`. It should say `database: "connected"`; this confirms LeadSense can use its Supabase settings.
2. Sign in to the deployed LeadSense website, open **Website Intelligence**, and scan a public website you own or have permission to assess. The browser should send the scan to the Node service, which verifies the Supabase user and forwards it to Python over HTTPS.
3. Wait for the report, refresh the page, and confirm the same user's scan remains available. Sign in as another account, if available, and confirm it cannot view the first user's report.
4. In Render, check the Python deploy logs for a successful startup and the Supabase schema check. A `401`/`404` from Python usually means the two services do not share the generated token; a migration error means step 1 was not run against the same database URI configured on Render.

The repository tests verify the LeadSense proxy contract, internal bearer authentication, owner scoping, crawler SSRF checks, quota behavior and Python reports. A true production-account check still requires your Supabase and Render environment values; never share those secret values for testing.
