import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.NODE_ENV = 'test';
process.env.APP_URL = '';
process.env.YOUTUBE_API_KEY = 'test-youtube-key';
process.env.SUPABASE_URL = 'https://supabase.test';
process.env.SUPABASE_SECRET_KEY = 'sb_secret_test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';
process.env.YOUTUBE_DAILY_SEARCH_LIMIT = '40';
process.env.API_YOUTUBE_SEARCH_RATE_LIMIT = '100';

let scenario;
let server;
let baseUrl;
const originalFetch = globalThis.fetch;
const userId = '11111111-1111-4111-8111-111111111111';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}
function channel(id, subscribers, country = 'US') {
  return { id, snippet: { title: id, description: `${id} channel`, ...(country ? { country } : {}), customUrl: `@${id}` }, statistics: { ...(subscribers === undefined ? {} : { subscriberCount: String(subscribers) }), videoCount: '12', viewCount: '1000' } };
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.hostname === 'supabase.test' && url.pathname === '/auth/v1/user') return jsonResponse({ id: userId, email: 'test@example.com' });
  if (url.hostname === 'supabase.test' && url.pathname.startsWith('/rest/v1/')) {
    const table = url.pathname.replace('/rest/v1/', '');
    if (table === 'app_users') return jsonResponse([{ id: userId, email: 'test@example.com', role: 'user', status: 'active', plan: 'free', search_limit_override: null }]);
    if (table === 'rpc/take_user_search_slot') return jsonResponse(1);
    if (table === 'rpc/take_user_youtube_api_slot') {
      if (scenario.missingUserQuotaFunction) return jsonResponse({ code: 'PGRST202', message: 'Could not find the function public.take_user_youtube_api_slot(p_daily_limit, p_user_id) in the schema cache' }, 404);
      scenario.userApiCalls += 1;
      if (scenario.userApiLimit != null && scenario.userApiCalls > scenario.userApiLimit) return jsonResponse({ message: 'USER_DAILY_YOUTUBE_API_LIMIT reached' }, 429);
      return jsonResponse(scenario.userApiCalls);
    }
    if (table === 'rpc/take_youtube_api_slot') {
      const { p_method: method } = JSON.parse(init.body);
      scenario.methodReservations[method] = (scenario.methodReservations[method] || 0) + 1;
      const otherReservations = Object.entries(scenario.methodReservations).filter(([name]) => name !== 'search.list').reduce((sum, [, count]) => sum + count, 0);
      if (method !== 'search.list' && scenario.otherQuotaAfter != null && otherReservations > scenario.otherQuotaAfter) return jsonResponse({ message: 'DAILY_YOUTUBE_QUOTA_LIMIT reached' }, 429);
      if (method === 'search.list') {
        scenario.searchReservations += 1;
        if (scenario.quotaAfter != null && scenario.searchReservations > scenario.quotaAfter) return jsonResponse({ message: 'DAILY_YOUTUBE_QUOTA_LIMIT reached' }, 429);
      }
      return jsonResponse({ calls: scenario.searchReservations, method, otherUnits: otherReservations });
    }
    if (table === 'youtube_api_usage') return jsonResponse([{ search_calls: scenario.searchReservations, other_units: Object.entries(scenario.methodReservations).filter(([name]) => name !== 'search.list').reduce((sum, [, count]) => sum + count, 0), channels_list_calls: scenario.methodReservations['channels.list'] || 0, videos_list_calls: scenario.methodReservations['videos.list'] || 0, playlists_list_calls: scenario.methodReservations['playlists.list'] || 0, playlist_items_list_calls: scenario.methodReservations['playlistItems.list'] || 0 }]);
    if (table === 'user_daily_usage') return jsonResponse([{ youtube_api_calls: scenario.userApiCalls }]);
    if (table === 'discovery_searches' && init.method === 'POST') return jsonResponse([{ id: '22222222-2222-4222-8222-222222222222' }]);
    if (table === 'discovery_searches' && init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      scenario.historyStatuses.push(body.status);
      return jsonResponse([]);
    }
    return jsonResponse([]);
  }
  if (url.hostname === 'www.googleapis.com') {
    const resource = url.pathname.split('/').pop();
    if (resource === 'search') {
      if (scenario.failSearchToken === url.searchParams.get('pageToken')) return jsonResponse({ error: { errors: [{ reason: 'backendError' }] } }, 500);
      scenario.queryRequests.push(Object.fromEntries(url.searchParams.entries()));
      const pageKey = url.searchParams.get('pageToken') || 'first';
      const page = scenario.pages[pageKey] || { items: [] };
      return jsonResponse({ nextPageToken: page.nextPageToken, items: page.items.map(id => ({ id: { channelId: id }, snippet: { channelId: id } })) });
    }
    if (resource === 'channels') {
      const forHandle = url.searchParams.get('forHandle');
      if (forHandle) return jsonResponse({ items: scenario.handleData?.[forHandle] ? [scenario.handleData[forHandle]] : [] });
      const forUsername = url.searchParams.get('forUsername');
      if (forUsername) return jsonResponse({ items: scenario.usernameData?.[forUsername] ? [scenario.usernameData[forUsername]] : [] });
      const ids = (url.searchParams.get('id') || '').split(',').filter(Boolean);
      scenario.detailBatches.push(ids);
      return jsonResponse({ items: ids.filter(id => scenario.channelData[id]).map(id => scenario.channelData[id]) });
    }
    if (resource === 'playlistItems') return jsonResponse({ items: scenario.playlistItems?.[url.searchParams.get('playlistId')] || [] });
  }
  throw new Error(`Unexpected mocked fetch: ${url}`);
};

