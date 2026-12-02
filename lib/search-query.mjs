// A checked-in ISO alpha-2 list means country parsing never relies on locale
// data being able to enumerate countries. Intl is used only for English names.
const ISO_COUNTRY_CODES = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/);
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const COUNTRY_ALIASES = new Map();
for (const code of ISO_COUNTRY_CODES) {
  const name = regionNames.of(code);
  if (name && name !== 'Unknown Region') COUNTRY_ALIASES.set(name.toLowerCase(), code);
}
for (const [alias, code] of Object.entries({
  usa: 'US', america: 'US', uk: 'GB', britain: 'GB', 'great britain': 'GB',
  'south korea': 'KR', 'republic of korea': 'KR', 'north korea': 'KP',
  'democratic republic of the congo': 'CD', 'dr congo': 'CD', 'republic of the congo': 'CG',
  'ivory coast': 'CI', 'cote d ivoire': 'CI', 'côte d’ivoire': 'CI',
  'czech republic': 'CZ', uae: 'AE', 'vatican city': 'VA',
})) COUNTRY_ALIASES.set(alias, code);
const COUNTRY_NAMES = [...COUNTRY_ALIASES.entries()].sort((a, b) => b[0].length - a[0].length);

const SERVICES = [
  { label: 'Video editing', terms: /\b(video editor|video editing|editing service|edit(?:ing)? videos|gaming video editing)\b/i },
  { label: 'Podcast editing', terms: /\b(podcast editing|podcast editor|edit(?:ing)? podcasts)\b/i },
  { label: 'Captions and subtitles', terms: /\b(captions?|subtitles?|closed captions|subtitle editing)\b/i },
  { label: 'Motion graphics', terms: /\b(motion graphics?|motion design|animated graphics?)\b/i },
  { label: 'Thumbnail design', terms: /\b(thumbnails?|thumbnail design|cover art)\b/i },
  { label: 'YouTube SEO', terms: /\b(youtube seo|seo service|search optimization)\b/i },
  { label: 'Channel management', terms: /\b(channel management|manage (?:a |their )?channel)\b/i },
  { label: 'Short-form editing', terms: /\b(short[- ]form(?: video)?|youtube shorts|shorts editing|reels editing|tiktok editing)\b/i },
  { label: 'Animation', terms: /\b(animation|animator|2d animation|3d animation)\b/i },
  { label: 'Content repurposing', terms: /\b(content repurposing|repurpose content|turn(?:ing)? (?:long[- ]form )?videos? into shorts)\b/i },
  { label: 'Content strategy', terms: /\b(content strategy|content planning|content strategist)\b/i },
  { label: 'Branding', terms: /\b(channel branding|branding service|brand identity)\b/i },
];

