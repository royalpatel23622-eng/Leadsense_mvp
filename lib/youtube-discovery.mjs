const NUMERIC_FIELDS = Object.freeze({
  minViews: 'totalViews', maxViews: 'totalViews',
  minVideoCount: 'videoCount', maxVideoCount: 'videoCount',
});

export const DISCOVERY_SORT_FIELDS = Object.freeze(['youtubeOrder', 'subscribers', 'totalViews', 'videoCount', 'channelCreatedAt', 'latestUploadDate', 'country']);

function integer(value, label) {
  if (value == null || value === '') return null;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw Object.assign(new Error(`${label} must be a whole number of zero or more.`), { status: 400, code: 'INVALID_DISCOVERY_FILTER' });
  return number;
}

function date(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw Object.assign(new Error(`${label} must be a valid date.`), { status: 400, code: 'INVALID_DISCOVERY_FILTER' });
  }
  return value;
}

export function normalizeDiscoveryOptions(body = {}) {
  const filters = {
    minViews: integer(body.minViews, 'Minimum total views'),
    maxViews: integer(body.maxViews, 'Maximum total views'),
    minVideoCount: integer(body.minVideoCount, 'Minimum video count'),
    maxVideoCount: integer(body.maxVideoCount, 'Maximum video count'),
    createdAfter: date(body.createdAfter, 'Channel created after'),
    createdBefore: date(body.createdBefore, 'Channel created before'),
    latestUploadAfter: date(body.latestUploadAfter, 'Latest upload after'),
    latestUploadBefore: date(body.latestUploadBefore, 'Latest upload before'),
  };
  for (const [min, max, label] of [['minViews', 'maxViews', 'total views'], ['minVideoCount', 'maxVideoCount', 'video count']]) {
    if (filters[min] != null && filters[max] != null && filters[min] > filters[max]) throw Object.assign(new Error(`Minimum ${label} must not exceed maximum ${label}.`), { status: 400, code: 'INVALID_DISCOVERY_FILTER' });
  }
  if (filters.createdAfter && filters.createdBefore && filters.createdAfter > filters.createdBefore) throw Object.assign(new Error('The channel creation date range is reversed.'), { status: 400, code: 'INVALID_DISCOVERY_FILTER' });
  if (filters.latestUploadAfter && filters.latestUploadBefore && filters.latestUploadAfter > filters.latestUploadBefore) throw Object.assign(new Error('The latest upload date range is reversed.'), { status: 400, code: 'INVALID_DISCOVERY_FILTER' });
  const sortBy = body.sortBy == null ? 'youtubeOrder' : String(body.sortBy);
  const sortDirection = body.sortDirection == null ? 'desc' : String(body.sortDirection);
  if (!DISCOVERY_SORT_FIELDS.includes(sortBy)) throw Object.assign(new Error('Choose a supported channel sort field.'), { status: 400, code: 'INVALID_SORT_FIELD' });
  if (!['asc', 'desc'].includes(sortDirection)) throw Object.assign(new Error('Sort direction must be ascending or descending.'), { status: 400, code: 'INVALID_SORT_DIRECTION' });
  return { ...filters, sortBy, sortDirection, includeUnknownMetrics: body.includeUnknownMetrics !== false };
}