let createAppServer;
before(async () => {
  ({ createAppServer } = await import('../server.mjs'));
  server = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  globalThis.fetch = originalFetch;
});

function reset(config) {
  scenario = { pages: {}, channelData: {}, handleData: {}, usernameData: {}, searchReservations: 0, userApiCalls: 0, methodReservations: {}, detailBatches: [], historyStatuses: [], queryRequests: [], ...config };
}
async function postSearch(body) {
  return new Promise((resolve, reject) => {
    const request = http.request(`${baseUrl}/api/youtube/search`, { method: 'POST', headers: { 'content-type': 'application/json', origin: process.env.APP_URL || baseUrl, cookie: 'leadsense_at=valid-token; leadsense_rt=refresh-token' } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

async function postEstimate(body) {
  return new Promise((resolve, reject) => {
    const request = http.request(`${baseUrl}/api/youtube/estimate`, { method: 'POST', headers: { 'content-type': 'application/json', origin: process.env.APP_URL || baseUrl, cookie: 'leadsense_at=valid-token; leadsense_rt=refresh-token' } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

async function postImport(inputs) {
  return new Promise((resolve, reject) => {
    const request = http.request(`${baseUrl}/api/youtube/import`, { method: 'POST', headers: { 'content-type': 'application/json', origin: process.env.APP_URL || baseUrl, cookie: 'leadsense_at=valid-token; leadsense_rt=refresh-token' } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    request.on('error', reject);
    request.end(JSON.stringify({ inputs }));
  });
}

test('continues across candidate pages until requested exact count, preserving filters', async () => {
  reset({
    pages: { first: { items: ['ok-a', 'small', 'too-large', 'other-country'], nextPageToken: 'p2' }, p2: { items: ['ok-b', 'ok-c'] } },
    channelData: { 'ok-a': channel('ok-a', 5000), small: channel('small', 4999), 'too-large': channel('too-large', 100001), 'other-country': channel('other-country', 8000, 'CA'), 'ok-b': channel('ok-b', 50000), 'ok-c': channel('ok-c', 100000) },
  });
  const response = await postSearch({ query: 'gaming', requestedCount: 3, pageSize: 50, minSubscribers: 5000, maxSubscribers: 100000, declaredCountries: ['US'], includeUnknown: false, includeUnknownSubscribers: false, regionCode: 'IN' });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items.map(item => item.channelId), ['ok-a', 'ok-b', 'ok-c']);
  assert.equal(response.body.searchPages, 2);
  assert.equal(response.body.exactMatchCount, 3);
  assert.equal(response.body.complete, true);
  assert.deepEqual(scenario.detailBatches, [['ok-a', 'small', 'too-large', 'other-country'], ['ok-b', 'ok-c']]);
  assert.equal(scenario.methodReservations['search.list'], 2);
  assert.equal(scenario.methodReservations['channels.list'], 2);
  assert.equal(response.body.usage.calls, 2);
  assert.equal(response.body.usage.otherUnits, 2);
  assert.equal(response.body.usage.resetTimeZone, 'America/Los_Angeles');
  assert.equal(response.body.userApiUsage.calls, 4);
  assert.equal(response.body.userApiUsage.limit, 120);
  assert.equal(scenario.historyStatuses.at(-1), 'completed');
});

test('reports the exact Supabase quota migration when its RPC is missing and records the search as failed', async () => {
  reset({ missingUserQuotaFunction: true, pages: { first: { items: ['one'] } }, channelData: { one: channel('one', 1000) } });
  const response = await postSearch({ query: 'design', requestedCount: 1 });
  assert.equal(response.status, 503);
  assert.equal(response.body.error.code, 'QUOTA_MIGRATION_REQUIRED');
  assert.match(response.body.error.message, /migrations\/003_youtube_quota_accounting\.sql/);
  assert.equal(scenario.searchReservations, 0);
  assert.equal(scenario.historyStatuses.at(-1), 'failed');
});

test('treats hidden subscriber and country values as unknown according to selected filters', async () => {
  reset({ pages: { first: { items: ['hidden-count', 'hidden-country', 'boundary-low', 'boundary-high'] } }, channelData: {
    'hidden-count': channel('hidden-count', undefined), 'hidden-country': channel('hidden-country', 7000, null),
    'boundary-low': channel('boundary-low', 5000), 'boundary-high': channel('boundary-high', 100000),
  } });
  const excluded = await postSearch({ query: 'design', requestedCount: 5, minSubscribers: 5000, maxSubscribers: 100000, declaredCountries: ['US'], includeUnknown: false, includeUnknownSubscribers: false });
  assert.deepEqual(excluded.body.items.map(item => item.channelId), ['boundary-low', 'boundary-high']);
  assert.equal(excluded.body.relatedItems.length, 2);
  assert.ok(excluded.body.relatedItems.some(item => item.relatedReasons.includes('Subscriber count is not public')));
  reset({ pages: { first: { items: ['hidden-count', 'hidden-country', 'boundary-low', 'boundary-high'] } }, channelData: {
    'hidden-count': channel('hidden-count', undefined), 'hidden-country': channel('hidden-country', 7000, null),
    'boundary-low': channel('boundary-low', 5000), 'boundary-high': channel('boundary-high', 100000),
  } });
  const included = await postSearch({ query: 'design', requestedCount: 5, minSubscribers: 5000, maxSubscribers: 100000, declaredCountries: ['US'], includeUnknown: true, includeUnknownSubscribers: true });
  assert.deepEqual(included.body.items.map(item => item.channelId), ['hidden-count', 'hidden-country', 'boundary-low', 'boundary-high']);
  assert.equal(included.body.items[0].subscribers, null);
});

test('deduplicates channel IDs across YouTube pages', async () => {
  reset({ pages: { first: { items: ['a', 'b', 'c'], nextPageToken: 'p2' }, p2: { items: ['a', 'd', 'e'] } }, channelData: Object.fromEntries(['a','b','c','d','e'].map(id => [id, channel(id, 10000)])) });
  const response = await postSearch({ query: 'tech', requestedCount: 5, pageSize: 50, includeUnknownSubscribers: false });
  assert.equal(response.body.items.length, 5);
  assert.equal(new Set(response.body.items.map(item => item.channelId)).size, 5);
  assert.deepEqual(scenario.detailBatches[1], ['d', 'e']);
});

test('recent-video discovery returns deduplicated active creator channels and applies the selected date window', async () => {
  reset({
    pages: { first: { items: ['recent-a', 'recent-b', 'recent-a'], nextPageToken: 'recent-p2' }, 'recent-p2': { items: ['recent-c'] } },
    channelData: { 'recent-a': channel('recent-a', 9000), 'recent-b': channel('recent-b', 12000), 'recent-c': channel('recent-c', 18000) },
  });
  const response = await postSearch({ query: 'podcast editing', discoveryMode: 'recent-videos', dateWindowDays: 60, requestedCount: 2, includeUnknownSubscribers: false });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items.map(item => item.channelId), ['recent-a', 'recent-b']);
  assert.equal(response.body.filterSummary.discoveryMode, 'recent-videos');
  assert.equal(response.body.filterSummary.dateWindowDays, 60);
  const request = scenario.queryRequests[0];
  assert.equal(request.type, 'video');
  assert.equal(request.order, 'date');
  assert.ok(Math.abs(Date.now() - 60 * 24 * 60 * 60 * 1000 - Date.parse(request.publishedAfter)) < 2_000);
  assert.deepEqual(scenario.detailBatches, [['recent-a', 'recent-b']]);
  const more = await postSearch({ query: 'podcast editing', discoveryMode: 'recent-videos', dateWindowDays: 60, requestedCount: 1, includeUnknownSubscribers: false, pageToken: response.body.nextPageToken, publishedAfter: response.body.publishedAfter });
  assert.equal(more.status, 200);
  assert.equal(scenario.queryRequests.at(-1).publishedAfter, request.publishedAfter);
  assert.equal(scenario.queryRequests.at(-1).pageToken, 'recent-p2');
});

test('discovery selectively enriches exact matches with the latest public uploads and retrieval time', async () => {
  const latestPublishedAt = '2026-11-29T10:00:00Z';
  reset({
    pages: { first: { items: ['active'] } },
    channelData: { active: { ...channel('active', 12000), contentDetails: { relatedPlaylists: { uploads: 'uploads-active' } } } },
    playlistItems: { 'uploads-active': [{ contentDetails: { videoId: 'video-123', videoPublishedAt: latestPublishedAt }, snippet: { title: 'A recent video' } }] },
  });
  const response = await postSearch({ query: 'independent review', requestedCount: 1, discoveryMode: 'channels' });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items[0].latestUpload, {
    videoId: 'video-123', title: 'A recent video', publishedAt: latestPublishedAt,
    retrievedAt: response.body.items[0].latestUpload.retrievedAt, source: 'playlistItems.list',
  });
  assert.ok(Number.isFinite(Date.parse(response.body.items[0].latestUpload.retrievedAt)));
  assert.equal(scenario.methodReservations['playlistItems.list'], 1);
});

test('latest-upload quota exhaustion keeps exact channels and reports missing enrichment', async () => {
  reset({
    otherQuotaAfter: 1,
    pages: { first: { items: ['active'] } },
    channelData: { active: { ...channel('active', 12000), contentDetails: { relatedPlaylists: { uploads: 'uploads-active' } } } },
  });
  const response = await postSearch({ query: 'active channel', requestedCount: 1, discoveryMode: 'channels' });
  assert.equal(response.status, 200);
  assert.equal(response.body.items[0].channelId, 'active');
  assert.equal(response.body.items[0].latestUploadStatus, 'unavailable');
  assert.match(response.body.enrichmentWarnings[0], /quota/i);
  assert.equal(scenario.historyStatuses.at(-1), 'completed');
});

test('imports and enriches channel IDs, handles, and legacy usernames while rejecting duplicates and off-site URLs', async () => {
  const channelId = 'UC1234567890123456789012';
  reset({
    channelData: { [channelId]: channel(channelId, 4000) },
    handleData: { '@sample': channel('UC2234567890123456789012', 5000) },
    usernameData: { oldname: channel('UC3234567890123456789012', 6000) },
  });
  const response = await postImport([
    channelId,
    `https://www.youtube.com/channel/${channelId}`,
    'https://www.youtube.com/@sample',
    'https://youtube.com/user/oldname',
    'https://example.com/@not-youtube',
  ]);
  assert.equal(response.status, 200);
  assert.equal(response.body.importedCount, 3);
  assert.deepEqual(response.body.items.map(item => item.channelId), [channelId, 'UC2234567890123456789012', 'UC3234567890123456789012']);
  assert.equal(response.body.issues.find(issue => issue.status === 'duplicate')?.input, `https://www.youtube.com/channel/${channelId}`);
  assert.equal(response.body.issues.find(issue => issue.status === 'invalid')?.input, 'https://example.com/@not-youtube');
  assert.deepEqual(scenario.detailBatches, [[channelId]]);
  assert.equal(scenario.methodReservations['channels.list'], 3);
});

test('returns complete when YouTube has no next page even below requested count', async () => {
  reset({ pages: { first: { items: ['a', 'b', 'c'] } }, channelData: { a: channel('a', 10000), b: channel('b', 20000), c: channel('c', 30000) } });
  const response = await postSearch({ query: 'music', requestedCount: 5, includeUnknownSubscribers: false });
  assert.equal(response.body.complete, true);
  assert.equal(response.body.hasMore, false);
  assert.equal(scenario.historyStatuses.at(-1), 'completed');
});

test('records quota exhaustion after partial pages as partial', async () => {
  reset({ quotaAfter: 1, pages: { first: { items: ['a', 'b', 'c'], nextPageToken: 'p2' } }, channelData: { a: channel('a', 10000), b: channel('b', 20000), c: channel('c', 30000) } });
  const response = await postSearch({ query: 'science', requestedCount: 5, includeUnknownSubscribers: false });
  assert.equal(response.status, 200);
  assert.equal(response.body.complete, false);
  assert.equal(response.body.isPartial, true);
  assert.equal(response.body.hasMore, true);
  assert.equal(scenario.historyStatuses.at(-1), 'partial');
});

test('records quota exhaustion before any candidate page as failed', async () => {
  reset({ quotaAfter: 0, pages: { first: { items: ['a'] } }, channelData: { a: channel('a', 10000) } });
  const response = await postSearch({ query: 'animals', requestedCount: 5 });
  assert.equal(response.status, 429);
  assert.equal(response.body.error.code, 'DAILY_YOUTUBE_QUOTA_LIMIT');
  assert.equal(scenario.historyStatuses.at(-1), 'failed');
});

test('records metadata-method quota exhaustion as a failed search before returning unverified channels', async () => {
  reset({ quotaAfter: null, otherQuotaAfter: 0, pages: { first: { items: ['a'] } }, channelData: { a: channel('a', 10000) } });
  const response = await postSearch({ query: 'animals', requestedCount: 1 });
  assert.equal(response.status, 429);
  assert.equal(response.body.error.code, 'DAILY_YOUTUBE_QUOTA_LIMIT');
  assert.equal(scenario.methodReservations['search.list'], 1);
  assert.equal(scenario.methodReservations['channels.list'], 1);
  assert.equal(scenario.historyStatuses.at(-1), 'failed');
});

test('applies a persistent per-user API-call cap to every paginated request', async () => {
  reset({ userApiLimit: 1, pages: { first: { items: ['a'] } }, channelData: { a: channel('a', 10000) } });
  const response = await postSearch({ query: 'daily cap', requestedCount: 1 });
  assert.equal(response.status, 429);
  assert.equal(response.body.error.code, 'USER_DAILY_YOUTUBE_API_LIMIT');
  assert.equal(scenario.userApiCalls, 2);
  assert.equal(scenario.historyStatuses.at(-1), 'failed');
});

test('Load More continues with the same filters and the returned page token', async () => {
  reset({ quotaAfter: 1, pages: { first: { items: ['a', 'b', 'c'], nextPageToken: 'p2' }, p2: { items: ['d', 'e', 'f'] } }, channelData: Object.fromEntries(['a','b','c','d','e','f'].map((id, index) => [id, channel(id, 5000 + index, index === 4 ? 'CA' : 'US')])) });
  const filters = { query: 'design', requestedCount: 5, pageSize: 50, minSubscribers: 5000, maxSubscribers: 100000, declaredCountries: ['US'], includeUnknown: false, includeUnknownSubscribers: false, regionCode: 'IN' };
  const first = await postSearch(filters);
  assert.equal(first.body.isPartial, true);
  const continuedScenario = scenario;
  continuedScenario.quotaAfter = null;
  const more = await postSearch({ ...filters, requestedCount: 2, pageToken: first.body.nextPageToken, excludeChannelIds: first.body.inspectedChannelIds });
  assert.equal(more.body.complete, true);
  assert.deepEqual(more.body.items.map(item => item.channelId), ['d', 'f']);
  const followup = continuedScenario.queryRequests.filter(request => request.type === 'channel').at(-1);
  assert.equal(followup.pageToken, 'p2');
  assert.equal(followup.q, filters.query);
  assert.equal(followup.regionCode, filters.regionCode);
  assert.equal(followup.type, 'channel');
  assert.deepEqual(more.body.filtersApplied.declaredCountries, ['US']);
  assert.equal(more.body.filtersApplied.minSubscribers, filters.minSubscribers);
  assert.equal(more.body.filtersApplied.maxSubscribers, filters.maxSubscribers);
  assert.equal(more.body.filterSummary.includeUnknownCountry, false);
  assert.equal(continuedScenario.historyStatuses.at(-1), 'completed');
});

test('records a recoverable YouTube API error after an exact page as partial', async () => {
  reset({ failSearchToken: 'p2', pages: { first: { items: ['a', 'b', 'c'], nextPageToken: 'p2' } }, channelData: { a: channel('a', 10000), b: channel('b', 20000), c: channel('c', 30000) } });
  const response = await postSearch({ query: 'history', requestedCount: 5, includeUnknownSubscribers: false });
  assert.equal(response.status, 200);
  assert.equal(response.body.items.length, 3);
  assert.equal(response.body.isPartial, true);
  assert.equal(scenario.historyStatuses.at(-1), 'partial');
});

test('records a first-page YouTube failure as failed', async () => {
  reset({ failSearchToken: null, pages: {}, channelData: {} });
  scenario.pages.first = { items: [] };
  scenario.failSearchToken = null;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'www.googleapis.com') return jsonResponse({ error: { errors: [{ reason: 'backendError' }] } }, 500);
    return previousFetch(input, init);
  };
  try {
    const response = await postSearch({ query: 'failure', requestedCount: 5 });
    assert.equal(response.status, 502);
    assert.equal(scenario.historyStatuses.at(-1), 'failed');
  } finally { globalThis.fetch = previousFetch; }
});

test('rejects malformed YouTube search payloads and records the failed outcome', async () => {
  reset({ pages: {}, channelData: {} });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === 'www.googleapis.com') return jsonResponse({ items: 'not-an-array' });
    return previousFetch(input, init);
  };
  try {
    const response = await postSearch({ query: 'malformed response', requestedCount: 5 });
    assert.equal(response.status, 502);
    assert.equal(response.body.error.code, 'YOUTUBE_INVALID_RESPONSE');
    assert.equal(scenario.historyStatuses.at(-1), 'failed');
  } finally { globalThis.fetch = previousFetch; }
});

test('discovery filters and sorts by raw YouTube fields without converting hidden values to zero', async () => {
  const old = channel('old', 1000);
  old.statistics = { subscriberCount: '1000', viewCount: '500000', videoCount: '12' };
  old.snippet.publishedAt = '2018-01-01T00:00:00Z';
  const newer = channel('newer', 2000);
  newer.statistics = { subscriberCount: '2000', viewCount: '900000', videoCount: '90' };
  newer.snippet.publishedAt = '2022-01-01T00:00:00Z';
  const hidden = channel('hidden', undefined);
  hidden.statistics = { viewCount: '1000000', videoCount: '120' };
  hidden.snippet.publishedAt = '2023-01-01T00:00:00Z';
  reset({ pages: { first: { items: ['old', 'newer', 'hidden'] } }, channelData: { old, newer, hidden } });
  const response = await postSearch({ query: 'design', requestedCount: 2, discoveryMode: 'channels', minViews: 100000, maxVideoCount: 100, sortBy: 'totalViews', sortDirection: 'desc', includeUnknownMetrics: true });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items.map(item => item.channelId), ['newer', 'old']);
  assert.equal(response.body.items.find(item => item.channelId === 'hidden'), undefined);
  assert.equal(response.body.filtersApplied.sortBy, 'totalViews');
});

test('search variations round-robin across pages and retain per-query cursors on Load More', async () => {
  reset({
    pages: {
      first: { items: ['a'], nextPageToken: 'p1' },
      p1: { items: ['b'], nextPageToken: 'p2' },
      p2: { items: ['c'], nextPageToken: 'p3' },
      p3: { items: ['d'], nextPageToken: 'p4' },
      p4: { items: ['e'], nextPageToken: 'p5' },
      p5: { items: ['f'] },
    },
    channelData: Object.fromEntries(['a','b','c','d','e','f'].map((id, index) => [id, channel(id, (index + 1) * 1000)])),
  });
  const first = await postSearch({ query: 'gaming', searchQueries: ['gaming', 'gaming video editing'], requestedCount: 10, discoveryMode: 'channels' });
  assert.equal(first.body.nextPageToken, 'multi-query');
  assert.deepEqual(scenario.queryRequests.slice(0, 5).map(item => item.q), ['gaming', 'gaming video editing', 'gaming', 'gaming video editing', 'gaming']);
  assert.deepEqual(first.body.searchCursor.tokens, ['p3', 'p2']);
  const before = scenario.queryRequests.length;
  const more = await postSearch({ query: 'gaming', searchQueries: ['gaming', 'gaming video editing'], requestedCount: 7, discoveryMode: 'channels', pageToken: first.body.nextPageToken, searchCursor: first.body.searchCursor, excludeChannelIds: first.body.inspectedChannelIds });
  assert.equal(scenario.queryRequests[before].q, 'gaming video editing');
  assert.equal(scenario.queryRequests[before].pageToken, 'p2');
  assert.equal(more.status, 200);
});

test('quota estimate is authenticated and separates official API units from app allowances', async () => {
  reset({ searchReservations: 12, userApiCalls: 37, methodReservations: { 'channels.list': 20 } });
  const response = await postEstimate({ requestedCount: 20, discoveryMode: 'hybrid' });
  assert.equal(response.status, 200);
  assert.equal(response.body.expected.searchRequests, 1);
  assert.equal(response.body.quotaUnits.searchQueriesBucket.unitsPerCall, 1);
  assert.equal(response.body.appAllowance.searchRemaining, 28);
  assert.equal(response.body.appAllowance.userApiCallsRemaining, 83);
  assert.match(response.body.note, /other-methods bucket/);
});
