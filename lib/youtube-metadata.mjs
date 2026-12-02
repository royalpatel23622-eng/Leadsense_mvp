// YouTube returns ISO 8601 durations (for example PT1M30S).
export function durationSeconds(duration) {
  if (typeof duration !== 'string') return null;
  const match = duration.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/);
  if (!match || !match.slice(1).some(value => value !== undefined)) return null;
  return (Number(match[1]) || 0) * 86400 + (Number(match[2]) || 0) * 3600 + (Number(match[3]) || 0) * 60 + (Number(match[4]) || 0);
}

// This is only a duration hint. The public API fields used by LeadSense do not
// confirm whether YouTube displays a video in the Shorts player.
export function isShortDurationCandidate(duration) {
  const seconds = durationSeconds(duration);
  return seconds !== null && seconds <= 180;
}

/**
 * Normalize a channels.list resource to the same public LeadSense shape,
 * whether it came from channel search, recent-video discovery or inspection.
 * This deliberately preserves hidden statistics as null and never derives a score.
 */
export function mapChannel(channel, { retrievedAt = new Date().toISOString() } = {}) {
  if (!channel || typeof channel !== 'object' || Array.isArray(channel)) return null;
  const channelId = typeof channel.id === 'string' ? channel.id : (typeof channel.channelId === 'string' ? channel.channelId : '');
  // API responses supply canonical IDs. Keep this mapper tolerant of short
  // synthetic IDs used by deterministic integration fixtures.
  if (!channelId || channelId.length > 100) return null;
  const snippet = channel.snippet && typeof channel.snippet === 'object' ? channel.snippet : {};
  const statistics = channel.statistics && typeof channel.statistics === 'object' ? channel.statistics : {};
  const topics = channel.topicDetails?.topicCategories;
  return {
    channelId,
    name: typeof snippet.title === 'string' && snippet.title.trim() ? snippet.title.trim() : 'Untitled channel',
    description: typeof snippet.description === 'string' ? snippet.description : '',
    customUrl: typeof snippet.customUrl === 'string' && snippet.customUrl.trim() ? snippet.customUrl.trim() : null,
    countryCode: typeof snippet.country === 'string' && /^[A-Za-z]{2}$/.test(snippet.country) ? snippet.country.toUpperCase() : null,
    publishedAt: typeof snippet.publishedAt === 'string' ? snippet.publishedAt : null,
    thumbnail: snippet.thumbnails?.high?.url || snippet.thumbnails?.medium?.url || snippet.thumbnails?.default?.url || null,
    subscribers: statistics.subscriberCount ?? null,
    totalViews: statistics.viewCount ?? null,
    videoCount: statistics.videoCount ?? null,
    topicCategories: Array.isArray(topics) ? [...topics] : [],
    uploadsPlaylistId: typeof channel.contentDetails?.relatedPlaylists?.uploads === 'string' ? channel.contentDetails.relatedPlaylists.uploads : null,
    latestUpload: null,
    channelUrl: `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`,
    fetchedAt: retrievedAt,
    source: 'YouTube Data API',
  };
}
