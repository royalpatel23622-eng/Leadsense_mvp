import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateYouTubeRequests, filterChannelsByLatestUpload, filterChannelsByRawFields, normalizeDiscoveryOptions, sortChannelsByRawField } from '../lib/youtube-discovery.mjs';

const channels = [
  { name: 'Hidden stats', subscribers: null, totalViews: null, videoCount: null, publishedAt: null, countryCode: null },
  { name: 'Small', subscribers: '1200', totalViews: '50000', videoCount: '12', publishedAt: '2022-01-01T00:00:00Z', countryCode: 'US', latestUpload: { publishedAt: '2025-01-01T00:00:00Z' } },
  { name: 'Large', subscribers: '5000', totalViews: '900000', videoCount: '80', publishedAt: '2020-01-01T00:00:00Z', countryCode: 'GB', latestUpload: { publishedAt: '2025-04-01T00:00:00Z' } },
];

test('raw metric filters use public views and video counts and preserve unknowns only when selected', () => {
  const filters = normalizeDiscoveryOptions({ minViews: 100000, maxVideoCount: 100 });
  assert.deepEqual(filterChannelsByRawFields(channels, filters).map(c => c.name), ['Hidden stats', 'Large']);
  assert.deepEqual(filterChannelsByRawFields(channels, normalizeDiscoveryOptions({ minViews: 100000, maxVideoCount: 100, includeUnknownMetrics: false })).map(c => c.name), ['Large']);
});

test('creation date bounds and malformed sort/filter values are validated', () => {
  const filters = normalizeDiscoveryOptions({ createdAfter: '2021-01-01', createdBefore: '2024-01-01', includeUnknownMetrics: false });
  assert.deepEqual(filterChannelsByRawFields(channels, filters).map(c => c.name), ['Small']);
  assert.throws(() => normalizeDiscoveryOptions({ sortBy: 'engagementScore' }), { code: 'INVALID_SORT_FIELD' });
  assert.throws(() => normalizeDiscoveryOptions({ minViews: 100, maxViews: 10 }), { code: 'INVALID_DISCOVERY_FILTER' });
});

test('raw-field sort supports ascending and descending while keeping hidden values last', () => {
  assert.deepEqual(sortChannelsByRawField(channels, normalizeDiscoveryOptions({ sortBy: 'totalViews', sortDirection: 'desc' })).map(c => c.name), ['Large', 'Small', 'Hidden stats']);
  assert.deepEqual(sortChannelsByRawField(channels, normalizeDiscoveryOptions({ sortBy: 'channelCreatedAt', sortDirection: 'asc' })).map(c => c.name), ['Large', 'Small', 'Hidden stats']);
  assert.deepEqual(sortChannelsByRawField(channels, normalizeDiscoveryOptions({ sortBy: 'country', sortDirection: 'desc' })).map(c => c.name), ['Small', 'Large', 'Hidden stats']);
});

test('latest-upload date filtering distinguishes unavailable upload evidence', () => {
  const selected = normalizeDiscoveryOptions({ latestUploadAfter: '2025-03-01', latestUploadBefore: '2025-05-01', includeUnknownMetrics: false });
  assert.deepEqual(filterChannelsByLatestUpload(channels, selected).map(c => c.name), ['Large']);
  assert.deepEqual(sortChannelsByRawField(channels, normalizeDiscoveryOptions({ sortBy: 'latestUploadDate' })).map(c => c.name), ['Large', 'Small', 'Hidden stats']);
});

test('quota estimate includes pagination and clearly separates API units from app limits', () => {
  const estimate = estimateYouTubeRequests({ requestedCount: 20, pageSize: 5, maxSearchPages: 5, discoveryMode: 'hybrid', latestUploadLimit: 5 });
  assert.equal(estimate.expected.searchRequests, 4);
  assert.equal(estimate.boundedMaximum.searchRequests, 5);
  assert.equal(estimate.quotaUnits.searchQueriesBucket.unitsPerCall, 1);
  assert.equal(estimate.quotaUnits.otherMethodsBucket.expected, 9);
  assert.equal(estimate.quotaUnits.otherMethodsBucket.boundedMaximum, 10);
  assert.match(estimate.note, /Google assigns 1 quota unit/);
});
