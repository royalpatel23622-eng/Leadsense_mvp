import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.APP_URL = '';
process.env.SUPABASE_URL = 'https://supabase.websignal.test';
process.env.SUPABASE_SECRET_KEY = 'server-secret';
process.env.SUPABASE_PUBLISHABLE_KEY = 'public-test';
process.env.WEBSIGNAL_SERVICE_URL = 'https://websignal.public.test';
process.env.WEBSIGNAL_INTERNAL_TOKEN = 'shared-internal-test-token';

const originalFetch = globalThis.fetch;
const userId = '11111111-1111-4111-8111-111111111111';
let server;
let baseUrl;
let pythonCalls = [], waking = false;
let reserved = [];
let isValidWebSignalServiceUrl;

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  if (url.hostname === 'supabase.websignal.test' && url.pathname === '/auth/v1/user') return new Response(JSON.stringify({ id: userId, email: 'member@example.com' }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url.hostname === 'supabase.websignal.test' && url.pathname === '/rest/v1/app_users') return new Response(JSON.stringify([{ id: userId, email: 'member@example.com', role: 'member', status: 'active', plan: 'free' }]), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url.hostname === 'websignal.public.test') {
    pythonCalls.push({ url, options });
    if (waking) {
      waking = false;
      return new Response('<html>Starting service</html>', { status: 503 });
    }
    return new Response(JSON.stringify({ id: '33333333-3333-4333-8333-333333333333', status: 'queued' }), { status: 202, headers: { 'content-type': 'application/json' } });
  }
  throw new Error(`Unexpected upstream request ${url}`);
};

before(async () => {
  const { createAppServer, isValidWebSignalServiceUrl: validateServiceUrl } = await import('../server.mjs');
  isValidWebSignalServiceUrl = validateServiceUrl;
  server = createAppServer({ reserveAiUsage: async (id, category) => { reserved.push({ id, category }); return { ok: true }; }, recordAiUsage: async () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  globalThis.fetch = originalFetch;
});

test('production WebSignal URL validation requires a public HTTPS service address', () => {
  assert.equal(isValidWebSignalServiceUrl('https://leadsense-websignal.onrender.com', true), true);
  assert.equal(isValidWebSignalServiceUrl('http://leadsense-websignal.onrender.com', true), false);
  assert.equal(isValidWebSignalServiceUrl('https://127.0.0.1:8000', true), false);
  assert.equal(isValidWebSignalServiceUrl('https://scanner.localhost', true), false);
  assert.equal(isValidWebSignalServiceUrl('https://user:secret@example.com', true), false);
  assert.equal(isValidWebSignalServiceUrl('http://127.0.0.1:8000', false), true);
});

test('WebSignal calls require a LeadSense session and proxy owner identity only server-side', async () => {
  pythonCalls = [];
  const denied = await originalFetch(`${baseUrl}/api/websignal/scans`, { method: 'POST', headers: { origin: baseUrl, 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://public.example' }) });
  assert.equal(denied.status, 401);
  assert.equal(pythonCalls.length, 0);

  waking = true;
  const accepted = await originalFetch(`${baseUrl}/api/websignal/scans`, { method: 'POST', headers: { origin: baseUrl, 'content-type': 'application/json', cookie: 'leadsense_at=valid-session' }, body: JSON.stringify({ url: 'https://public.example', pageLimit: 20, idempotency_key: 'scan-request-0001' }) });
  assert.equal(accepted.status, 202);
  assert.equal((await accepted.json()).status, 'queued');
  assert.equal(pythonCalls.length, 2);
  assert.equal(pythonCalls[1].options.body, pythonCalls[0].options.body);
  assert.equal(JSON.parse(pythonCalls[1].options.body).max_pages, 20);
  assert.equal(pythonCalls[0].url.pathname, '/api/scans');
  assert.equal(pythonCalls[0].options.headers.Authorization, 'Bearer shared-internal-test-token');
  assert.equal(pythonCalls[0].options.redirect, 'error');
  assert.equal(pythonCalls[0].options.headers['X-LeadSense-User-Id'], userId);
  assert.equal(JSON.parse(pythonCalls[0].options.body).idempotency_key, 'scan-request-0001');

  const next = await originalFetch(`${baseUrl}/api/websignal/scans`, { method: 'POST', headers: { origin: baseUrl, 'content-type': 'application/json', cookie: 'leadsense_at=valid-session' }, body: JSON.stringify({ url: 'https://public.example' }) });
  assert.equal(next.status, 202);
  const limited = await originalFetch(`${baseUrl}/api/websignal/scans`, { method: 'POST', headers: { origin: baseUrl, 'content-type': 'application/json', cookie: 'leadsense_at=valid-session' }, body: JSON.stringify({ url: 'https://public.example' }) });
  assert.equal(limited.status, 429);
  assert.equal(pythonCalls.length, 3);
});

test('Python quota calls use the shared LeadSense AI quota endpoint and require the internal token', async () => {
  reserved = [];
  const denied = await originalFetch(`${baseUrl}/api/internal/websignal/ai-usage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'reserve', userId }) });
  assert.equal(denied.status, 404);
  const accepted = await originalFetch(`${baseUrl}/api/internal/websignal/ai-usage`, { method: 'POST', headers: { authorization: 'Bearer shared-internal-test-token', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'reserve', userId }) });
  assert.equal(accepted.status, 200);
  assert.deepEqual(reserved, [{ id: userId, category: 'websignal' }]);
});

test('WebSignal retries HTML and connection resets but never repeats unkeyed actions or quota denials', async () => {
  const { readWebsignalResponse } = await import('../server.mjs');
  const signal = new AbortController().signal;
  const immediate = async () => {};
  let calls = 0;
  const result = await readWebsignalResponse(async () => {
    if (++calls === 1) throw new TypeError('fetch failed');
    if (calls === 2) return new Response('<html>Waking</html>');
    return Response.json({ status: 'completed' });
  }, true, signal, immediate);
  assert.equal(result.data.status, 'completed');
  for (const [status, replayable, expected] of [[502, false, 1], [429, true, 1], [503, true, 8], [401, true, 1]]) {
    calls = 0;
    await assert.rejects(readWebsignalResponse(async () => {
      calls++;
      return new Response('private gateway details', { status });
    }, replayable, signal, immediate), error => !error.message.includes('private gateway details'));
    assert.equal(calls, expected);
  }
});
