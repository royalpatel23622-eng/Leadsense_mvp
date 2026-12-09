import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON_DIR = path.join(ROOT, 'python', 'websignal');
const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'local-e2e-token-never-use-in-production';
const SUPABASE_ORIGIN = 'https://supabase.websignal.e2e.test';
const originalFetch = globalThis.fetch;
let python;
let appServer;
let siteServer;
let testDirectory;
let appUrl;
let siteUrl;
let pythonPort;
let pythonUnavailable = false;

async function availablePort() {
  const server = createNetServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForPython() {
  const deadline = Date.now() + 45_000;
  let lastError;
  while (Date.now() < deadline) {
    if (python.exitCode !== null) throw new Error(`Local WebSignal exited before readiness (code ${python.exitCode}).`);
    try {
      const response = await originalFetch(`http://127.0.0.1:${pythonPort}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch (error) { lastError = error; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Local WebSignal did not start within 45 seconds: ${lastError?.message || 'no response'}`);
}

before(async () => {
  const pythonExecutable = process.env.PYTHON || (process.platform === 'win32' ? 'py' : 'python3');
  const pythonArgs = process.platform === 'win32' && !process.env.PYTHON ? ['-3'] : [];
  const probe = spawnSync(pythonExecutable, [...pythonArgs, '-c', 'import fastapi, uvicorn'], { cwd: PYTHON_DIR, encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    // Render's Node build image does not install Python WebSignal dependencies.
    // The Python service runs its own full pytest suite as part of its build.
    pythonUnavailable = true;
    return;
  }
  testDirectory = await mkdtemp(path.join(os.tmpdir(), 'leadsense-websignal-e2e-'));
  pythonPort = await availablePort();
  siteServer = createServer((req, res) => {
    if (req.url === '/robots.txt' || req.url === '/sitemap.xml') {
      res.writeHead(404).end();
      return;
    }
    const html = '<!doctype html><html lang="en"><head><title>Local E2E Test</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="A local test website for validating the LeadSense WebSignal workflow."></head><body><h1>Local E2E Test</h1><p>This local test site has enough content to exercise the website scan and report pipeline safely.</p><nav><a href="/contact">Contact</a></nav></body></html>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise(resolve => siteServer.listen(0, '127.0.0.1', resolve));
  siteUrl = `http://127.0.0.1:${siteServer.address().port}/`;

  python = spawn(pythonExecutable, [...pythonArgs, '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(pythonPort)], {
    cwd: PYTHON_DIR,
    stdio: 'ignore',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: `sqlite:///${path.join(testDirectory, 'websignal.db').replaceAll('\\', '/')}`,
      WEBSIGNAL_INTERNAL_TOKEN: TOKEN,
      ALLOW_PRIVATE_NETWORKS: 'true',
      USE_BROWSER: 'false',
      WEBSIGNAL_AI_PROVIDER: 'none',
      MAX_PAGES: '5',
      RATE_LIMIT_DELAY_SECONDS: '0',
    },
  });
  await waitForPython();

  process.env.NODE_ENV = 'test';
  process.env.APP_URL = '';
  process.env.SUPABASE_URL = SUPABASE_ORIGIN;
  process.env.SUPABASE_SECRET_KEY = 'e2e-server-only-key';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'e2e-public-key';
  process.env.WEBSIGNAL_SERVICE_URL = `http://127.0.0.1:${pythonPort}`;
  process.env.WEBSIGNAL_INTERNAL_TOKEN = TOKEN;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.origin === SUPABASE_ORIGIN && url.pathname === '/auth/v1/user') {
      const id = options.headers?.Authorization === 'Bearer other-session' ? OTHER_USER_ID : USER_ID;
      return new Response(JSON.stringify({ id, email: 'e2e@example.com' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.origin === SUPABASE_ORIGIN && url.pathname === '/rest/v1/app_users') {
      const id = new URLSearchParams(url.search).get('id')?.slice(3) || USER_ID;
      return new Response(JSON.stringify([{ id, email: 'e2e@example.com', role: 'member', status: 'active', plan: 'free' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, options);
  };

  const { createAppServer } = await import('../server.mjs');
  appServer = createAppServer();
  await new Promise(resolve => appServer.listen(0, '127.0.0.1', resolve));
  appUrl = `http://127.0.0.1:${appServer.address().port}`;
});

after(async () => {
  globalThis.fetch = originalFetch;
  if (appServer) await new Promise(resolve => appServer.close(resolve));
  if (python && python.exitCode === null) {
    python.kill();
    await new Promise(resolve => python.once('exit', resolve));
  }
  if (siteServer) await new Promise(resolve => siteServer.close(resolve));
  // SQLite's WAL/SHM handles may take a moment to release on Windows after
  // the Python service exits. Let Node retry transient EBUSY unlink errors.
  if (testDirectory) await rm(testDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('LeadSense proxies an authenticated scan through real WebSignal and persists its report in the test database', async (t) => {
  if (pythonUnavailable) {
    t.skip('Python FastAPI is unavailable in this runtime; Python integration coverage runs in the WebSignal service build.');
    return;
  }
  const created = await originalFetch(`${appUrl}/api/websignal/scans`, {
    method: 'POST',
    headers: { origin: appUrl, 'content-type': 'application/json', cookie: 'leadsense_at=e2e-session' },
    body: JSON.stringify({ url: siteUrl, pageLimit: 5, idempotency_key: 'e2e-scan-001' }),
  });
  assert.equal(created.status, 202);
  const queued = await created.json();
  assert.equal(queued.status, 'queued');

  let scan;
  const deadline = Date.now() + 30_000;
  do {
    const response = await originalFetch(`${appUrl}/api/websignal/scans/${queued.id}`, { headers: { cookie: 'leadsense_at=e2e-session' } });
    assert.equal(response.status, 200);
    scan = await response.json();
    if (scan.status === 'completed' || scan.status === 'failed' || scan.status === 'blocked') break;
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() < deadline);

  assert.equal(scan.status, 'completed', `scan ended as ${scan.status}: ${scan.error || scan.status_message || ''}`);
  const report = await originalFetch(`${appUrl}/api/websignal/scans/${queued.id}/report`, { headers: { cookie: 'leadsense_at=e2e-session' } });
  assert.equal(report.status, 200);
  const body = await report.json();
  assert.ok(body && typeof body === 'object');

  const otherOwner = await originalFetch(`${appUrl}/api/websignal/scans/${queued.id}`, { headers: { cookie: 'leadsense_at=other-session' } });
  assert.equal(otherOwner.status, 404);
});
