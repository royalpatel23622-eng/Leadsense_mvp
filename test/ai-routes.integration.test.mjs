import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.APP_URL = '';
process.env.SUPABASE_URL = 'https://supabase.ai.test';
process.env.SUPABASE_SECRET_KEY = 'server-secret';
process.env.SUPABASE_PUBLISHABLE_KEY = 'public-test';
process.env.AI_PROVIDER = 'groq';
process.env.GROQ_API_KEY = 'server-groq-test-key';

const originalFetch = globalThis.fetch;
const userId = '11111111-1111-4111-8111-111111111111';
let server;
let baseUrl;
let reserved = [];
let recorded = [];
let scans = [];

globalThis.fetch = async input => {
  const url = new URL(String(input));
  if (url.hostname === 'supabase.ai.test' && url.pathname === '/auth/v1/user') return new Response(JSON.stringify({ id: userId, email: 'member@example.com' }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url.hostname === 'supabase.ai.test' && url.pathname === '/rest/v1/app_users') return new Response(JSON.stringify([{ id: userId, email: 'member@example.com', role: 'member', status: 'active', plan: 'free' }]), { status: 200, headers: { 'content-type': 'application/json' } });
  throw new Error(`Unexpected upstream request ${url}`);
};

before(async () => {
  const { createAppServer } = await import('../server.mjs');
  server = createAppServer({
    reserveAiUsage: async (id, category) => { reserved.push({ id, category }); return { user: 1, userLimit: 10 }; },
    recordAiUsage: (...args) => { recorded.push(args); },
    interpretYoutubeSearch: async (query, deterministic) => ({ result: { ...deterministic, provider: 'groq', filters: { ...deterministic.filters, searchTerms: 'gaming' } }, usage: { inputTokens: 10, outputTokens: 8 } }),
    scanWebsite: async url => { scans.push(url); return { schemaVersion: 1, targetUrl: url, scannedAt: '2026-11-30T00:00:00.000Z', pageLimit: 5, pagesScanned: 1, findings: [{ id: 'mobile', status: 'finding', summary: 'Viewport missing' }], opportunities: [] }; },
    interpretWebsiteScan: async () => ({ analysis: { provider: 'groq', model: 'test', executive_summary: 'One issue to review.', finding_groups: [], opportunity_insights: [], caveats: [] }, usage: { inputTokens: 12, outputTokens: 9 } }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  globalThis.fetch = originalFetch;
});

function reset() { reserved = []; recorded = []; scans = []; }

test('search interpretation requires a session for Groq and returns a reviewable AI draft', async () => {
  reset();
  const response = await originalFetch(`${baseUrl}/api/search/interpret`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'video editing gaming channels in the US with 5k to 100k subscribers' }) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).aiStatus, 'sign_in_required');
  assert.equal(reserved.length, 0);

  const signed = await originalFetch(`${baseUrl}/api/search/interpret`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'leadsense_at=valid-session' }, body: JSON.stringify({ query: 'video editing gaming channels in the US with 5k to 100k subscribers' }) });
  const body = await signed.json();
  assert.equal(signed.status, 200);
  assert.equal(body.aiStatus, 'ready');
  assert.equal(body.provider, 'groq');
  assert.equal(body.filters.searchTerms, 'gaming');
  assert.deepEqual(reserved, [{ id: userId, category: 'youtube_interpretation' }]);
  assert.equal(recorded[0][1], 'youtube_interpretation');
});

test('website explanation performs an authenticated fresh bounded scan and returns AI separately', async () => {
  reset();
  const response = await originalFetch(`${baseUrl}/api/website-intelligence/analyze`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'leadsense_at=valid-session' }, body: JSON.stringify({ url: 'https://public.example/', pageLimit: 10 }) });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.aiStatus, 'ready');
  assert.equal(body.findings[0].id, 'mobile');
  assert.equal(body.aiAnalysis.provider, 'groq');
  assert.deepEqual(scans, ['https://public.example/']);
  assert.deepEqual(reserved, [{ id: userId, category: 'websignal' }]);
  assert.equal(recorded[0][1], 'websignal');
});
