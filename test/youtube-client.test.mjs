import test from 'node:test';
import assert from 'node:assert/strict';
import { createYouTubeClient } from '../lib/youtube.mjs';

test('central YouTube client reserves each metadata API method before calling the API', async () => {
  const reservations = [];
  const requests = [];
  const client = createYouTubeClient({
    reserveCall: async (...args) => reservations.push(args),
    fetchImpl: async (url, options) => { requests.push({ url: new URL(url), options }); return new Response(JSON.stringify({ items: [] }), { status: 200 }); },
  });
  await client('channels', { part: 'snippet', id: 'UCabc' }, 'user-123', { deadlineAt: Date.now() + 1000 });
  assert.deepEqual(reservations, [['channels.list', 'user-123', { deadlineAt: reservations[0][2].deadlineAt }]]);
  assert.equal(requests[0].url.pathname, '/youtube/v3/channels');
  assert.equal(requests[0].url.searchParams.get('id'), 'UCabc');
  assert.equal(requests[0].options.headers.Accept, 'application/json');
});

test('search API calls are accounted by the discovery flow, not double-reserved as metadata', async () => {
  let reserved = 0;
  const client = createYouTubeClient({ reserveCall: async () => { reserved += 1; }, fetchImpl: async () => new Response('{"items":[]}', { status: 200 }) });
  await client('search', { part: 'snippet', type: 'channel' }, 'user', { deadlineAt: Date.now() + 1000 });
  assert.equal(reserved, 0);
});

test('central YouTube client rejects unsupported resources and malformed responses', async () => {
  const client = createYouTubeClient({ reserveCall: async () => {}, fetchImpl: async () => new Response('{"items":"bad"}', { status: 200 }) });
  await assert.rejects(client('unknown', {}, 'user'), { code: 'YOUTUBE_METHOD_INVALID' });
  await assert.rejects(client('channels', {}, 'user'), { code: 'YOUTUBE_INVALID_RESPONSE' });
});
