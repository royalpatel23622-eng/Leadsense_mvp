import test from 'node:test';
import assert from 'node:assert/strict';
import { durationSeconds, isShortDurationCandidate, mapChannel } from '../lib/youtube-metadata.mjs';

test('reads YouTube ISO 8601 video durations', () => {
  assert.equal(durationSeconds('PT1M30S'), 90);
  assert.equal(durationSeconds('PT2H3M4S'), 7384);
  assert.equal(durationSeconds('P1DT1S'), 86401);
  assert.equal(durationSeconds('PT'), null);
  assert.equal(durationSeconds('not-a-duration'), null);
});

test('only marks short-duration candidates and leaves Shorts format unconfirmed', () => {
  assert.equal(isShortDurationCandidate('PT3M'), true);
  assert.equal(isShortDurationCandidate('PT3M1S'), false);
  assert.equal(isShortDurationCandidate('P1D'), false);
  assert.equal(isShortDurationCandidate(null), false);
});

test('maps channel resources consistently and preserves hidden statistics as unavailable', () => {
  const mapped = mapChannel({
    id: 'UC1234567890123456789012',
    snippet: { title: '  Sample Creator ', country: 'in', customUrl: '@sample', publishedAt: '2020-01-02T00:00:00Z', thumbnails: { high: { url: 'https://i.ytimg.com/high.jpg' } } },
    statistics: { viewCount: '456', videoCount: '12' },
    topicDetails: { topicCategories: ['https://en.wikipedia.org/wiki/Gaming'] },
  }, { retrievedAt: '2026-12-01T00:00:00.000Z' });
  assert.deepEqual(mapped, {
    channelId: 'UC1234567890123456789012', name: 'Sample Creator', description: '', customUrl: '@sample', countryCode: 'IN',
    publishedAt: '2020-01-02T00:00:00Z', thumbnail: 'https://i.ytimg.com/high.jpg', subscribers: null, totalViews: '456', videoCount: '12',
    topicCategories: ['https://en.wikipedia.org/wiki/Gaming'], uploadsPlaylistId: null, latestUpload: null, channelUrl: 'https://www.youtube.com/channel/UC1234567890123456789012',
    fetchedAt: '2026-12-01T00:00:00.000Z', source: 'YouTube Data API',
  });
  assert.equal(mapChannel({ snippet: { title: 'Missing ID' } }), null);
  assert.equal(mapChannel(null), null);
});