function countValue(value) {
  const parsed = Number(String(value).replaceAll(',', ''));
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

function numberToken(text) {
  const match = text.match(/\d+(?:,\d{3})*(?:\.\d+)?\s*[km]?/i);
  if (!match) return null;
  const raw = match[0].replaceAll(',', '').trim();
  const multiplier = /m$/i.test(raw) ? 1_000_000 : /k$/i.test(raw) ? 1_000 : 1;
  return Math.round(Number(raw.replace(/[km]$/i, '')) * multiplier);
}

function detectSubscriberRange(text) {
  const patterns = [
    /(?:between|from)\s+(\d[\d,.]*\s*[km]?)\s+(?:and|to|-)\s+(\d[\d,.]*\s*[km]?)\s*(?:subscribers?|subs?)?/i,
    /(\d[\d,.]*\s*[km]?)\s*(?:to|-)\s*(\d[\d,.]*\s*[km]?)\s*(?:subscribers?|subs?)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return { min: numberToken(match[1]), max: numberToken(match[2]), matched: match[0] };
  }
  const minMatch = text.match(/(?:at least|over|more than|minimum(?: of)?)\s+(\d[\d,.]*\s*[km]?)\s*(?:subscribers?|subs?)/i);
  const maxMatch = text.match(/(?:under|below|less than|up to|maximum(?: of)?)\s+(\d[\d,.]*\s*[km]?)\s*(?:subscribers?|subs?)/i);
  return {
    min: minMatch ? numberToken(minMatch[1]) : null,
    max: maxMatch ? numberToken(maxMatch[1]) : null,
    matched: [minMatch?.[0], maxMatch?.[0]].filter(Boolean).join(' '),
  };
}

function detectCountries(text) {
  const normalized = text.toLowerCase();
  const found = [];
  for (const [alias, code] of COUNTRY_NAMES) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`(?:^|[^a-z])${escaped}(?=$|[^a-z])`, 'i').exec(normalized);
    if (match && !found.some(item => item.code === code)) found.push({ code, index: match.index + match[0].length - alias.length });
  }
  // Two-letter codes need an explicit country cue and uppercase spelling.
  // This avoids treating ordinary uppercase words as geography.
  const explicitCodes = [
    /\b(?:in|from)\s+(?:the\s+)?([A-Z]{2})\b/g,
    /\bcountry(?:\s+is)?\s*:?\s*([A-Z]{2})\b/g,
  ];
  for (const pattern of explicitCodes) for (const match of text.matchAll(pattern)) {
    const code = ISO_COUNTRY_CODES.includes(match[1]) ? match[1] : (match[1] === 'UK' ? 'GB' : null);
    if (code && !found.some(item => item.code === code)) found.push({ code, index: match.index + match[0].lastIndexOf(match[1]) });
  }
  return found.sort((a, b) => a.index - b.index).map(item => item.code);
}

function cleanSearchTerms(text, service, countries, subscriberRange) {
  let terms = text;
  if (service) terms = terms.replace(SERVICES.find(item => item.label === service)?.terms, ' ');
  for (const [alias] of COUNTRY_NAMES) {
    terms = terms.replace(new RegExp(`(?:^|[^a-z])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z])`, 'ig'), ' ');
  }
  terms = terms.replace(new RegExp(`\\b(?:${[...ISO_COUNTRY_CODES, 'UK'].join('|')})\\b`, 'g'), ' ');
  if (subscriberRange.matched) terms = terms.replace(subscriberRange.matched, ' ');
  terms = terms.replace(/\b(i am|i'm|we are|we're|find|discover|search for|look for|channels?|creators?|with|between|from|that|who|have|has|in|the|a|an|my service is|prioritize|prioritise|please|and|or|to|for|of|country)\b/gi, ' ');
  terms = terms.replace(/\b(declining views|inconsistent uploads|weak engagement|potential editing opportunities|growing|small|medium|large)\b/gi, ' ');
  terms = terms.replace(/[^\p{L}\p{N}\s&'-]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!terms) terms = text.trim();
  return terms.slice(0, 120);
}

/** Honest, deterministic draft parser. It does not call or claim to be an AI model. */
export function interpretSearchQuery(input) {
  if (typeof input !== 'string' || input.trim().length < 3 || input.trim().length > 1000) {
    throw Object.assign(new Error('Describe your target in 3 to 1,000 characters.'), { status: 400, code: 'INVALID_QUERY' });
  }
  const text = input.trim();
  const service = SERVICES.find(item => item.terms.test(text))?.label || null;
  const countries = detectCountries(text);
  const range = detectSubscriberRange(text);
  const requested = text.match(/\b(?:top|first|show me|give me|find)\s+(\d{1,2})(?:\s+[\p{L}-]+){0,3}\s+(?:leads?|channels?|creators?)\b/iu);
  const requestedCount = requested ? Math.max(1, Math.min(50, countValue(requested[1]))) : 20;
  const hasSignals = Boolean(service || countries.length || range.min != null || range.max != null);
  return {
    method: 'rule_based_preview',
    confidence: hasSignals ? 'medium' : 'low',
    filters: {
      searchTerms: cleanSearchTerms(text, service, countries, range),
      service,
      declaredCountries: countries,
      minSubscribers: range.min,
      maxSubscribers: range.max,
      requestedCount,
    },
    needsReview: true,
  };
}
