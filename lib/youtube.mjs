const RESOURCES = new Set(['search', 'channels', 'videos', 'playlists', 'playlistItems']);

function apiError(status, payload) {
  const reason = payload?.error?.errors?.[0]?.reason || '';
  if (status === 403 && /quota|dailyLimit|rateLimit/i.test(reason)) return Object.assign(new Error('YouTube search quota is used up for now. Try again later or check your Google Cloud quota.'), { status: 429, code: 'YOUTUBE_QUOTA' });
  if (status === 403) return Object.assign(new Error('YouTube did not accept the API key. Check that YouTube Data API v3 is enabled for the key.'), { status: 503, code: 'YOUTUBE_SETUP' });
  if (status === 400) return Object.assign(new Error('YouTube could not use those search settings. Change the search and try again.'), { status: 400, code: 'YOUTUBE_BAD_REQUEST' });
  return Object.assign(new Error('YouTube is temporarily unavailable. Try again shortly.'), { status: 502, code: 'YOUTUBE_UNAVAILABLE' });
}

/**
 * Server-side YouTube Data API transport. Search/quota policy stays in the
 * discovery service; metadata methods reserve their persistent slot here.
 */
export function createYouTubeClient({ reserveCall, fetchImpl = (...args) => globalThis.fetch(...args), apiBase = 'https://www.googleapis.com/youtube/v3', timeoutMs = 15_000 } = {}) {
  if (typeof reserveCall !== 'function') throw new TypeError('YouTube client needs a persistent quota reservation function.');
  return async function googleGet(resource, params, userId, usageState) {
    if (!RESOURCES.has(resource)) throw Object.assign(new Error('Unsupported YouTube API method.'), { status: 400, code: 'YOUTUBE_METHOD_INVALID' });
    const remainingMs = usageState?.deadlineAt ? usageState.deadlineAt - Date.now() : timeoutMs;
    if (remainingMs <= 0) throw Object.assign(new Error('The YouTube request took too long. Your current results are shown as partial.'), { status: 504, code: 'YOUTUBE_TIMEOUT' });
    if (resource !== 'search') {
      const method = resource === 'playlistItems' ? 'playlistItems.list' : `${resource}.list`;
      await reserveCall(method, userId, usageState);
    }
    const url = new URL(`${apiBase}/${resource}`);
    for (const [key, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, remainingMs))),
    }).catch(error => {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw Object.assign(new Error('YouTube did not respond before the request timed out.'), { status: 504, code: 'YOUTUBE_TIMEOUT' });
      throw error;
    });
    let payload;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok) throw apiError(response.status, payload);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || (payload.items != null && !Array.isArray(payload.items))) {
      throw Object.assign(new Error('YouTube returned an unreadable response. Try the search again.'), { status: 502, code: 'YOUTUBE_INVALID_RESPONSE' });
    }
    return payload;
  };
}