function numericFieldValue(channel, field) {
  const raw = field === 'subscribers' ? channel.subscribers : channel[field];
  if (raw == null || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export function filterChannelsByRawFields(channels, options) {
  return channels.filter(channel => {
    for (const [bound, field] of Object.entries(NUMERIC_FIELDS)) {
      const limit = options[bound];
      if (limit == null) continue;
      const value = numericFieldValue(channel, field);
      if (value == null) { if (!options.includeUnknownMetrics) return false; continue; }
      if (bound.startsWith('min') && value < limit) return false;
      if (bound.startsWith('max') && value > limit) return false;
    }
    const created = typeof channel.publishedAt === 'string' && Number.isFinite(Date.parse(channel.publishedAt)) ? channel.publishedAt.slice(0, 10) : null;
    if ((options.createdAfter || options.createdBefore) && !created && !options.includeUnknownMetrics) return false;
    if (created && options.createdAfter && created < options.createdAfter) return false;
    if (created && options.createdBefore && created > options.createdBefore) return false;
    return true;
  });
}

function sortValue(channel, sortBy) {
  switch (sortBy) {
    case 'subscribers': return numericFieldValue(channel, 'subscribers');
    case 'totalViews': return numericFieldValue(channel, 'totalViews');
    case 'videoCount': return numericFieldValue(channel, 'videoCount');
    case 'channelCreatedAt': return channel.publishedAt && Number.isFinite(Date.parse(channel.publishedAt)) ? Date.parse(channel.publishedAt) : null;
    case 'latestUploadDate': return channel.latestUpload?.publishedAt && Number.isFinite(Date.parse(channel.latestUpload.publishedAt)) ? Date.parse(channel.latestUpload.publishedAt) : null;
    case 'country': return typeof channel.countryCode === 'string' ? channel.countryCode : null;
    default: return null;
  }
}

export function sortChannelsByRawField(channels, options) {
  if (options.sortBy === 'youtubeOrder') return [...channels];
  const direction = options.sortDirection === 'asc' ? 1 : -1;
  return [...channels].sort((left, right) => {
    const a = sortValue(left, options.sortBy);
    const b = sortValue(right, options.sortBy);
    // Unavailable values stay at the end for either direction; they are never
    // converted to zero or treated as the smallest/largest public statistic.
    if (a == null && b == null) return String(left.name || '').localeCompare(String(right.name || ''));
    if (a == null) return 1;
    if (b == null) return -1;
    const compare = typeof a === 'string' && typeof b === 'string' ? a.localeCompare(b) : Number(a) - Number(b);
    return compare * direction;
  });
}

export function filterChannelsByLatestUpload(channels, options) {
  if (!options.latestUploadAfter && !options.latestUploadBefore) return channels;
  return channels.filter(channel => {
    const publishedAt = channel.latestUpload?.publishedAt;
    const day = typeof publishedAt === 'string' && Number.isFinite(Date.parse(publishedAt)) ? publishedAt.slice(0, 10) : null;
    if (!day) return options.includeUnknownMetrics;
    if (options.latestUploadAfter && day < options.latestUploadAfter) return false;
    if (options.latestUploadBefore && day > options.latestUploadBefore) return false;
    return true;
  });
}

export function estimateYouTubeRequests({ requestedCount = 20, pageSize = 50, maxSearchPages = 5, discoveryMode = 'hybrid', latestUploadLimit = 5, searchPhraseCount = 1 } = {}) {
  const requested = Math.max(1, Math.min(50, Number(requestedCount) || 20));
  const size = Math.max(1, Math.min(50, Number(pageSize) || 50));
  const pageCap = Math.max(1, Math.min(5, Number(maxSearchPages) || 5));
  const phrases = Math.max(1, Math.min(4, Number(searchPhraseCount) || 1));
  // Minimum expected requests covers each distinct query phrase once and scales
  // with requested results/page size. Strong filters can require more pages.
  const likelySearchPages = Math.min(pageCap, Math.max(phrases, Math.ceil(requested / size), 1));
  const boundedSearchPages = pageCap;
  const expectedMetadataPages = likelySearchPages;
  const boundedMetadataPages = pageCap;
  const latestUploadRequests = Math.min(requested, Math.max(0, Number(latestUploadLimit) || 0));
  return {
    expected: { searchRequests: likelySearchPages, channelEnrichmentRequests: expectedMetadataPages, latestUploadRequests },
    boundedMaximum: { searchRequests: boundedSearchPages, channelEnrichmentRequests: boundedMetadataPages, latestUploadRequests },
    searchPhraseCount: phrases,
    quotaUnits: {
      searchQueriesBucket: { expected: likelySearchPages, boundedMaximum: boundedSearchPages, unitsPerCall: 1 },
      otherMethodsBucket: { expected: expectedMetadataPages + latestUploadRequests, boundedMaximum: boundedMetadataPages + latestUploadRequests, unitsPerCall: 1 },
    },
    officialQuotaEstimate: true,
    partialResultsPossible: true,
    note: 'Expected requests assume one page per distinct search phrase and a page-size estimate; strict filters or hidden fields can require more pages. The bounded maximum uses the configured page cap. Google assigns 1 quota unit to each search.list call; each channels.list and playlistItems.list call is 1 unit in the other-methods bucket. This estimate excludes calls by other Google Cloud clients and may be lower than actual usage if retries or partial pages occur.',
  };
}
