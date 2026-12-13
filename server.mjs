import { setTimeout as waitForRetry } from 'node:timers/promises';
import http from 'node:http';
import { foundation } from './lib/foundation.mjs';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { interpretSearchQuery } from './lib/search-query.mjs';
import { dedupeChannelsById, describeFilterMisses, filterByDeclaredCountry, filterByPublicSubscribers, normalizeSubscriberRange } from './lib/search-filters.mjs';
import { isShortDurationCandidate, mapChannel } from './lib/youtube-metadata.mjs';
import { estimateYouTubeRequests, filterChannelsByLatestUpload, filterChannelsByRawFields, normalizeDiscoveryOptions, sortChannelsByRawField } from './lib/youtube-discovery.mjs';
import { createYouTubeClient } from './lib/youtube.mjs';
import { attachProvenance } from './lib/creator-provenance.mjs';
import { classifyCreatorEvidence } from './lib/creator-evidence.mjs';
import { interpretYoutubeSearch, deterministicAiFallback, deterministicYoutubeDraft } from './lib/ai-intelligence.mjs';
import { DEFAULT_GROQ_MODEL } from './lib/groq-provider.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.join(ROOT, 'outputs');

// Load a local .env without a third-party package. Render uses its Environment tab.
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const raw of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!match || process.env[match[1]]) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}

const PORT = Number(process.env.PORT || 3000);
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_AUTH_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || SUPABASE_KEY;
const YOUTUBE_KEY = process.env.YOUTUBE_API_KEY || '';
const AI_PROVIDER = String(process.env.AI_PROVIDER || 'groq').trim().toLowerCase();
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const GROQ_MODEL = process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
const WEBSIGNAL_SERVICE_VALUE = String(process.env.WEBSIGNAL_SERVICE_URL || '').trim().replace(/\/+$/, '');
const WEBSIGNAL_SERVICE_URL = WEBSIGNAL_SERVICE_VALUE && !/^https?:\/\//i.test(WEBSIGNAL_SERVICE_VALUE) ? `http://${WEBSIGNAL_SERVICE_VALUE}` : WEBSIGNAL_SERVICE_VALUE;
export function isValidWebSignalServiceUrl(value, production = process.env.NODE_ENV === 'production') {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const publicHost = !isIP(hostname) && hostname !== 'localhost' && !hostname.endsWith('.localhost') && !hostname.endsWith('.local');
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash && (!production || (url.protocol === 'https:' && publicHost));
  } catch { return false; }
}
const WEBSIGNAL_INTERNAL_TOKEN = process.env.WEBSIGNAL_INTERNAL_TOKEN || '';
const AI_TIMEOUT_SECONDS = Math.max(5, Math.min(120, Number(process.env.AI_TIMEOUT_SECONDS || 45)));
const AI_MAX_RETRIES = Math.max(0, Math.min(2, Number(process.env.AI_MAX_RETRIES ?? 1)));
const AI_GLOBAL_DAILY_REQUEST_LIMIT = Math.max(1, Math.min(100_000, Number(process.env.AI_GLOBAL_DAILY_REQUEST_LIMIT || process.env.AI_MAX_DAILY_REQUESTS || 100)));
const AI_GLOBAL_DAILY_CATEGORY_LIMIT = Math.max(1, Math.min(AI_GLOBAL_DAILY_REQUEST_LIMIT, Number(process.env.AI_GLOBAL_DAILY_CATEGORY_LIMIT || 50)));
const AI_USER_DAILY_REQUEST_LIMIT = Math.max(1, Math.min(10_000, Number(process.env.AI_USER_DAILY_REQUEST_LIMIT || 20)));
const AI_USER_DAILY_CATEGORY_LIMIT = Math.max(1, Math.min(AI_USER_DAILY_REQUEST_LIMIT, Number(process.env.AI_USER_DAILY_CATEGORY_LIMIT || 10)));
const SEARCH_LIMIT = Math.max(1, Math.min(100, Number(process.env.YOUTUBE_DAILY_SEARCH_LIMIT || 40)));
const OTHER_UNITS_LIMIT = Math.max(1, Math.min(10_000, Number(process.env.YOUTUBE_DAILY_OTHER_UNITS_LIMIT || 9_000)));
const USER_DAILY_SEARCH_LIMIT = Math.max(1, Math.min(1000, Number(process.env.USER_DAILY_SEARCH_LIMIT || 10)));
const USER_DAILY_ANALYSIS_LIMIT = Math.max(1, Math.min(1000, Number(process.env.USER_DAILY_ANALYSIS_LIMIT || 20)));
const USER_DAILY_API_CALL_LIMIT = Math.max(1, Math.min(10_000, Number(process.env.USER_DAILY_API_CALL_LIMIT || 120)));
const RATE_LIMIT = Math.max(10, Math.min(1000, Number(process.env.API_RATE_LIMIT_PER_MINUTE || 60)));
const AUTH_LOGIN_RATE_LIMIT = Math.max(1, Math.min(100, Number(process.env.API_AUTH_LOGIN_RATE_LIMIT || 10)));
const AUTH_SIGNUP_RATE_LIMIT = Math.max(1, Math.min(100, Number(process.env.API_AUTH_SIGNUP_RATE_LIMIT || 5)));
const YOUTUBE_SEARCH_RATE_LIMIT = Math.max(1, Math.min(100, Number(process.env.API_YOUTUBE_SEARCH_RATE_LIMIT || 12)));
const YOUTUBE_INSPECT_RATE_LIMIT = Math.max(1, Math.min(100, Number(process.env.API_YOUTUBE_INSPECT_RATE_LIMIT || 12)));
const WEBSIGNAL_SCAN_RATE_LIMIT = Math.max(1, Math.min(20, Number(process.env.API_WEBSIGNAL_SCAN_RATE_LIMIT || 3)));
const YOUTUBE_OPERATION_TIMEOUT_MS = Math.max(10_000, Math.min(60_000, Number(process.env.YOUTUBE_OPERATION_TIMEOUT_MS || 25_000)));
const LIMIT_WINDOW_MS = 60_000;
const ipBuckets = new Map();
let localSearchDate = '';
let localSearchCalls = 0;
const localAiUsage = new Map();

function aiConfigured() { return AI_PROVIDER === 'groq' && Boolean(GROQ_API_KEY); }

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://www.googletagmanager.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://yt3.ggpht.com https://yt3.googleusercontent.com https://lh3.googleusercontent.com https://developers.google.com https://www.google-analytics.com; connect-src 'self' http://127.0.0.1:11434 http://localhost:11434 https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

export function securityHeadersFor(req, nonce) {
  const headers = { ...securityHeaders };
  if (nonce) headers['Content-Security-Policy'] = headers['Content-Security-Policy'].replace("script-src 'self' https://www.googletagmanager.com", `script-src 'self' 'nonce-${nonce}' https://www.googletagmanager.com`);
  let configuredHttps = false;
  try { configuredHttps = new URL(process.env.APP_URL || '').protocol === 'https:'; } catch {}
  const forwardedProto = Boolean(process.env.TRUSTED_CLIENT_IP_HEADER) && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
  if (process.env.NODE_ENV === 'production' && (configuredHttps || forwardedProto || Boolean(req.socket?.encrypted))) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

function send(res, status, body, extra = {}) {
  const bytes = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { ...(res.securityHeaders || securityHeaders), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': bytes.length, ...extra });
  res.end(bytes);
}

function safeError(res, status, code, message) {
  send(res, status, { error: { code, message } });
}

export function getClientIp(req) {
  // Trust one explicitly configured, proxy-overwritten single-IP header. In
  // particular, do not use the leftmost X-Forwarded-For value on Render: it
  // can contain a value supplied by the caller before the proxy appends its IP.
  const socketIp = req.socket?.remoteAddress || 'unknown';
  const trustedHeader = String(process.env.TRUSTED_CLIENT_IP_HEADER || '').toLowerCase();
  if (!['cf-connecting-ip','x-real-ip','x-forwarded-for'].includes(trustedHeader)) return socketIp;
  const forwarded = req.headers[trustedHeader];
  if (typeof forwarded !== 'string') return socketIp;
  const candidate = forwarded.trim();
  return isIP(candidate) ? candidate : socketIp;
}

function rateLimitPolicy(pathname, method) {
  if (pathname === '/api/contact' && method === 'POST') return { bucket: 'public-contact', limit: 3 };
  if (pathname === '/api/auth/login') return { bucket: 'auth-login', limit: AUTH_LOGIN_RATE_LIMIT };
  if (pathname === '/api/auth/signup') return { bucket: 'auth-signup', limit: AUTH_SIGNUP_RATE_LIMIT };
  if (pathname === '/api/youtube/search') return { bucket: 'youtube-search', limit: YOUTUBE_SEARCH_RATE_LIMIT };
  if (pathname === '/api/youtube/import') return { bucket: 'youtube-import', limit: YOUTUBE_INSPECT_RATE_LIMIT };
  if (pathname === '/api/youtube/inspect') return { bucket: 'youtube-inspect', limit: YOUTUBE_INSPECT_RATE_LIMIT };
  if (method === 'POST' && pathname === '/api/websignal/scans') return { bucket: 'websignal-scans', limit: WEBSIGNAL_SCAN_RATE_LIMIT };
  if (pathname === '/api/search/interpret') return { bucket: 'ai-youtube-interpret', limit: 12 };
  if (pathname === '/api/prospects/import-csv') return { bucket: 'prospect-csv-import', limit: 8 };
  if (/^\/api\/prospects\/[0-9a-f-]{36}\/website-scan$/i.test(pathname)) return { bucket: 'website-scan', limit: 3 };
  if (pathname === '/api/website-intelligence') return { bucket: 'website-intelligence', limit: 3 };
  if (pathname === '/api/website-intelligence/analyze') return { bucket: 'ai-website-analysis', limit: 3 };
  return { bucket: 'api', limit: RATE_LIMIT };
}

async function withinRateLimit(req, res, pathname, method) {
  if (pathname === '/api/health') return true;
  const now = Date.now();
  const ip = getClientIp(req);
  const policy = rateLimitPolicy(pathname, method);
  const key = `${policy.bucket}:${ip}`;
  if (process.env.NODE_ENV === 'production') {
    if (!databaseConfigured()) {
      safeError(res, 503, 'RATE_LIMIT_BACKEND_UNAVAILABLE', 'The shared request protection is not configured. Contact the workspace administrator.');
      return false;
    }
    const digest = createHmac('sha256', SUPABASE_KEY).update(key).digest('hex');
    try {
      await dbRequest('rpc/take_api_rate_limit_slot', { method: 'POST', body: { p_bucket_hash: digest, p_limit: policy.limit, p_window_seconds: 60 } });
      return true;
    } catch (error) {
      if (error.code === 'API_RATE_LIMITED') {
        res.setHeader('Retry-After', '60');
        safeError(res, 429, 'RATE_LIMITED', 'Too many requests. Wait a minute and try again.');
        return false;
      }
      safeError(res, 503, 'RATE_LIMIT_BACKEND_UNAVAILABLE', 'Request protection is temporarily unavailable. Try again shortly.');
      return false;
    }
  }
  const bucket = ipBuckets.get(key);
  if (!bucket || now - bucket.startedAt >= LIMIT_WINDOW_MS) {
    ipBuckets.set(key, { startedAt: now, count: 1 });
    if (ipBuckets.size > 5000) {
      for (const [key, value] of ipBuckets) if (now - value.startedAt > LIMIT_WINDOW_MS * 2) ipBuckets.delete(key);
    }
    return true;
  }
  bucket.count += 1;
  if (bucket.count <= policy.limit) return true;
  res.setHeader('Retry-After', '60');
  safeError(res, 429, 'RATE_LIMITED', 'Too many requests. Wait a minute and try again.');
  return false;
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return process.env.NODE_ENV !== 'production';
  try {
    if (process.env.NODE_ENV === 'production' && !process.env.APP_URL) return false;
    const expected = process.env.APP_URL ? new URL(process.env.APP_URL).origin : `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
    return new URL(origin).origin === expected;
  } catch { return false; }
}

async function readJson(req, maxBytes = 64_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request is too large.'), { status: 413, code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Please send valid JSON.'), { status: 400, code: 'INVALID_JSON' }); }
}

async function readText(req, maxBytes = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('CSV file is too large. The limit is 1 MB.'), { status: 413, code: 'CSV_TOO_LARGE' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
}

function parseProspectCsv(text) {
  if (typeof text !== 'string' || !text.trim()) throw Object.assign(new Error('Choose a CSV file with a header row.'), { status: 400, code: 'CSV_EMPTY' });
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === ',') { row.push(cell.trim()); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some(value => value !== '')) rows.push(row);
      row = [];
      if (rows.length > 501) break;
    } else cell += char;
  }
  if (quoted) throw Object.assign(new Error('The CSV has a quote that was never closed.'), { status: 400, code: 'CSV_INVALID' });
  if (cell.length || row.length) { row.push(cell.trim()); if (row.some(value => value !== '')) rows.push(row); }
  if (!rows.length) throw Object.assign(new Error('Choose a CSV file with a header row.'), { status: 400, code: 'CSV_EMPTY' });
  if (rows.length > 501) throw Object.assign(new Error('CSV imports are limited to 500 business rows at a time.'), { status: 400, code: 'CSV_ROW_LIMIT' });
  const header = rows.shift().map(value => value.toLowerCase().replace(/[\s-]+/g, '_'));
  const nameIndex = header.findIndex(value => ['business_name', 'name', 'business'].includes(value));
  if (nameIndex < 0) throw Object.assign(new Error('Add a Business Name column to your CSV.'), { status: 400, code: 'CSV_HEADER_REQUIRED' });
  const index = name => header.findIndex(value => value === name);
  return rows.map((values, line) => ({
    line: line + 2,
    business_name: values[nameIndex] || '',
    website: values[index('website')] || values[index('url')] || '',
    category: values[index('category')] || values[index('business_category')] || '',
    target_service: values[index('target_service')] || values[index('service')] || '',
    target_market: values[index('target_market')] || '',
    notes: values[index('notes')] || '',
    next_action: values[index('next_action')] || '',
  }));
}

function requireText(value, label, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw Object.assign(new Error(`${label} is required and must be under ${max} characters.`), { status: 400, code: 'INVALID_INPUT' });
  }
  return value.trim();
}

function optionalText(value, max = 2000) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) throw Object.assign(new Error('One of the text fields is too long.'), { status: 400, code: 'INVALID_INPUT' });
  return value.trim();
}

function validWebsite(value) {
  const text = optionalText(value, 500);
  if (!text) return null;
  let url;
  try { url = new URL(text); } catch { throw Object.assign(new Error('Enter a full website address, such as https://example.com.'), { status: 400, code: 'INVALID_URL' }); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Object.assign(new Error('Use a public http or https website address.'), { status: 400, code: 'INVALID_URL' });
  return url.toString();
}

function databaseConfigured() { return Boolean(SUPABASE_URL && SUPABASE_KEY); }

async function dbRequest(tableOrRpc, { method = 'GET', query = '', body, prefer } = {}) {
  if (!databaseConfigured()) throw Object.assign(new Error('Add SUPABASE_URL and SUPABASE_SECRET_KEY (or the legacy SUPABASE_SERVICE_ROLE_KEY) to connect the database.'), { status: 503, code: 'DATABASE_NOT_CONFIGURED' });
  const url = `${SUPABASE_URL}/rest/v1/${tableOrRpc}${query ? `?${query}` : ''}`;
  const headers = { apikey: SUPABASE_KEY, Accept: 'application/json' };
  // New sb_secret keys belong in apikey; legacy JWT service_role keys also work as a bearer token.
  if (!SUPABASE_KEY.startsWith('sb_secret_')) headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
  const text = await response.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (!response.ok) {
    const detail = typeof data?.message === 'string' ? data.message : '';
    if (tableOrRpc === 'rpc/take_user_youtube_api_slot' && (data?.code === 'PGRST202' || /could not find the function .*take_user_youtube_api_slot.*schema cache/i.test(detail))) {
      throw Object.assign(new Error('Supabase is missing the YouTube quota function. Apply migrations/003_youtube_quota_accounting.sql in the Supabase SQL Editor, then retry the search.'), { status: 503, code: 'QUOTA_MIGRATION_REQUIRED' });
    }
    if (['rpc/take_ai_usage_slot', 'rpc/record_ai_usage_metrics'].includes(tableOrRpc) && (data?.code === 'PGRST202' || /could not find the function .*ai_usage.*schema cache/i.test(detail))) {
      throw Object.assign(new Error('Supabase is missing the AI usage migration. Apply migrations/008_ai_usage_limits.sql, then retry.'), { status: 503, code: 'AI_USAGE_MIGRATION_REQUIRED' });
    }
    const err = new Error(detail || `Database request failed (${response.status}).`);
    err.code = detail.includes('API_RATE_LIMITED') ? 'API_RATE_LIMITED' : detail.includes('AI_GLOBAL_DAILY_LIMIT') ? 'AI_GLOBAL_DAILY_LIMIT' : detail.includes('AI_CATEGORY_DAILY_LIMIT') ? 'AI_CATEGORY_DAILY_LIMIT' : detail.includes('AI_USER_DAILY_LIMIT') ? 'AI_USER_DAILY_LIMIT' : detail.includes('DAILY_YOUTUBE_QUOTA_LIMIT') ? 'DAILY_YOUTUBE_QUOTA_LIMIT' : detail.includes('USER_DAILY_YOUTUBE_API_LIMIT') ? 'USER_DAILY_YOUTUBE_API_LIMIT' : detail.includes('DAILY_SEARCH_LIMIT') ? 'DAILY_SEARCH_LIMIT' : detail.includes('USER_DAILY_SEARCH_LIMIT') ? 'USER_DAILY_SEARCH_LIMIT' : detail.includes('USER_DAILY_ANALYSIS_LIMIT') ? 'USER_DAILY_ANALYSIS_LIMIT' : 'DATABASE_ERROR';
    err.status = ['API_RATE_LIMITED','AI_GLOBAL_DAILY_LIMIT','AI_CATEGORY_DAILY_LIMIT','AI_USER_DAILY_LIMIT','DAILY_YOUTUBE_QUOTA_LIMIT','USER_DAILY_YOUTUBE_API_LIMIT','DAILY_SEARCH_LIMIT','USER_DAILY_SEARCH_LIMIT','USER_DAILY_ANALYSIS_LIMIT'].includes(err.code) ? 429 : response.status >= 500 ? 503 : 400;
    throw err;
  }
  return data;
}

function cookieValue(req, name) {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const rawCookie of cookies) {
    const cookie = rawCookie.trim();
    const split = cookie.indexOf('=');
    if (split < 0 || cookie.slice(0, split) !== name) continue;
    try { return decodeURIComponent(cookie.slice(split + 1)); } catch { return null; }
  }
  return null;
}

function sessionCookies(tokens, clear = false) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const attributes = `; HttpOnly; SameSite=Lax; Path=/${secure}`;
  if (clear) return [`leadsense_at=; Max-Age=0${attributes}`, `leadsense_rt=; Max-Age=0${attributes}`];
  const accessAge = Math.max(60, Math.min(86_400, Number(tokens.expires_in) || 3600));
  return [
    `leadsense_at=${encodeURIComponent(tokens.access_token)}; Max-Age=${accessAge}${attributes}`,
    `leadsense_rt=${encodeURIComponent(tokens.refresh_token)}; Max-Age=2592000${attributes}`,
  ];
}

async function supabaseAuth(pathname, { method = 'GET', body, accessToken } = {}, fetchImpl = fetch) {
  if (!SUPABASE_URL || !SUPABASE_AUTH_KEY) throw Object.assign(new Error('Sign-in is not configured. Add your Supabase project URL and API key to the server settings.'), { status: 503, code: 'AUTH_NOT_CONFIGURED' });
  const headers = { apikey: SUPABASE_AUTH_KEY, Accept: 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetchImpl(`${SUPABASE_URL}/auth/v1${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
  } catch (cause) {
    const kind = cause?.name === 'AbortError' || cause?.name === 'TimeoutError' ? 'timeout' : cause?.name === 'TypeError' ? 'network' : 'request';
    console.error('[auth] Supabase request failed', { endpoint: pathname.split('?')[0], kind });
    throw Object.assign(new Error('Sign-in is temporarily unavailable. Check the Supabase project URL and server API key, then try again.'), { status: 503, code: 'AUTH_PROVIDER_UNAVAILABLE' });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const upstreamCode = String(data?.error_code || data?.code || '').toLowerCase();
    const providerMessage = String(data?.msg || data?.message || data?.error_description || '').toLowerCase();
    const invalidApiKey = response.status === 401 && (upstreamCode.includes('api_key') || providerMessage.includes('api key'));
    const invalidCredentials = upstreamCode === 'invalid_credentials' || upstreamCode === 'invalid_grant' || providerMessage.includes('invalid login credentials');
    const tooManyRequests = response.status === 429;
    const status = invalidApiKey || response.status >= 500 ? 503 : tooManyRequests ? 429 : invalidCredentials ? 401 : response.status;
    const code = invalidApiKey ? 'AUTH_CONFIGURATION_INVALID' : response.status >= 500 ? 'AUTH_PROVIDER_UNAVAILABLE' : tooManyRequests ? 'AUTH_RATE_LIMITED' : invalidCredentials ? 'AUTH_INVALID_CREDENTIALS' : 'AUTH_PROVIDER_ERROR';
    const message = invalidApiKey
      ? 'Sign-in is not configured correctly. The site administrator should check the Supabase project URL and API key.'
      : response.status >= 500
        ? 'Sign-in is temporarily unavailable. Please try again shortly.'
        : tooManyRequests
          ? 'Too many sign-in attempts. Wait a moment and try again.'
          : invalidCredentials
            ? 'Email or password is incorrect.'
            : response.status === 400 || response.status === 422
              ? (data?.msg || data?.message || data?.error_description || 'Check the information and try again.')
              : 'Supabase could not complete this request. Please try again.';
    console.error('[auth] Supabase rejected request', { endpoint: pathname.split('?')[0], upstreamStatus: response.status, upstreamCode: /^[a-z0-9_.-]{1,80}$/i.test(upstreamCode) ? upstreamCode : 'unknown', code });
    throw Object.assign(new Error(message), { status, code });
  }
  return data;
}

async function currentUser(req, res) {
  let accessToken = cookieValue(req, 'leadsense_at');
  const refreshToken = cookieValue(req, 'leadsense_rt');
  if (!accessToken && !refreshToken) return null;
  const refreshSession = async () => {
    try {
      const tokens = await supabaseAuth('/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } });
      res.setHeader('Set-Cookie', sessionCookies(tokens));
      return tokens.user;
    } catch (refreshError) {
      // An expired refresh token means the session ended. Provider/network
      // failures stay errors so they cannot masquerade as a signed-out user.
      if (![400, 401].includes(Number(refreshError.status))) throw refreshError;
      res.setHeader('Set-Cookie', sessionCookies(null, true));
      return null;
    }
  };
  let authUser;
  if (!accessToken) {
    // Access cookies expire sooner than refresh cookies. Resume from the
    // refresh cookie instead of sending a returning user back to login.
    authUser = await refreshSession();
    if (!authUser) return null;
  } else {
    try { authUser = await supabaseAuth('/user', { accessToken }); }
    catch (error) {
      // Only refresh a confirmed expired/invalid access token. A temporary
      // Supabase/network error must not start an /app ↔ /login loop.
      if (error.status !== 401) throw error;
      if (!refreshToken) return null;
      authUser = await refreshSession();
      if (!authUser) return null;
    }
  }
  const rows = await dbRequest('app_users', { query: new URLSearchParams({ select: 'id,email,role,status,plan,search_limit_override,created_at', id: `eq.${authUser.id}`, limit: '1' }).toString() });
  const profile = rows?.[0];
  if (!profile || profile.status !== 'active') return null;
  return { id: profile.id, email: profile.email || authUser.email || '', role: profile.role, plan: profile.plan, search_limit_override: profile.search_limit_override, created_at: profile.created_at };
}

async function websignalRequest(pathname, userId, { method = 'GET', body } = {}) {
  if (!WEBSIGNAL_SERVICE_URL || !WEBSIGNAL_INTERNAL_TOKEN) {
    throw Object.assign(new Error('The WebSignal service URL and shared token must be configured on the server.'), { status: 503, code: 'WEBSIGNAL_NOT_CONFIGURED' });
  }
  if (!isValidWebSignalServiceUrl(WEBSIGNAL_SERVICE_URL)) {
    throw Object.assign(new Error('The WebSignal service URL must be a clean HTTPS URL in production.'), { status: 503, code: 'WEBSIGNAL_CONFIGURATION_INVALID' });
  }
  const keyedScan = method === 'POST' && pathname === '/api/scans' && !!body?.idempotency_key;
  const request = {
    method,
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${WEBSIGNAL_INTERNAL_TOKEN}`,
      'X-LeadSense-User-Id': userId,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      Accept: 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  };
  return readWebsignalResponse(() => fetch(`${WEBSIGNAL_SERVICE_URL}${pathname}`, request),
    method === 'GET' || keyedScan, request.signal);
}

// A sleeping service can return a gateway page before Python accepts traffic.
// Share one deadline and replay only reads or owner-scoped, keyed scan creation.
export async function readWebsignalResponse(sendRequest, replayable, signal,
  sleep = ms => waitForRetry(ms, undefined, { signal }).catch(() => {})) {
  const delays = [1000, 2500, 5000, 10000, 15000, 20000, 20000];
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let temporary = true;
    try {
      const response = await sendRequest();
      status = response.status;
      if (status === 204) return { status, data: null };
      temporary = [502, 503, 504].includes(status) || response.ok;
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { /* Never forward gateway HTML. */ }
      if (data && typeof data === 'object' && ![502, 503, 504].includes(status)) {
        return { status, data };
      }
    } catch {
      // A connection reset can occur during startup. Keep credentials out of logs.
    }
    console.warn('WebSignal upstream unavailable', { status, attempt: attempt + 1 });
    if (!temporary || !replayable || attempt >= delays.length || signal.aborted) {
      throw Object.assign(new Error(status === 429
        ? 'Too many website requests. Please try again later.'
        : 'Website Intelligence could not connect to the scanner. Check Recent scans before trying again.'),
        { status: status === 429 ? 429 : 503, code: 'WEBSIGNAL_UNAVAILABLE' });
    }
    await sleep(delays[attempt]);
    if (signal.aborted) throw Object.assign(new Error('The scanner took too long to respond. Check Recent scans before retrying.'), { status: 504, code: 'WEBSIGNAL_TIMEOUT' });
  }
}

function internalTokenMatches(req) {
  const expected = Buffer.from(WEBSIGNAL_INTERNAL_TOKEN);
  const supplied = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  return expected.length > 0 && expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

async function adminAudit(adminId, action, targetId = null, details = {}) {
  await dbRequest('admin_audit_logs', { method: 'POST', body: { admin_user_id: adminId, action, target_user_id: targetId, details }, prefer: 'return=minimal' });
}

async function requireAdmin(req, res) {
  const user = await currentUser(req, res);
  if (!user) { safeError(res, 401, 'AUTH_REQUIRED', 'Sign in with an active account to continue.'); return null; }
  if (user.role !== 'admin') { safeError(res, 403, 'ADMIN_REQUIRED', 'This area is only available to an administrator.'); return null; }
  return user;
}

async function dbCount(table, filter = '') {
  const headers = { apikey: SUPABASE_KEY, Prefer: 'count=exact', Range: '0-0' };
  if (!SUPABASE_KEY.startsWith('sb_secret_')) headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${filter ? `${filter}&` : ''}select=id`, { method: 'HEAD', headers, signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw Object.assign(new Error(`Could not read ${table} totals.`), { status: 503, code: 'DATABASE_ERROR' });
  const match = response.headers.get('content-range')?.match(/\/(\d+)$/);
  return Number(match?.[1] || 0);
}

async function currentUsage() {
  if (!databaseConfigured()) return { calls: 0, limit: SEARCH_LIMIT, otherUnits: 0, otherUnitsLimit: OTHER_UNITS_LIMIT, source: 'unavailable' };
  const date = quotaDatePacific();
  const rows = await dbRequest('youtube_api_usage', { query: new URLSearchParams({ select: 'search_calls,other_units,channels_list_calls,videos_list_calls,playlists_list_calls,playlist_items_list_calls', usage_date: `eq.${date}`, limit: '1' }).toString() });
  const row = rows?.[0] || {};
  return { calls: Number(row.search_calls || 0), limit: SEARCH_LIMIT, otherUnits: Number(row.other_units || 0), otherUnitsLimit: OTHER_UNITS_LIMIT, methods: { 'channels.list': Number(row.channels_list_calls || 0), 'videos.list': Number(row.videos_list_calls || 0), 'playlists.list': Number(row.playlists_list_calls || 0), 'playlistItems.list': Number(row.playlist_items_list_calls || 0) }, resetTimeZone: 'America/Los_Angeles', source: 'this app only' };
}

async function currentUserYoutubeApiCalls(userId) {
  if (!databaseConfigured()) return null;
  const rows = await dbRequest('user_daily_usage', { query: new URLSearchParams({ select: 'youtube_api_calls', user_id: `eq.${userId}`, usage_date: `eq.${quotaDatePacific()}`, limit: '1' }).toString() });
  return Number(rows?.[0]?.youtube_api_calls || 0);
}

export function quotaDatePacific(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function reserveYouTubeCall(method, userId, usageState) {
  const searchMethod = method === 'search.list';
  if (databaseConfigured()) {
    const userCalls = await dbRequest('rpc/take_user_youtube_api_slot', { method: 'POST', body: { p_user_id: userId, p_daily_limit: USER_DAILY_API_CALL_LIMIT } });
    if (usageState) usageState.calls = Number(userCalls);
    const result = await dbRequest('rpc/take_youtube_api_slot', { method: 'POST', body: { p_method: method, p_search_limit: SEARCH_LIMIT, p_other_limit: OTHER_UNITS_LIMIT } });
    return { ...(typeof result === 'object' && result !== null ? result : { calls: Number(result) }), userCalls: Number(userCalls) };
  }
  const today = quotaDatePacific();
  if (today !== localSearchDate) { localSearchDate = today; localSearchCalls = 0; }
  if (searchMethod) {
    if (localSearchCalls >= SEARCH_LIMIT) throw Object.assign(new Error('This app has reached its daily YouTube search limit. Try again after midnight Pacific Time.'), { status: 429, code: 'DAILY_SEARCH_LIMIT' });
    localSearchCalls += 1;
    return { calls: localSearchCalls, limit: SEARCH_LIMIT, source: 'local development only' };
  }
  throw Object.assign(new Error('Persistent YouTube metadata quota tracking requires the database. Configure Supabase before inspecting creator details.'), { status: 503, code: 'QUOTA_DATABASE_REQUIRED' });
}

async function reserveSearchCall(userId, usageState) {
  const result = await reserveYouTubeCall('search.list', userId, usageState);
  return Number(result.calls);
}

async function reserveUserSearch(userId, limit = USER_DAILY_SEARCH_LIMIT) {
  const count = await dbRequest('rpc/take_user_search_slot', { method: 'POST', body: { p_user_id: userId, p_daily_limit: limit } });
  return Number(count);
}

async function reserveUserAnalysis(userId) {
  const count = await dbRequest('rpc/take_user_analysis_slot', { method: 'POST', body: { p_user_id: userId, p_daily_limit: USER_DAILY_ANALYSIS_LIMIT } });
  return Number(count);
}

async function reserveAiUsage(userId, category) {
  if (!['websignal', 'youtube_interpretation'].includes(category)) throw Object.assign(new Error('Unsupported AI usage category.'), { status: 400, code: 'AI_CATEGORY_INVALID' });
  if (databaseConfigured()) {
    return dbRequest('rpc/take_ai_usage_slot', { method: 'POST', body: {
      p_user_id: userId,
      p_category: category,
      p_global_limit: AI_GLOBAL_DAILY_REQUEST_LIMIT,
      p_global_category_limit: AI_GLOBAL_DAILY_CATEGORY_LIMIT,
      p_user_limit: AI_USER_DAILY_REQUEST_LIMIT,
      p_user_category_limit: AI_USER_DAILY_CATEGORY_LIMIT,
    } });
  }
  if (process.env.NODE_ENV === 'production') throw Object.assign(new Error('Shared AI usage limits are not configured.'), { status: 503, code: 'AI_USAGE_STORE_UNAVAILABLE' });
  const date = quotaDatePacific();
  const key = `${date}:${userId}:${category}`;
  const allKey = `${date}:${userId}:all`;
  const globalKey = `${date}:global`;
  const categoryKey = `${date}:category:${category}`;
  const value = { user: Number(localAiUsage.get(key) || 0), userAll: Number(localAiUsage.get(allKey) || 0), global: Number(localAiUsage.get(globalKey) || 0), globalCategory: Number(localAiUsage.get(categoryKey) || 0) };
  if (value.global >= AI_GLOBAL_DAILY_REQUEST_LIMIT) throw Object.assign(new Error('The shared daily AI request limit has been reached.'), { status: 429, code: 'AI_GLOBAL_DAILY_LIMIT' });
  if (value.globalCategory >= AI_GLOBAL_DAILY_CATEGORY_LIMIT) throw Object.assign(new Error('The daily AI limit for this feature has been reached.'), { status: 429, code: 'AI_CATEGORY_DAILY_LIMIT' });
  if (value.userAll >= AI_USER_DAILY_REQUEST_LIMIT || value.user >= AI_USER_DAILY_CATEGORY_LIMIT) throw Object.assign(new Error('Your daily AI request limit has been reached.'), { status: 429, code: 'AI_USER_DAILY_LIMIT' });
  localAiUsage.set(key, value.user + 1); localAiUsage.set(allKey, value.userAll + 1); localAiUsage.set(globalKey, value.global + 1); localAiUsage.set(categoryKey, value.globalCategory + 1);
  if (localAiUsage.size > 20_000) for (const entry of localAiUsage.keys()) if (!entry.startsWith(`${date}:`)) localAiUsage.delete(entry);
  return { user: value.user + 1, userLimit: AI_USER_DAILY_CATEGORY_LIMIT, userTotal: value.userAll + 1, global: value.global + 1, globalLimit: AI_GLOBAL_DAILY_REQUEST_LIMIT, category: value.globalCategory + 1, categoryLimit: AI_GLOBAL_DAILY_CATEGORY_LIMIT };
}

async function recordAiUsage(userId, category, usage, latencyMs) {
  if (!databaseConfigured()) return;
  const inputTokens = Number.isSafeInteger(usage?.inputTokens) && usage.inputTokens > 0 ? usage.inputTokens : 0;
  const outputTokens = Number.isSafeInteger(usage?.outputTokens) && usage.outputTokens > 0 ? usage.outputTokens : 0;
  await dbRequest('rpc/record_ai_usage_metrics', { method: 'POST', body: { p_user_id: userId, p_category: category, p_input_tokens: inputTokens, p_output_tokens: outputTokens, p_latency_ms: Math.max(0, Math.min(120_000, Math.round(Number(latencyMs) || 0))) } });
}

const googleGet = createYouTubeClient({ reserveCall: reserveYouTubeCall });

async function enrichLatestUploads(channels, userId, usageState) {
  const configuredLimit = Number(process.env.YOUTUBE_LATEST_UPLOAD_ENRICHMENT_LIMIT || 5);
  const limit = Number.isSafeInteger(configuredLimit) ? Math.max(0, Math.min(10, configuredLimit)) : 5;
  const selected = channels.slice(0, limit);
  const warnings = [];
  const retrievedAt = new Date().toISOString();
  for (const channel of selected) {
    const playlistId = channel.uploadsPlaylistId;
    if (!playlistId) {
      channel.latestUploadStatus = 'unavailable';
      continue;
    }
    try {
      const response = await googleGet('playlistItems', {
        key: YOUTUBE_KEY, part: 'snippet,contentDetails', playlistId, maxResults: 1,
        fields: 'items(contentDetails(videoId,videoPublishedAt),snippet(title,publishedAt,resourceId(videoId)))',
      }, userId, usageState);
      const video = response.items?.[0];
      const videoId = video?.contentDetails?.videoId || video?.snippet?.resourceId?.videoId;
      if (!videoId) {
        channel.latestUploadStatus = 'not_returned';
        continue;
      }
      channel.latestUpload = {
        videoId,
        title: typeof video.snippet?.title === 'string' ? video.snippet.title : null,
        publishedAt: video.contentDetails?.videoPublishedAt || video.snippet?.publishedAt || null,
        retrievedAt,
        source: 'playlistItems.list',
      };
      channel.latestUploadStatus = 'available';
    } catch (error) {
      channel.latestUploadStatus = 'unavailable';
      warnings.push(error.message || 'Latest upload details could not be retrieved.');
      // A rate/quota/deadline failure applies to the remaining shortlist too.
      if (['DAILY_YOUTUBE_QUOTA_LIMIT', 'USER_DAILY_YOUTUBE_API_LIMIT', 'YOUTUBE_QUOTA', 'YOUTUBE_SETUP', 'YOUTUBE_TIMEOUT'].includes(error.code)) {
        for (const remaining of selected.slice(selected.indexOf(channel) + 1)) remaining.latestUploadStatus = 'unavailable';
        break;
      }
    }
  }
  return { channels, warnings: [...new Set(warnings)] };
}

function describeRawFilterMisses(channel, options) {
  const reasons = [];
  const checks = [
    ['minViews', 'totalViews', value => `Below ${options.minViews} total views`],
    ['maxViews', 'totalViews', value => `Above ${options.maxViews} total views`],
    ['minVideoCount', 'videoCount', value => `Below ${options.minVideoCount} videos`],
    ['maxVideoCount', 'videoCount', value => `Above ${options.maxVideoCount} videos`],
  ];
  for (const [key, field, message] of checks) {
    if (options[key] == null) continue;
    const value = channel[field] == null ? null : Number(channel[field]);
    if (value == null || !Number.isFinite(value)) {
      if (!options.includeUnknownMetrics) reasons.push(`No public ${field === 'totalViews' ? 'view count' : 'video count'}`);
    } else if ((key.startsWith('min') && value < options[key]) || (key.startsWith('max') && value > options[key])) reasons.push(message(value));
  }
  const created = channel.publishedAt && Number.isFinite(Date.parse(channel.publishedAt)) ? channel.publishedAt.slice(0, 10) : null;
  if (options.createdAfter && created && created < options.createdAfter) reasons.push('Channel was created before your selected date');
  if (options.createdBefore && created && created > options.createdBefore) reasons.push('Channel was created after your selected date');
  if ((options.createdAfter || options.createdBefore) && !created && !options.includeUnknownMetrics) reasons.push('Channel creation date is unavailable');
  return reasons;
}

function discoveryQueries(body, query) {
  if (body.searchQueries == null) return [query];
  if (!Array.isArray(body.searchQueries) || body.searchQueries.length < 1 || body.searchQueries.length > 4 || body.searchQueries.some(item => typeof item !== 'string' || item.trim().length < 1 || item.trim().length > 120)) {
    throw Object.assign(new Error('Search variations must be a list of one to four short phrases.'), { status: 400, code: 'INVALID_SEARCH_VARIATIONS' });
  }
  const values = [...new Set([query, ...body.searchQueries].map(item => item.trim()).filter(Boolean))];
  if (values.length > 4) throw Object.assign(new Error('Use no more than four search phrases at a time.'), { status: 400, code: 'INVALID_SEARCH_VARIATIONS' });
  return values;
}

function discoverySearchCursor(raw, queryCount) {
  if (queryCount === 1) return null;
  if (raw == null) return { tokens: Array(queryCount).fill(null), exhausted: Array(queryCount).fill(false), nextIndex: 0 };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.tokens) || !Array.isArray(raw.exhausted) || raw.tokens.length !== queryCount || raw.exhausted.length !== queryCount || !Number.isSafeInteger(raw.nextIndex) || raw.nextIndex < 0 || raw.nextIndex >= queryCount || raw.tokens.some(token => token !== null && (typeof token !== 'string' || token.length > 300)) || raw.exhausted.some(value => typeof value !== 'boolean')) {
    throw Object.assign(new Error('Search continuation data is invalid. Start a new search.'), { status: 400, code: 'INVALID_SEARCH_CURSOR' });
  }
  return { tokens: [...raw.tokens], exhausted: [...raw.exhausted], nextIndex: raw.nextIndex };
}

function takeDiscoveryQueryPage(queries, cursor, singleToken) {
  if (!cursor) return { query: queries[0], token: singleToken, index: -1 };
  for (let offset = 0; offset < queries.length; offset += 1) {
    const index = (cursor.nextIndex + offset) % queries.length;
    if (!cursor.exhausted[index]) return { query: queries[index], token: cursor.tokens[index], index };
  }
  return null;
}

function finishDiscoveryQueryPage(cursor, page, nextToken) {
  if (!cursor || page.index < 0) return nextToken || null;
  cursor.tokens[page.index] = nextToken || null;
  cursor.exhausted[page.index] = !nextToken;
  cursor.nextIndex = (page.index + 1) % cursor.tokens.length;
  return cursor.exhausted.every(Boolean) ? null : 'multi-query';
}

async function youtubeSearch(body, userId) {
  if (!YOUTUBE_KEY) throw Object.assign(new Error('Live YouTube search is not set up yet. Add YOUTUBE_API_KEY on the server, then restart the app.'), { status: 503, code: 'YOUTUBE_NOT_CONFIGURED' });
  const query = requireText(body.query, 'Search phrase', 120);
  const pageSize = body.pageSize ?? body.maxResults ?? 50;
  const maxResults = Number(pageSize);
  if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 50) throw Object.assign(new Error('Page size must be a whole number from 1 to 50.'), { status: 400, code: 'INVALID_PAGE_SIZE' });
  const requestedCount = body.requestedCount == null ? 20 : Number(body.requestedCount);
  if (!Number.isSafeInteger(requestedCount) || requestedCount < 1 || requestedCount > 50) throw Object.assign(new Error('Choose from 1 to 50 channels per search.'), { status: 400, code: 'INVALID_REQUESTED_COUNT' });
  const discoveryMode = body.discoveryMode == null ? 'hybrid' : String(body.discoveryMode);
  if (!['channels', 'recent-videos', 'hybrid'].includes(discoveryMode)) throw Object.assign(new Error('Choose channel, recent-video, or hybrid discovery.'), { status: 400, code: 'INVALID_DISCOVERY_MODE' });
  const dateWindowDays = body.dateWindowDays == null ? 30 : Number(body.dateWindowDays);
  if (![30, 60].includes(dateWindowDays)) throw Object.assign(new Error('Choose a recent-video window of 30 or 60 days.'), { status: 400, code: 'INVALID_DATE_WINDOW' });
  const now = Date.now();
  let publishedAfter = new Date(now - dateWindowDays * 24 * 60 * 60 * 1000).toISOString();
  if (body.pageToken != null && body.publishedAfter != null) {
    const requestedPublishedAfter = typeof body.publishedAfter === 'string' ? Date.parse(body.publishedAfter) : NaN;
    const oldestAllowed = now - (dateWindowDays + 1) * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(requestedPublishedAfter) || requestedPublishedAfter > now || requestedPublishedAfter < oldestAllowed) {
      throw Object.assign(new Error('The recent-upload search window is no longer valid. Start a new search.'), { status: 400, code: 'INVALID_DATE_WINDOW' });
    }
    publishedAfter = new Date(requestedPublishedAfter).toISOString();
  }
  const targetMatches = requestedCount;
  // Each search.list page consumes one request from its separate quota bucket.
  // Keep each interaction bounded; the UI can ask for the next page explicitly.
  const maxSearchPages = Math.max(1, Math.min(5, Number(process.env.YOUTUBE_MAX_CANDIDATE_PAGES) || 5));
  const { min: minSubscribers, max: maxSubscribers } = normalizeSubscriberRange(body.minSubscribers, body.maxSubscribers);
  const rawOptions = normalizeDiscoveryOptions(body);
  const searchQueries = discoveryQueries(body, query);
  const searchCursor = discoverySearchCursor(body.searchCursor, searchQueries.length);
  const regionCode = optionalText(body.regionCode, 2)?.toUpperCase();
  if (regionCode && !/^[A-Z]{2}$/.test(regionCode)) throw Object.assign(new Error('Choose a valid two-letter country code.'), { status: 400, code: 'INVALID_REGION' });
  const relevanceLanguage = optionalText(body.language, 2)?.toLowerCase();
  if (relevanceLanguage && !/^[a-z]{2}$/.test(relevanceLanguage)) throw Object.assign(new Error('Choose a valid two-letter language code.'), { status: 400, code: 'INVALID_LANGUAGE' });
  let pageToken = searchCursor ? (body.pageToken === 'multi-query' ? 'multi-query' : null) : optionalText(body.pageToken, 300);
  if (body.declaredCountries != null && !Array.isArray(body.declaredCountries)) throw Object.assign(new Error('Creator-country filters must be a list of two-letter country codes.'), { status: 400, code: 'INVALID_COUNTRY_FILTER' });
  const declaredCountries = [...new Set((body.declaredCountries || []).slice(0, 20).map(code => typeof code === 'string' ? code.toUpperCase() : code))];
  if (declaredCountries.some(code => typeof code !== 'string' || !/^[A-Z]{2}$/.test(code))) throw Object.assign(new Error('Use two-letter country codes for creator-country filters.'), { status: 400, code: 'INVALID_COUNTRY_FILTER' });
  const includeUnknown = body.includeUnknown !== false;
  const unknownCountryOnly = body.unknownCountryOnly === true;
  const excludeIndia = body.excludeIndia === true;
  const excludedIds = new Set(Array.isArray(body.excludeChannelIds) ? body.excludeChannelIds.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 100).slice(0, 250) : []);
  const foundById = new Map();
  const candidatesById = new Map();
  const userApiUsage = { calls: 0, deadlineAt: Date.now() + YOUTUBE_OPERATION_TIMEOUT_MS };
  let lastApiUsage = { calls: 0, limit: SEARCH_LIMIT, source: 'unavailable' };
  let pagesChecked = 0;
  let searchWarning = null;
  let interrupted = false;

  while (discoveryMode !== 'recent-videos' && pagesChecked < maxSearchPages) {
    let pageUsage;
    try {
      pageUsage = await reserveSearchCall(userId, userApiUsage);
    } catch (error) {
      if (!candidatesById.size && !foundById.size) throw error;
      interrupted = true;
      searchWarning = 'The app search limit was reached before the requested number of exact matches was found.';
      break;
    }
    lastApiUsage = { calls: pageUsage, limit: SEARCH_LIMIT, source: 'this app only' };
    pagesChecked += 1;

    let search;
    const queryPage = takeDiscoveryQueryPage(searchQueries, searchCursor, pageToken);
    if (!queryPage) { pageToken = null; break; }
    try {
      search = await googleGet('search', {
        key: YOUTUBE_KEY, part: 'snippet', type: 'channel', q: queryPage.query, maxResults,
        regionCode, relevanceLanguage, pageToken: queryPage.token,
        fields: 'nextPageToken,items(id(channelId),snippet(title,description,channelId))',
    }, userId, userApiUsage);
    } catch (error) {
      if (!foundById.size && !candidatesById.size) throw error;
      interrupted = true;
      searchWarning = error.message || 'YouTube stopped returning more results.';
      break;
    }
    const nextPageToken = search.nextPageToken || null;
    const ids = dedupeChannelsById((search.items || []).map(item => ({ channelId: item.id?.channelId || item.snippet?.channelId })).filter(item => item.channelId)).map(item => item.channelId).filter(id => !candidatesById.has(id) && !excludedIds.has(id));
    let items = [];
    if (ids.length) {
      let details;
      try {
        details = await googleGet('channels', {
          key: YOUTUBE_KEY, part: 'snippet,statistics,contentDetails,topicDetails', id: ids.join(','),
          fields: 'items(id,snippet(title,description,customUrl,country,publishedAt,thumbnails(default,medium,high)),statistics(subscriberCount,viewCount,videoCount),contentDetails(relatedPlaylists(uploads)),topicDetails(topicCategories))',
        }, userId, userApiUsage);
      } catch (error) {
        if (!candidatesById.size && !foundById.size) throw error;
        interrupted = true;
        searchWarning = error.message || 'YouTube could not load more channel details.';
        break;
      }
      const detailsById = new Map((details.items || []).map(channel => [channel.id, channel]));
      items = ids.map(id => mapChannel(detailsById.get(id))).filter(Boolean);
    }
    for (const item of items) candidatesById.set(item.channelId, item);
    const countryFiltered = filterByDeclaredCountry(items.filter(item => !(excludeIndia && item.countryCode === 'IN')), declaredCountries, includeUnknown, unknownCountryOnly);
    const subscriberFiltered = filterByPublicSubscribers(countryFiltered, { min: minSubscribers, max: maxSubscribers }, body.includeUnknownSubscribers !== false);
    for (const item of filterChannelsByRawFields(subscriberFiltered, rawOptions)) foundById.set(item.channelId, item);

    pageToken = finishDiscoveryQueryPage(searchCursor, queryPage, nextPageToken);
    if (foundById.size >= targetMatches || !pageToken) break;
  }

  // Recent-video mode is an intentional discovery path, not a one-off fallback:
  // each page is date-sorted and every channel is deduplicated before enrichment.
  if (discoveryMode === 'recent-videos') {
    if (!searchCursor) pageToken = optionalText(body.pageToken, 300);
    while (pagesChecked < maxSearchPages) {
      let pageUsage;
      try { pageUsage = await reserveSearchCall(userId, userApiUsage); }
      catch (error) {
        if (!candidatesById.size && !foundById.size) throw error;
        interrupted = true;
        searchWarning = 'The app search limit was reached before the requested number of exact matches was found.';
        break;
      }
      lastApiUsage = { calls: pageUsage, limit: SEARCH_LIMIT, source: 'this app only' };
      pagesChecked += 1;
      let search;
      const queryPage = takeDiscoveryQueryPage(searchQueries, searchCursor, pageToken);
      if (!queryPage) { pageToken = null; break; }
      try {
        search = await googleGet('search', {
          key: YOUTUBE_KEY, part: 'snippet', type: 'video', order: 'date', publishedAfter,
          q: queryPage.query, maxResults, regionCode, relevanceLanguage, pageToken: queryPage.token,
          fields: 'nextPageToken,items(id(videoId),snippet(title,description,channelId,publishedAt))',
        }, userId, userApiUsage);
      } catch (error) {
        if (!foundById.size && !candidatesById.size) throw error;
        interrupted = true;
        searchWarning = error.message || 'YouTube stopped returning more recent videos.';
        break;
      }
      const nextPageToken = search.nextPageToken || null;
      const ids = dedupeChannelsById((search.items || []).map(item => ({ channelId: item.snippet?.channelId })).filter(item => item.channelId))
        .map(item => item.channelId).filter(id => !candidatesById.has(id) && !excludedIds.has(id));
      if (ids.length) {
        let details;
        try {
          details = await googleGet('channels', {
            key: YOUTUBE_KEY, part: 'snippet,statistics,contentDetails,topicDetails', id: ids.join(','),
            fields: 'items(id,snippet(title,description,customUrl,country,publishedAt,thumbnails(default,medium,high)),statistics(subscriberCount,viewCount,videoCount),contentDetails(relatedPlaylists(uploads)),topicDetails(topicCategories))',
          }, userId, userApiUsage);
        } catch (error) {
          if (!foundById.size && !candidatesById.size) throw error;
          interrupted = true;
          searchWarning = error.message || 'YouTube could not load more channel details.';
          break;
        }
        const detailsById = new Map((details.items || []).map(channel => [channel.id, channel]));
        const videoCandidates = ids.map(id => mapChannel(detailsById.get(id))).filter(Boolean);
        for (const item of videoCandidates) candidatesById.set(item.channelId, item);
        const countryFiltered = filterByDeclaredCountry(videoCandidates.filter(item => !(excludeIndia && item.countryCode === 'IN')), declaredCountries, includeUnknown, unknownCountryOnly);
        for (const item of filterChannelsByRawFields(filterByPublicSubscribers(countryFiltered, { min: minSubscribers, max: maxSubscribers }, body.includeUnknownSubscribers !== false), rawOptions)) foundById.set(item.channelId, item);
      }
      pageToken = finishDiscoveryQueryPage(searchCursor, queryPage, nextPageToken);
      if (foundById.size >= targetMatches || !pageToken) break;
    }
  }

  // If the channel index itself returned fewer than five candidates, try one
  // official video search page and use its channel IDs as discovery leads.
  // This costs one extra search.list call only in the low-candidate case.
  if (discoveryMode === 'hybrid' && foundById.size < targetMatches && pagesChecked < maxSearchPages && (!searchCursor || !searchCursor.exhausted.every(Boolean))) {
    try {
      const pageUsage = await reserveSearchCall(userId, userApiUsage);
      lastApiUsage = { calls: pageUsage, limit: SEARCH_LIMIT, source: 'this app only' };
      pagesChecked += 1;
      const queryPage = takeDiscoveryQueryPage(searchQueries, searchCursor, pageToken);
      if (!queryPage) throw Object.assign(new Error('YouTube has no remaining search pages.'), { status: 429, code: 'YOUTUBE_QUOTA' });
      const videoSearch = await googleGet('search', {
        key: YOUTUBE_KEY, part: 'snippet', type: 'video', order: 'date', publishedAfter, q: queryPage.query, maxResults,
        regionCode, relevanceLanguage,
        pageToken: queryPage.token, fields: 'nextPageToken,items(snippet(channelId,publishedAt))',
      }, userId, userApiUsage);
      pageToken = finishDiscoveryQueryPage(searchCursor, queryPage, videoSearch.nextPageToken || null);
      const videoChannelIds = dedupeChannelsById((videoSearch.items || []).map(item => ({ channelId: item.snippet?.channelId })).filter(item => item.channelId)).map(item => item.channelId)
        .filter(id => !candidatesById.has(id) && !excludedIds.has(id));
      if (videoChannelIds.length) {
        const details = await googleGet('channels', {
          key: YOUTUBE_KEY, part: 'snippet,statistics,contentDetails,topicDetails', id: videoChannelIds.join(','),
          fields: 'items(id,snippet(title,description,customUrl,country,publishedAt,thumbnails(default,medium,high)),statistics(subscriberCount,viewCount,videoCount),contentDetails(relatedPlaylists(uploads)),topicDetails(topicCategories))',
        }, userId, userApiUsage);
        const detailsById = new Map((details.items || []).map(channel => [channel.id, channel]));
        const videoCandidates = videoChannelIds.map(id => mapChannel(detailsById.get(id))).filter(Boolean);
        for (const item of videoCandidates) candidatesById.set(item.channelId, item);
        const countryFiltered = filterByDeclaredCountry(videoCandidates.filter(item => !(excludeIndia && item.countryCode === 'IN')), declaredCountries, includeUnknown, unknownCountryOnly);
        for (const item of filterChannelsByRawFields(filterByPublicSubscribers(countryFiltered, { min: minSubscribers, max: maxSubscribers }, body.includeUnknownSubscribers !== false), rawOptions)) foundById.set(item.channelId, item);
      }
    } catch (error) {
      if (!candidatesById.size && !foundById.size) throw error;
      interrupted = true;
      searchWarning = candidatesById.size
        ? `YouTube returned only ${candidatesById.size} channel candidates. The broader search could not finish: ${error.message || 'try again later.'}`
        : `YouTube did not return channel candidates, and the broader search could not finish: ${error.message || 'try again later.'}`;
    }
  } else if (candidatesById.size < targetMatches && pagesChecked >= maxSearchPages && !searchWarning) {
    interrupted = true;
    searchWarning = `The ${maxSearchPages}-page candidate limit was reached before the requested number of exact matches was found.`;
  }

  const hasMore = searchCursor ? !searchCursor.exhausted.every(Boolean) : Boolean(pageToken);
  if (!searchWarning && foundById.size < targetMatches && hasMore && pagesChecked >= maxSearchPages) {
    interrupted = true;
    searchWarning = `Found ${foundById.size} matching channel${foundById.size === 1 ? '' : 's'} after checking ${pagesChecked * maxResults} candidates. Use Load more to continue.`;
  } else if (!searchWarning && foundById.size < targetMatches && !hasMore) {
    searchWarning = `YouTube had no more results for these filters. Found ${foundById.size} matching channel${foundById.size === 1 ? '' : 's'}; try a broader search to find more.`;
  }

  const exactIds = new Set(foundById.keys());
  const latestUploadResult = await enrichLatestUploads([...foundById.values()], userId, userApiUsage);
  const exactItems = sortChannelsByRawField(filterChannelsByLatestUpload(latestUploadResult.channels, rawOptions), rawOptions);
  const relatedItems = foundById.size >= targetMatches ? [] : [...candidatesById.values()]
    .filter(item => !exactIds.has(item.channelId))
    .map(item => ({ ...item, relatedReasons: describeFilterMisses(item, {
      countryCodes: declaredCountries, includeUnknown, unknownOnly: unknownCountryOnly, excludeIndia,
      min: minSubscribers, max: maxSubscribers, includeUnknownSubscribers: body.includeUnknownSubscribers !== false,
    }).concat(describeRawFilterMisses(item, rawOptions)) }))
    .filter(item => item.relatedReasons.length > 0);
  const sortedRelatedItems = sortChannelsByRawField(relatedItems, rawOptions);

  return {
    items: exactItems,
    enrichmentWarnings: latestUploadResult.warnings,
    relatedItems: sortedRelatedItems,
    nextPageToken: hasMore ? (searchCursor ? 'multi-query' : pageToken) : null,
    searchCursor: searchCursor ? { tokens: searchCursor.tokens, exhausted: searchCursor.exhausted, nextIndex: searchCursor.nextIndex } : null,
    searchPages: pagesChecked,
    requestedCount,
    publishedAfter,
    exactMatchCount: exactItems.length,
    candidateCount: candidatesById.size,
    inspectedCount: candidatesById.size,
    inspectedChannelIds: [...candidatesById.keys()],
    excludedCount: candidatesById.size - foundById.size,
    complete: foundById.size >= requestedCount || (!pageToken && !interrupted),
    isPartial: interrupted,
    hasMore,
    targetMatches,
    searchWarning,
    filtersApplied: { query, searchQueries, minSubscribers, maxSubscribers, declaredCountries, unknownCountryOnly, excludeIndia, discoveryMode, dateWindowDays, ...rawOptions },
    filterSummary: { regionCode: regionCode || null, declaredCountries, includeUnknownCountry: includeUnknown, unknownCountryOnly, minSubscribers, maxSubscribers, includeUnknownSubscribers: body.includeUnknownSubscribers !== false, requestedCount, pageSize: maxResults, discoveryMode, dateWindowDays, ...rawOptions },
    usage: lastApiUsage,
    userApiUsage: { ...userApiUsage, limit: USER_DAILY_API_CALL_LIMIT },
  };
}

function parseYouTubeImportInput(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value || value.length > 500) throw Object.assign(new Error('Enter a YouTube channel URL, handle, or channel ID.'), { code: 'INVALID_CHANNEL_INPUT' });
  if (/^UC[a-zA-Z0-9_-]{22}$/.test(value)) return { kind: 'id', value };
  if (value.startsWith('@')) {
    if (!/^@[\p{L}\p{N}._-]{3,30}$/u.test(value)) throw Object.assign(new Error('That YouTube handle does not look valid.'), { code: 'INVALID_CHANNEL_INPUT' });
    return { kind: 'handle', value };
  }
  let url;
  try { url = new URL(value); } catch { throw Object.assign(new Error('Use a full YouTube channel URL, @handle, or channel ID.'), { code: 'INVALID_CHANNEL_INPUT' }); }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!['youtube.com', 'm.youtube.com'].includes(host) || url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw Object.assign(new Error('Only secure youtube.com channel links are supported.'), { code: 'INVALID_CHANNEL_INPUT' });
  }
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { throw Object.assign(new Error('That YouTube channel URL is malformed.'), { code: 'INVALID_CHANNEL_INPUT' }); }
  const channel = path.match(/^\/channel\/(UC[a-zA-Z0-9_-]{22})\/?$/);
  if (channel) return { kind: 'id', value: channel[1] };
  const handle = path.match(/^\/@([\p{L}\p{N}._-]{3,30})\/?$/u);
  if (handle) return { kind: 'handle', value: `@${handle[1]}` };
  const username = path.match(/^\/user\/([A-Za-z0-9._-]{1,50})\/?$/);
  if (username) return { kind: 'username', value: username[1] };
  throw Object.assign(new Error('Supported channel links use /channel/ID, /@handle, or the legacy /user/name format.'), { code: 'INVALID_CHANNEL_INPUT' });
}

async function youtubeImportChannels(body, userId) {
  if (!YOUTUBE_KEY) throw Object.assign(new Error('Live YouTube search is not set up yet. Add YOUTUBE_API_KEY on the server, then restart the app.'), { status: 503, code: 'YOUTUBE_NOT_CONFIGURED' });
  if (!Array.isArray(body.inputs) || body.inputs.length < 1 || body.inputs.length > 50) throw Object.assign(new Error('Paste between 1 and 50 channel URLs, handles, or IDs.'), { status: 400, code: 'INVALID_IMPORT_INPUT' });
  const items = new Map();
  const issues = [];
  const unique = new Map();
  for (const input of body.inputs) {
    try {
      const ref = parseYouTubeImportInput(input);
      const normalizedValue = ref.kind === 'id' ? ref.value : ref.value.toLowerCase();
      const key = `${ref.kind}:${normalizedValue}`;
      if (unique.has(key)) issues.push({ input, status: 'duplicate', message: 'This channel was already included.' });
      else unique.set(key, { input, ...ref });
    } catch (error) { issues.push({ input: String(input ?? '').slice(0, 500), status: 'invalid', message: error.message }); }
  }
  const references = [...unique.values()];
  const userApiUsage = { calls: 0, deadlineAt: Date.now() + YOUTUBE_OPERATION_TIMEOUT_MS };
  const detailsParams = { key: YOUTUBE_KEY, part: 'snippet,statistics,contentDetails,topicDetails', fields: 'items(id,snippet(title,description,customUrl,country,publishedAt,thumbnails(default,medium,high)),statistics(subscriberCount,viewCount,videoCount),contentDetails(relatedPlaylists(uploads)),topicDetails(topicCategories))' };
  const isQuotaLimit = error => error.code === 'DAILY_YOUTUBE_QUOTA_LIMIT' || error.code === 'USER_DAILY_YOUTUBE_API_LIMIT';
  const isQuotaSetupError = error => ['QUOTA_MIGRATION_REQUIRED', 'QUOTA_DATABASE_REQUIRED', 'DATABASE_ERROR'].includes(error.code);
  const resolveError = (input, error) => issues.push({ input, status: isQuotaLimit(error) ? 'limit_reached' : 'unavailable', message: error.message || 'YouTube could not verify this channel.' });

  const idRefs = references.filter(ref => ref.kind === 'id');
  for (let offset = 0; offset < idRefs.length; offset += 50) {
    const batch = idRefs.slice(offset, offset + 50);
    try {
      const response = await googleGet('channels', { ...detailsParams, id: batch.map(ref => ref.value).join(',') }, userId, userApiUsage);
      const found = new Map((response.items || []).map(channel => [channel.id, mapChannel(channel)]));
      for (const ref of batch) {
        const item = found.get(ref.value);
        if (item) items.set(item.channelId, item);
        else issues.push({ input: ref.input, status: 'unavailable', message: 'YouTube did not return a public channel for this ID.' });
      }
    } catch (error) {
      if (isQuotaSetupError(error)) throw error;
      for (const ref of batch) resolveError(ref.input, error);
      if (isQuotaLimit(error) || Date.now() >= userApiUsage.deadlineAt) {
        for (const remaining of idRefs.slice(offset + batch.length)) issues.push({ input: remaining.input, status: 'limit_reached', message: 'The import stopped because the request limit or time limit was reached.' });
        break;
      }
    }
  }

  const resolvableRefs = references.filter(item => item.kind !== 'id');
  for (let index = 0; index < resolvableRefs.length; index++) {
    const ref = resolvableRefs[index];
    try {
      const response = await googleGet('channels', { ...detailsParams, [ref.kind === 'handle' ? 'forHandle' : 'forUsername']: ref.value }, userId, userApiUsage);
      const item = mapChannel(response.items?.[0]);
      if (item) items.set(item.channelId, item);
      else issues.push({ input: ref.input, status: 'unavailable', message: 'YouTube did not resolve this handle or legacy username to a public channel.' });
    } catch (error) {
      if (isQuotaSetupError(error)) throw error;
      resolveError(ref.input, error);
      if (isQuotaLimit(error) || Date.now() >= userApiUsage.deadlineAt) {
        for (const remaining of resolvableRefs.slice(index + 1)) issues.push({ input: remaining.input, status: 'limit_reached', message: 'The import stopped because the request limit or time limit was reached.' });
        break;
      }
    }
  }

  return { items: [...items.values()], issues, requestedCount: body.inputs.length, importedCount: items.size, complete: issues.length === 0, userApiUsage: { ...userApiUsage, limit: USER_DAILY_API_CALL_LIMIT } };
}

async function youtubeChannelInspection(body, userId) {
  if (!YOUTUBE_KEY) throw Object.assign(new Error('Live YouTube search is not set up yet. Add YOUTUBE_API_KEY on the server, then restart the app.'), { status: 503, code: 'YOUTUBE_NOT_CONFIGURED' });
  const channelId = requireText(body.channelId, 'Channel ID', 64);
  if (!/^UC[a-zA-Z0-9_-]{22}$/.test(channelId)) throw Object.assign(new Error('That YouTube channel ID is not valid. Open a live search result and try again.'), { status: 400, code: 'INVALID_CHANNEL_ID' });
  const userApiUsage = { calls: 0, deadlineAt: Date.now() + YOUTUBE_OPERATION_TIMEOUT_MS };
  const channelResponse = await googleGet('channels', { key: YOUTUBE_KEY, part: 'snippet,statistics,contentDetails,topicDetails', id: channelId, fields: 'items(id,snippet(title,description,customUrl,country,publishedAt,thumbnails(default,medium,high)),statistics(subscriberCount,viewCount,videoCount),contentDetails(relatedPlaylists(uploads)),topicDetails(topicCategories))' }, userId, userApiUsage);
  const channel = channelResponse.items?.[0];
  if (!channel) throw Object.assign(new Error('YouTube could not find that public channel.'), { status: 404, code: 'CHANNEL_NOT_FOUND' });
  const uploadsPlaylist = channel.contentDetails?.relatedPlaylists?.uploads;
  const channelRetrievedAt = new Date().toISOString();
  const baseChannel = mapChannel(channel, { retrievedAt: channelRetrievedAt });
  const channelProfile = attachProvenance(baseChannel, ['channelId','name','description','customUrl','countryCode','publishedAt','thumbnail','subscribers','totalViews','videoCount','topicCategories'], {
    retrievedAt: channelRetrievedAt, method: 'channels.list', sourceId: `channels.list:${channelId}`,
    labels: { publishedAt: 'Channel creation date' },
  });
  let playlists = [];
  let playlistWarning = null;
  try {
    const playlistResponse = await googleGet('playlists', { key: YOUTUBE_KEY, part: 'snippet,contentDetails,status', channelId, maxResults: 10, fields: 'items(id,snippet(title,description,publishedAt,thumbnails(default,medium,high)),contentDetails(itemCount),status(privacyStatus))' }, userId, userApiUsage);
    const playlistsRetrievedAt = new Date().toISOString();
    playlists = (playlistResponse.items || []).filter(item => item.status?.privacyStatus === 'public').map(item => attachProvenance({ playlistId: item.id, title: item.snippet?.title || 'Untitled playlist', description: item.snippet?.description || '', publishedAt: item.snippet?.publishedAt || null, itemCount: item.contentDetails?.itemCount ?? null, playlistUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(item.id)}` }, ['playlistId','title','description','publishedAt','itemCount'], {
      retrievedAt: playlistsRetrievedAt, method: 'playlists.list', sourceId: `playlists.list:${item.id}`, labels: { publishedAt: 'Playlist publication date' },
    }));
  } catch {
    // Playlist discovery is optional; don't break the existing recent-upload inspection.
    playlistWarning = 'YouTube could not load playlists this time.';
  }
  if (!uploadsPlaylist) return { channel: channelProfile, videos: [], playlists, playlistWarning, inspectedVideoCount: 0, sampleLimit: 10, fetchedAt: channelRetrievedAt, source: 'YouTube Data API', userApiUsage: { ...userApiUsage, limit: USER_DAILY_API_CALL_LIMIT } };
  const playlist = await googleGet('playlistItems', { key: YOUTUBE_KEY, part: 'snippet,contentDetails', playlistId: uploadsPlaylist, maxResults: 10, fields: 'items(contentDetails(videoId,videoPublishedAt),snippet(title,description,publishedAt,thumbnails(default,medium,high)))' }, userId, userApiUsage);
  const videoIds = [...new Set((playlist.items || []).map(item => item.contentDetails?.videoId).filter(Boolean))];
  const videoResponse = videoIds.length ? await googleGet('videos', { key: YOUTUBE_KEY, part: 'snippet,statistics,contentDetails,liveStreamingDetails', id: videoIds.join(','), fields: 'items(id,snippet(title,description,publishedAt,categoryId,thumbnails(default,medium,high),liveBroadcastContent),statistics(viewCount,likeCount,commentCount),contentDetails(duration),liveStreamingDetails(actualStartTime,actualEndTime,scheduledStartTime,concurrentViewers))' }, userId, userApiUsage) : { items: [] };
  const videosRetrievedAt = new Date().toISOString();
  const videosById = new Map((videoResponse.items || []).map(video => [video.id, video]));
  const videos = videoIds.map(id => videosById.get(id)).filter(Boolean).map(video => attachProvenance({
    videoId: video.id,
    title: video.snippet?.title || 'Untitled video',
    description: video.snippet?.description || '',
    publishedAt: video.snippet?.publishedAt || null,
    thumbnail: video.snippet?.thumbnails?.medium?.url || video.snippet?.thumbnails?.default?.url || null,
    views: video.statistics?.viewCount ?? null,
    likes: video.statistics?.likeCount ?? null,
    comments: video.statistics?.commentCount ?? null,
    duration: video.contentDetails?.duration || null,
    categoryId: video.snippet?.categoryId || null,
    liveBroadcastContent: video.snippet?.liveBroadcastContent || 'none',
    liveStreamingDetails: video.liveStreamingDetails || null,
    shortDurationCandidate: isShortDurationCandidate(video.contentDetails?.duration),
    videoUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`,
  }, ['videoId','title','description','publishedAt','thumbnail','views','likes','comments','duration','categoryId','liveBroadcastContent'], {
    retrievedAt: videosRetrievedAt, method: 'videos.list', sourceId: `videos.list:${video.id}`,
    labels: { publishedAt: 'Video publication date' },
  }));
  return {
    channel: channelProfile,
    videos,
    playlists,
    playlistWarning,
    inspectedVideoCount: videos.length,
    sampleLimit: 10,
    fetchedAt: videosRetrievedAt,
    source: 'YouTube Data API',
    userApiUsage: { ...userApiUsage, limit: USER_DAILY_API_CALL_LIMIT },
  };
}

function scoreEvidence(evidence) {
  const weights = { service_relevance: 25, verified_gaps: 25, buying_intent: 20, operational_readiness: 15, contact_route: 10, freshness: 5 };
  const groups = Object.fromEntries(Object.keys(weights).map(key => [key, []]));
  for (const item of evidence) if (item.verified && groups[item.dimension]) groups[item.dimension].push(item);
  let observedWeight = 0;
  let earnedPoints = 0;
  const breakdown = {};
  for (const [dimension, weight] of Object.entries(weights)) {
    if (!groups[dimension].length) { breakdown[dimension] = null; continue; }
    const strength = groups[dimension].reduce((sum, item) => sum + Number(item.strength), 0) / groups[dimension].length;
    observedWeight += weight;
    const points = Math.round(strength * weight * 10) / 10;
    earnedPoints += points;
    breakdown[dimension] = { points, weight };
  }
  const coverage = Math.round(observedWeight);
  if (coverage < 60) return { status: 'insufficient_evidence', score: null, coverage, confidence: 'low', breakdown };
  const score = Math.round((earnedPoints / observedWeight) * 100);
  const verified = evidence.filter(item => item.verified);
  const confidence = coverage >= 80 && verified.length >= 4 && verified.every(item => item.confidence === 'high') ? 'high' : coverage >= 60 ? 'medium' : 'low';
  return { status: 'scored', score, coverage, confidence, breakdown };
}

const CREATOR_EVIDENCE_TYPES = new Set(['public_request','creator_statement','hiring_post','service_request','context_note']);
const CREATOR_EVIDENCE_STRENGTHS = new Set(['strong','moderate','weak']);
const CREATOR_EVIDENCE_STATUSES = new Set(['source_found','publicly_available','manually_verified','unverified','no_longer_available']);
const CREATOR_CONTACT_TYPES = new Set(['business_email','website','contact_form','professional_profile']);
const CREATOR_CONTACT_STATUSES = new Set(['source_found','publicly_available','link_checked','manually_verified','unverified','no_longer_available']);

function publicSourceUrl(value, label = 'Source URL') {
  const text = requireText(value, label, 1000);
  let source;
  try { source = new URL(text); } catch { throw Object.assign(new Error(`Enter a full public ${label.toLowerCase()}.`), { status: 400, code: 'INVALID_SOURCE_URL' }); }
  if (!['http:','https:'].includes(source.protocol) || source.username || source.password) throw Object.assign(new Error(`Use a public http or https ${label.toLowerCase()}.`), { status: 400, code: 'INVALID_SOURCE_URL' });
  return source.toString();
}

function creatorLeadInput(body, partial = false) {
  const row = {};
  if (!partial || body.channel_id !== undefined) {
    row.channel_id = requireText(body.channel_id, 'YouTube channel ID', 64);
    if (!/^UC[a-zA-Z0-9_-]{22}$/.test(row.channel_id)) throw Object.assign(new Error('Enter a valid YouTube channel ID.'), { status: 400, code: 'INVALID_CHANNEL_ID' });
  }
  if (!partial || body.creator_name !== undefined) row.creator_name = requireText(body.creator_name, 'Creator name', 160);
  if (!partial || body.channel_url !== undefined) {
    row.channel_url = publicSourceUrl(body.channel_url || `https://www.youtube.com/channel/${encodeURIComponent(row.channel_id || '')}`, 'Channel URL');
    const host = new URL(row.channel_url).hostname.toLowerCase();
    if (host !== 'youtube.com' && host !== 'www.youtube.com') throw Object.assign(new Error('Use the creator’s public YouTube channel URL.'), { status: 400, code: 'INVALID_CHANNEL_URL' });
  }
  if (!partial || body.service_category !== undefined) row.service_category = optionalText(body.service_category, 100) || 'Other';
  if (body.stage !== undefined || !partial) {
    row.stage = body.stage || 'Researching';
    if (!['Researching','Contact ready','Contacted','Follow-up','Closed'].includes(row.stage)) throw Object.assign(new Error('Choose a valid creator lead stage.'), { status: 400, code: 'INVALID_STAGE' });
  }
  if (body.notes !== undefined || !partial) row.notes = optionalText(body.notes, 5000) || '';
  return row;
}

function creatorLeadUpdateInput(body) {
  const row = {};
  if (body.display_label !== undefined) row.display_label = optionalText(body.display_label, 160) || null;
  if (body.service_category !== undefined) row.service_category = requireText(body.service_category, 'Service category', 100);
  if (body.stage !== undefined) {
    if (!['Researching','Contact ready','Contacted','Follow-up','Closed'].includes(body.stage)) throw Object.assign(new Error('Choose a valid creator lead stage.'), { status: 400, code: 'INVALID_STAGE' });
    row.stage = body.stage;
  }
  if (body.notes !== undefined) row.notes = optionalText(body.notes, 5000) || '';
  if (!Object.keys(row).length) throw Object.assign(new Error('Change a label, service, stage, or note before saving.'), { status: 400, code: 'NO_CHANGES' });
  return row;
}

function hideExpiredYoutubeFields(lead, now = Date.now()) {
  if (!lead?.expires_at || Date.parse(lead.expires_at) > now) return lead;
  return { ...lead, channel_id: null, channel_url: null, creator_name: null, youtube_data_expired: true };
}

function creatorEvidenceInput(body, partial = false) {
  const row = {};
  const fields = [
    ['service_category', value => requireText(value, 'Service category', 100)],
    ['evidence_type', value => { if (!CREATOR_EVIDENCE_TYPES.has(value)) throw Object.assign(new Error('Choose a supported evidence type.'), { status: 400, code: 'INVALID_EVIDENCE_TYPE' }); return value; }],
    ['strength', value => { if (!CREATOR_EVIDENCE_STRENGTHS.has(value)) throw Object.assign(new Error('Choose strong, moderate, or weak evidence.'), { status: 400, code: 'INVALID_EVIDENCE_STRENGTH' }); return value; }],
    ['source_url', value => publicSourceUrl(value)],
    ['excerpt', value => requireText(value, 'Evidence excerpt', 1500)],
  ];
  for (const [field, validate] of fields) if (!partial || body[field] !== undefined) row[field] = validate(body[field]);
  if (!partial || body.published_at !== undefined) {
    if (!body.published_at) row.published_at = null;
    else if (!Number.isFinite(Date.parse(body.published_at))) throw Object.assign(new Error('Enter a valid source date.'), { status: 400, code: 'INVALID_SOURCE_DATE' });
    else row.published_at = new Date(body.published_at).toISOString();
  }
  if (body.verification_status !== undefined) {
    if (!CREATOR_EVIDENCE_STATUSES.has(body.verification_status)) throw Object.assign(new Error('Choose a valid evidence verification status.'), { status: 400, code: 'INVALID_VERIFICATION_STATUS' });
    row.verification_status = body.verification_status;
    if (body.verification_status === 'manually_verified' || body.verification_status === 'no_longer_available') row.last_checked_at = new Date().toISOString();
  }
  row.updated_at = new Date().toISOString();
  return row;
}

function creatorContactInput(body, partial = false) {
  const row = {};
  if (!partial || body.contact_type !== undefined) {
    row.contact_type = requireText(body.contact_type, 'Contact type', 40);
    if (!CREATOR_CONTACT_TYPES.has(row.contact_type)) throw Object.assign(new Error('Choose a supported public contact type.'), { status: 400, code: 'INVALID_CONTACT_TYPE' });
  }
  if (!partial || body.contact_value !== undefined) {
    row.contact_value = requireText(body.contact_value, 'Contact value', 500);
    if (row.contact_type === 'business_email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.contact_value)) throw Object.assign(new Error('Enter a valid publicly listed email address.'), { status: 400, code: 'INVALID_CONTACT_VALUE' });
    if (row.contact_type !== 'business_email') row.contact_value = publicSourceUrl(row.contact_value, 'Contact link');
  }
  if (!partial || body.source_url !== undefined) row.source_url = publicSourceUrl(body.source_url, 'Source URL');
  if (body.notes !== undefined || !partial) row.notes = optionalText(body.notes, 1000) || '';
  if (body.verification_status !== undefined) {
    if (!CREATOR_CONTACT_STATUSES.has(body.verification_status)) throw Object.assign(new Error('Choose a valid contact verification status.'), { status: 400, code: 'INVALID_VERIFICATION_STATUS' });
    row.verification_status = body.verification_status;
    if (['link_checked','manually_verified','no_longer_available'].includes(body.verification_status)) row.last_checked_at = new Date().toISOString();
  }
  row.extraction_method = 'manual';
  row.updated_at = new Date().toISOString();
  return row;
}

async function ownedCreatorLead(leadId, userId) {
  const rows = await dbRequest('creator_leads', { query: new URLSearchParams({ select: 'id,channel_id,creator_name,user_id', id: `eq.${leadId}`, user_id: `eq.${userId}`, limit: '1' }).toString() });
  return rows?.[0] || null;
}

function prospectInput(body, partial = false) {
  const out = {};
  if (!partial || body.business_name !== undefined) out.business_name = requireText(body.business_name, 'Business name', 160);
  for (const [input, column, max] of [['category','category',100],['target_service','target_service',100],['target_market','target_market',100],['notes','notes',5000],['next_action','next_action',300],['stage','stage',40]]) {
    if (body[input] !== undefined) out[column] = optionalText(body[input], max) ?? (input === 'notes' ? '' : null);
    else if (!partial && input === 'notes') out.notes = '';
  }
  if (body.website !== undefined) out.website = validWebsite(body.website);
  else if (!partial) out.website = null;
  return out;
}

function savedSearchFilters(input) {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('Search filters must be an object.'), { status: 400, code: 'INVALID_FILTERS' });
  const { min, max } = normalizeSubscriberRange(input.minSubscribers, input.maxSubscribers);
  const service = optionalText(input.service, 100);
  const searchTerms = optionalText(input.searchTerms, 120);
  const declaredCountries = Array.isArray(input.declaredCountries) ? input.declaredCountries.slice(0, 20) : [];
  if (declaredCountries.some(code => typeof code !== 'string' || !/^[A-Z]{2}$/.test(code))) throw Object.assign(new Error('Use two-letter country codes in the saved filter.'), { status: 400, code: 'INVALID_FILTERS' });
  const requestedCount = input.requestedCount == null ? 20 : Number(input.requestedCount);
  if (!Number.isSafeInteger(requestedCount) || requestedCount < 1 || requestedCount > 50) throw Object.assign(new Error('Choose from 1 to 50 channels per search.'), { status: 400, code: 'INVALID_FILTERS' });
  return { service, searchTerms, minSubscribers: min, maxSubscribers: max, declaredCountries: [...new Set(declaredCountries)], requestedCount, includeUnknownSubscribers: input.includeUnknownSubscribers !== false };
}

const ASSET_VERSION = randomBytes(8).toString('hex');

async function handleApi(req, res, url, services = {}) {
  const pathname = url.pathname;
  const method = req.method || 'GET';
  if (!await withinRateLimit(req, res, pathname, method)) return;
  if (['POST','PATCH','DELETE'].includes(method) && pathname !== '/api/internal/websignal/ai-usage' && !isSameOrigin(req)) return safeError(res, 403, 'ORIGIN_CHECK_FAILED', 'This request did not come from this app. Refresh the page and try again.');

  if (pathname === '/api/internal/websignal/ai-usage' && method === 'POST') {
    if (!WEBSIGNAL_INTERNAL_TOKEN || !internalTokenMatches(req)) return safeError(res, 404, 'NOT_FOUND', 'Not found.');
    const body = await readJson(req, 2_000);
    const userId = typeof body.userId === 'string' ? body.userId : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) return safeError(res, 400, 'INVALID_USER', 'A valid workspace user is required.');
    if (body.action === 'reserve') {
      try { const reserve = services.reserveAiUsage || reserveAiUsage; return send(res, 200, { quota: await reserve(userId, 'websignal') }); }
      catch (error) { return safeError(res, error.status || 503, error.code || 'AI_USAGE_STORE_UNAVAILABLE', error.message || 'Shared AI usage limits are unavailable.'); }
    }
    if (body.action === 'record') {
      try {
        const record = services.recordAiUsage || recordAiUsage;
        await record(userId, 'websignal', body.usage && typeof body.usage === 'object' ? body.usage : {}, body.latencyMs);
        return send(res, 200, { recorded: true });
      } catch { return safeError(res, 503, 'AI_USAGE_METRICS_UNAVAILABLE', 'Could not save AI usage metrics.'); }
    }
    return safeError(res, 400, 'INVALID_ACTION', 'Choose a valid AI usage action.');
  }

  if (pathname === '/api/public-config' && method === 'GET') {
    const measurementId = /^G-[A-Z0-9]{6,20}$/.test(process.env.GA_MEASUREMENT_ID || '') ? process.env.GA_MEASUREMENT_ID : null;
    return send(res, 200, { analytics: { measurementId } });
  }

  if (pathname === '/api/contact' && method === 'POST') {
    const body = await readJson(req, 8_000);
    // Quietly accept bot submissions caught by the honeypot without saving or mailing them.
    if (typeof body.website === 'string' && body.website.trim()) return send(res, 202, { accepted: true });
    const name = requireText(body.name, 'Name', 120);
    const email = requireText(body.email, 'Email', 254).toLowerCase();
    const subject = requireText(body.subject, 'Subject', 180);
    const message = requireText(body.message, 'Message', 4_000);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error('Enter a valid email address.'), { status: 400, code: 'INVALID_EMAIL' });
    if (message.length < 20) throw Object.assign(new Error('Please add a little more detail (at least 20 characters).'), { status: 400, code: 'MESSAGE_TOO_SHORT' });
    if (!databaseConfigured() && !services.saveContactEnquiry) return safeError(res, 503, 'CONTACT_NOT_CONFIGURED', 'The contact form is temporarily unavailable. Please try again later.');
    const saveEnquiry = services.saveContactEnquiry || (row => dbRequest('contact_enquiries', { method: 'POST', body: row, prefer: 'return=minimal' }));
    await saveEnquiry({ name, email, subject, message });
    return send(res, 202, { accepted: true });
  }

  if (pathname === '/api/websignal/scans' && ['GET','POST'].includes(method)) {
    const user = await currentUser(req, res);
    if (!user) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to use Website Intelligence.');
    let backendPath = '/api/scans';
    let body;
    if (method === 'POST') {
      const input = await readJson(req, 2_000);
      if (typeof input.url !== 'string' || !input.url.trim()) return safeError(res, 400, 'WEBSITE_REQUIRED', 'Enter a public website address to scan.');
      const pages = Number(input.pageLimit ?? input.max_pages ?? 5);
      if (![5, 10, 20].includes(pages)) return safeError(res, 400, 'INVALID_PAGE_LIMIT', 'Choose a scan size of 5, 10, or 20 pages.');
      body = { url: input.url, max_pages: pages, idempotency_key: typeof input.idempotency_key === 'string' ? input.idempotency_key.slice(0, 100) : undefined };
    }
    try {
      const result = await websignalRequest(backendPath, user.id, { method, body });
      return send(res, result.status, result.data);
    } catch (error) { return safeError(res, error.status || 502, error.code || 'WEBSIGNAL_UNAVAILABLE', error.message || 'Website Intelligence is temporarily unavailable.'); }
  }
  const websignalRoute = pathname.match(/^\/api\/websignal\/scans\/([0-9a-f-]{36})(?:\/(report|ai|cancel|compare))?$/i);
  if (websignalRoute && ['GET','POST','DELETE'].includes(method)) {
    const user = await currentUser(req, res);
    if (!user) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to use Website Intelligence.');
    const [, scanId, action] = websignalRoute;
    if (method === 'POST' && !['ai','cancel'].includes(action)) return safeError(res, 405, 'METHOD_NOT_ALLOWED', 'This scan action is not available.');
    if (method === 'DELETE' && action) return safeError(res, 405, 'METHOD_NOT_ALLOWED', 'This scan action is not available.');
    const backendPath = `/api/scans/${scanId}${action ? `/${action}` : ''}`;
    try {
      const result = await websignalRequest(backendPath, user.id, { method });
      return send(res, result.status, result.data ?? { ok: true });
    } catch (error) { return safeError(res, error.status || 502, error.code || 'WEBSIGNAL_UNAVAILABLE', error.message || 'Website Intelligence is temporarily unavailable.'); }
  }

  if (pathname === '/api/auth/signup' && method === 'POST') {
    const body = await readJson(req, 8_000);
    const email = requireText(body.email, 'Email', 254).toLowerCase();
    const password = requireText(body.password, 'Password', 256);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Object.assign(new Error('Enter a valid email address.'), { status: 400, code: 'INVALID_EMAIL' });
    if (password.length < 12) throw Object.assign(new Error('Use a password with at least 12 characters.'), { status: 400, code: 'WEAK_PASSWORD' });
    if (body.termsAccepted !== true && body.termsAccepted !== 'true') throw Object.assign(new Error('Please agree to the Terms of Service and Privacy Policy before creating your account.'), { status: 400, code: 'TERMS_ACCEPTANCE_REQUIRED' });
    const termsAcceptedAt = new Date().toISOString();
    const data = await (services.supabaseAuth || ((pathname, options) => supabaseAuth(pathname, options, services.fetch || fetch)))('/signup', { method: 'POST', body: { email, password, data: { terms_accepted_at: termsAcceptedAt, terms_version: '2026-12-09' } } });
    return send(res, 202, { ok: true, confirmationRequired: !data?.access_token, message: data?.access_token ? 'Account created. You can now sign in.' : 'Account created. Check your email to confirm it, then sign in.' });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJson(req, 8_000);
    const email = requireText(body.email, 'Email', 254).toLowerCase();
    const password = requireText(body.password, 'Password', 256);
    const authRequest = services.supabaseAuth || ((pathname, options) => supabaseAuth(pathname, options, services.fetch || fetch));
    const tokens = await authRequest('/token?grant_type=password', { method: 'POST', body: { email, password } });
    const rows = await (services.dbRequest || dbRequest)('app_users', { query: new URLSearchParams({ select: 'id,email,role,status,plan,search_limit_override,created_at', id: `eq.${tokens.user.id}`, limit: '1' }).toString() });
    const profile = rows?.[0];
    if (!profile) throw Object.assign(new Error('Account tables are not ready. Apply migrations/002_accounts_search_history.sql in Supabase, then sign in again.'), { status: 503, code: 'PROFILE_SCHEMA_NOT_READY' });
    if (profile.status !== 'active') throw Object.assign(new Error('This account is currently paused. Contact the workspace administrator.'), { status: 403, code: 'ACCOUNT_SUSPENDED' });
    res.setHeader('Set-Cookie', sessionCookies(tokens));
    return send(res, 200, { authenticated: true, user: { id: profile.id, email: profile.email || email, role: profile.role, plan: profile.plan } });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    let accessToken = cookieValue(req, 'leadsense_at');
    const refreshToken = cookieValue(req, 'leadsense_rt');
    res.setHeader('Set-Cookie', sessionCookies(null, true));
    if (accessToken || refreshToken) {
      try {
        if (accessToken) {
          try { await supabaseAuth('/logout?scope=local', { method: 'POST', accessToken }); return send(res, 200, { authenticated: false }); }
          catch (error) { if (!refreshToken) throw error; }
        }
        if (refreshToken) {
          const tokens = await supabaseAuth('/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } });
          accessToken = tokens.access_token;
        }
        if (!accessToken) throw Object.assign(new Error('No session access token was returned.'), { status: 503 });
        await supabaseAuth('/logout?scope=local', { method: 'POST', accessToken });
      }
      catch (error) { return safeError(res, 503, 'SESSION_REVOCATION_FAILED', 'Your browser session was cleared, but Supabase could not confirm that the session was revoked. Try signing out again.'); }
    }
    return send(res, 200, { authenticated: false });
  }

  if (pathname === '/api/auth/session' && method === 'GET') {
    const user = await currentUser(req, res);
    return send(res, 200, { authenticated: Boolean(user), user });
  }

  if (pathname === '/api/health' && method === 'GET') {
    let database = databaseConfigured() ? 'configured' : 'not_configured';
    let usage = null;
    if (databaseConfigured()) {
      try { usage = await currentUsage(); database = 'connected'; }
      catch { database = 'unavailable'; }
    }
    return send(res, 200, { ok: true, database, youtube: YOUTUBE_KEY ? 'configured' : 'not_configured', auth: SUPABASE_URL && SUPABASE_AUTH_KEY ? 'configured' : 'not_configured', ai: aiConfigured() ? 'configured' : 'not_configured', searchUsage: usage, noLogin: false });
  }

  if (pathname === '/api/search/interpret' && method === 'POST') {
    const body = await readJson(req, 4_000);
    const query = requireText(body.query, 'Search description', 1000);
    const deterministic = interpretSearchQuery(query);
    if (!aiConfigured()) return send(res, 200, { ...deterministicYoutubeDraft(query, deterministic), aiStatus: 'not_configured', aiNotice: 'AI is not configured. These draft filters were made with the built-in text helper.' });
    const user = await currentUser(req, res);
    if (!user) return send(res, 200, { ...deterministicYoutubeDraft(query, deterministic), aiStatus: 'sign_in_required', aiNotice: 'Sign in to use AI search interpretation. These draft filters were made with the built-in text helper.' });
    const reserve = services.reserveAiUsage || reserveAiUsage;
    const record = services.recordAiUsage || recordAiUsage;
    let quota;
    try { quota = await reserve(user.id, 'youtube_interpretation'); }
    catch (error) {
      const fallback = deterministicAiFallback(error);
      return send(res, 200, { ...deterministicYoutubeDraft(query, deterministic), aiStatus: 'fallback', aiNotice: fallback.message, aiErrorCode: fallback.code });
    }
    const startedAt = Date.now();
    let usage = null;
    try {
      const interpret = services.interpretYoutubeSearch || interpretYoutubeSearch;
      const result = await interpret(query, deterministic, { apiKey: GROQ_API_KEY, model: GROQ_MODEL, timeoutMs: AI_TIMEOUT_SECONDS * 1000, maxRetries: AI_MAX_RETRIES });
      usage = result.usage;
      return send(res, 200, { ...result.result, aiStatus: 'ready', aiUsage: quota });
    } catch (error) {
      usage = error.usage || null;
      const fallback = deterministicAiFallback(error);
      return send(res, 200, { ...deterministicYoutubeDraft(query, deterministic), aiStatus: 'fallback', aiNotice: fallback.message, aiErrorCode: fallback.code, aiUsage: quota });
    } finally { await Promise.resolve(record(user.id, 'youtube_interpretation', usage, Date.now() - startedAt)).catch(() => {}); }
  }

  if (pathname === '/api/youtube/estimate' && method === 'POST') {
    const user = await currentUser(req, res);
    if (!user) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to estimate a YouTube search.');
    const body = await readJson(req, 4_000);
    const requestedCount = body.requestedCount == null ? 20 : Number(body.requestedCount);
    if (!Number.isSafeInteger(requestedCount) || requestedCount < 1 || requestedCount > 50) return safeError(res, 400, 'INVALID_REQUESTED_COUNT', 'Choose from 1 to 50 channels per search.');
    normalizeDiscoveryOptions(body);
    const discoveryMode = ['channels', 'recent-videos', 'hybrid'].includes(body.discoveryMode) ? body.discoveryMode : 'hybrid';
    const estimatePhrases = [...new Set([body.query, ...(Array.isArray(body.searchQueries) ? body.searchQueries : [])].filter(value => typeof value === 'string').map(value => value.trim().toLowerCase()).filter(Boolean))];
    const estimate = estimateYouTubeRequests({ requestedCount, pageSize: 50, maxSearchPages: Number(process.env.YOUTUBE_MAX_CANDIDATE_PAGES) || 5, discoveryMode, latestUploadLimit: Number(process.env.YOUTUBE_LATEST_UPLOAD_ENRICHMENT_LIMIT) || 5, searchPhraseCount: Math.max(1, estimatePhrases.length) });
    let usage;
    let userCalls;
    try {
      [usage, userCalls] = await Promise.all([currentUsage(), currentUserYoutubeApiCalls(user.id)]);
    } catch (error) {
      return safeError(res, 503, 'QUOTA_STATUS_UNAVAILABLE', 'Could not check the current app usage limits. Try again before starting the search.');
    }
    const userRemaining = userCalls == null ? null : Math.max(0, USER_DAILY_API_CALL_LIMIT - userCalls);
    return send(res, 200, {
      ...estimate,
      partialResultReasons: [
        'Selected country and public-count filters can exclude candidates.',
        'YouTube may return fewer candidates than requested, and some channel fields can be hidden.',
        'The search page cap and daily app limits can stop a search before it reaches the requested count.',
      ],
      appAllowance: {
        searchRemaining: Math.max(0, SEARCH_LIMIT - usage.calls), searchLimit: SEARCH_LIMIT,
        otherMethodCallsRemaining: Math.max(0, OTHER_UNITS_LIMIT - usage.otherUnits), otherMethodCallLimit: OTHER_UNITS_LIMIT,
        userApiCallsRemaining: userRemaining, userApiCallLimit: USER_DAILY_API_CALL_LIMIT,
        source: usage.source, resetTimeZone: usage.resetTimeZone || 'America/Los_Angeles',
      },
    });
  }

  if (pathname === '/api/youtube/import' && method === 'POST') {
    const user = await currentUser(req, res);
    if (!user) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to import channel details.');
    const body = await readJson(req, 32_000);
    const result = await youtubeImportChannels(body, user.id);
    result.youtubeUsage = await currentUsage().catch(() => null);
    return send(res, 200, result);
  }

  if (pathname === '/api/youtube/search' && method === 'POST') {
    const user = await currentUser(req, res);
    if (!user) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to start a channel search.');
    const body = await readJson(req);
    const userLimit = Number(user.search_limit_override) || USER_DAILY_SEARCH_LIMIT;
    const userCalls = await reserveUserSearch(user.id, userLimit);
    const record = { user_id: user.id, query: requireText(body.query, 'Search phrase', 120), filters: { regionCode: body.regionCode || null, minSubscribers: body.minSubscribers ?? null, maxSubscribers: body.maxSubscribers ?? null, includeUnknownSubscribers: body.includeUnknownSubscribers !== false, includeUnknownCountry: body.includeUnknown !== false, includeUnknownMetrics: body.includeUnknownMetrics !== false, declaredCountries: body.declaredCountries || [], unknownCountryOnly: body.unknownCountryOnly === true, service: body.service || null, requestedCount: body.requestedCount ?? 20, pageSize: body.pageSize ?? body.maxResults ?? 50, searchQueries: Array.isArray(body.searchQueries) ? body.searchQueries.slice(0, 4) : [], sortBy: body.sortBy || 'youtubeOrder', sortDirection: body.sortDirection || 'desc', minViews: body.minViews ?? null, maxViews: body.maxViews ?? null, minVideoCount: body.minVideoCount ?? null, maxVideoCount: body.maxVideoCount ?? null, createdAfter: body.createdAfter ?? null, createdBefore: body.createdBefore ?? null, latestUploadAfter: body.latestUploadAfter ?? null, latestUploadBefore: body.latestUploadBefore ?? null }, status: 'running', started_at: new Date().toISOString() };
    const created = await dbRequest('discovery_searches', { method: 'POST', body: record, prefer: 'return=representation' });
    const searchId = created?.[0]?.id;
    let result;
    try { result = await youtubeSearch(body, user.id); }
    catch (error) {
      if (searchId) await dbRequest('discovery_searches', { method: 'PATCH', query: new URLSearchParams({ id: `eq.${searchId}`, user_id: `eq.${user.id}` }).toString(), body: { status: 'failed', error_code: error.code || 'SEARCH_FAILED', finished_at: new Date().toISOString(), updated_at: new Date().toISOString() } }).catch(() => {});
      throw error;
    }
    if (searchId) await dbRequest('discovery_searches', { method: 'PATCH', query: new URLSearchParams({ id: `eq.${searchId}`, user_id: `eq.${user.id}` }).toString(), body: { status: result.complete === false ? 'partial' : 'completed', finished_at: new Date().toISOString(), updated_at: new Date().toISOString() } });
    result.userUsage = { calls: userCalls, limit: userLimit };
    result.usage = await currentUsage().catch(() => result.usage);
    return send(res, 200, result);
  }

  if (pathname === '/api/youtube/inspect' && method === 'POST') {
    const user = await currentUser(req, res);
    if (!user) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to inspect recent public uploads.');
    const body = await readJson(req, 4_000);
    const analysisCalls = await reserveUserAnalysis(user.id);
    const data = await youtubeChannelInspection(body, user.id);
    data.usage = { analysesToday: analysisCalls, dailyLimit: USER_DAILY_ANALYSIS_LIMIT };
    data.youtubeUsage = await currentUsage().catch(() => null);
    await dbRequest('creator_leads', { method: 'PATCH', query: new URLSearchParams({ user_id: `eq.${user.id}`, channel_id: `eq.${body.channelId}`, select: 'id' }).toString(), body: { creator_name: data.channel.name, channel_url: data.channel.channelUrl, expires_at: new Date(Date.now() + 29 * 24 * 60 * 60 * 1000).toISOString() } }).catch(() => {});
    return send(res, 200, data);
  }

  if (pathname.startsWith('/api/admin/')) {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (pathname === '/api/admin/overview' && method === 'GET') {
      const [users, activeUsers, searches, completedSearches, errors, dailyUsage] = await Promise.all([
        dbCount('app_users'), dbCount('app_users', 'status=eq.active'), dbCount('discovery_searches'), dbCount('discovery_searches', 'status=eq.completed'), dbCount('api_error_logs'),
        dbRequest('youtube_api_usage', { query: new URLSearchParams({ select: 'search_calls,other_units', usage_date: `eq.${quotaDatePacific()}`, limit: '1' }).toString() }),
      ]);
      return send(res, 200, { users, activeUsers, searches, discoveredChannels: null, analyzedLeads: null, apiCallsToday: Number(dailyUsage?.[0]?.search_calls || 0), apiMetadataUnitsToday: Number(dailyUsage?.[0]?.other_units || 0), apiErrors: errors, searchSuccessRate: searches ? Math.round(completedSearches / searches * 100) : null, system: { database: 'connected', youtube: YOUTUBE_KEY ? 'configured' : 'not_configured', auth: 'configured', ai: aiConfigured() ? 'configured' : 'not_configured', billing: 'not_configured' } });
    }
    if (pathname === '/api/admin/users' && method === 'GET') {
      const search = optionalText(url.searchParams.get('q'), 120);
      const query = new URLSearchParams({ select: 'id,email,role,status,plan,search_limit_override,created_at', order: 'created_at.desc', limit: '200' });
      if (search) { const needle = search.replace(/[^\w.@+-]/g, ''); if (needle) query.set('or', `(email.ilike.*${needle}*,id.eq.${needle})`); }
      const [users, usageRows] = await Promise.all([
        dbRequest('app_users', { query: query.toString() }),
        dbRequest('user_daily_usage', { query: new URLSearchParams({ select: 'user_id,search_requests,analysis_requests,youtube_api_calls', usage_date: `eq.${quotaDatePacific()}`, limit: '5000' }).toString() }),
      ]);
      const usage = new Map(usageRows.map(row => [row.user_id, row]));
      return send(res, 200, users.map(user => ({ ...user, searches_today: usage.get(user.id)?.search_requests || 0, analyses_today: usage.get(user.id)?.analysis_requests || 0, youtube_api_calls_today: usage.get(user.id)?.youtube_api_calls || 0, default_search_limit: USER_DAILY_SEARCH_LIMIT, default_analysis_limit: USER_DAILY_ANALYSIS_LIMIT, default_youtube_api_call_limit: USER_DAILY_API_CALL_LIMIT })));
    }
    if (pathname === '/api/admin/searches' && method === 'GET') {
      return send(res, 200, await dbRequest('discovery_searches', { query: new URLSearchParams({ select: 'id,user_id,query,filters,status,error_code,created_at,started_at,finished_at', order: 'created_at.desc', limit: '300' }).toString() }));
    }
    if (pathname === '/api/admin/errors' && method === 'GET') {
      return send(res, 200, await dbRequest('api_error_logs', { query: new URLSearchParams({ select: 'id,code,message,path,status,created_at', order: 'created_at.desc', limit: '200' }).toString() }));
    }
    if (pathname === '/api/admin/enquiries' && method === 'GET') {
      return send(res, 200, await dbRequest('contact_enquiries', { query: new URLSearchParams({ select: 'id,name,email,subject,message,created_at', order: 'created_at.desc', limit: '100' }).toString() }));
    }
    const enquiryMatch = pathname.match(/^\/api\/admin\/enquiries\/([0-9a-f-]{36})$/i);
    if (enquiryMatch && method === 'DELETE') {
      await dbRequest('contact_enquiries', { method: 'DELETE', query: new URLSearchParams({ id: `eq.${enquiryMatch[1]}` }).toString() });
      await adminAudit(admin.id, 'contact-enquiry.deleted', enquiryMatch[1]);
      return send(res, 200, { deleted: true });
    }
    if (pathname === '/api/admin/config' && method === 'GET') {
      return send(res, 200, {
        youtube: { configured: Boolean(YOUTUBE_KEY), secret: 'stored in server environment' },
        database: { configured: databaseConfigured() },
        auth: { configured: Boolean(SUPABASE_AUTH_KEY) },
        ai: { configured: Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY), status: 'not used until an approved provider is selected' },
        limits: {
          youtubeSearchCallsPerDay: SEARCH_LIMIT,
          youtubeMetadataUnitsPerDay: OTHER_UNITS_LIMIT,
          userSearchesPerDay: USER_DAILY_SEARCH_LIMIT,
          userChannelInspectionsPerDay: USER_DAILY_ANALYSIS_LIMIT,
          userYoutubeApiCallsPerDay: USER_DAILY_API_CALL_LIMIT,
          apiRequestsPerMinute: RATE_LIMIT,
          authLoginsPerMinutePerIp: AUTH_LOGIN_RATE_LIMIT,
          signupsPerMinutePerIp: AUTH_SIGNUP_RATE_LIMIT,
          youtubeSearchesPerMinutePerIp: YOUTUBE_SEARCH_RATE_LIMIT,
          youtubeInspectionsPerMinutePerIp: YOUTUBE_INSPECT_RATE_LIMIT,
          sharedStore: process.env.NODE_ENV === 'production' && databaseConfigured(),
        },
        subscriptions: { configured: false },
      });
    }
    const userMatch = pathname.match(/^\/api\/admin\/users\/([0-9a-f-]{36})$/i);
    if (userMatch && method === 'PATCH') {
      const body = await readJson(req);
      const changes = {};
      if (body.role !== undefined) { if (!['member','admin'].includes(body.role)) throw Object.assign(new Error('Choose a valid account role.'), { status: 400, code: 'INVALID_ROLE' }); changes.role = body.role; }
      if (body.status !== undefined) { if (!['active','suspended'].includes(body.status)) throw Object.assign(new Error('Choose a valid account status.'), { status: 400, code: 'INVALID_STATUS' }); changes.status = body.status; }
      if (body.plan !== undefined) { if (!['free','starter','pro','agency'].includes(body.plan)) throw Object.assign(new Error('Choose a valid plan.'), { status: 400, code: 'INVALID_PLAN' }); changes.plan = body.plan; }
      if (body.search_limit_override !== undefined) {
        if (body.search_limit_override !== null && (!Number.isSafeInteger(body.search_limit_override) || body.search_limit_override < 1 || body.search_limit_override > 1000)) throw Object.assign(new Error('Set the account search limit from 1 to 1,000 per day, or clear the override.'), { status: 400, code: 'INVALID_USAGE_LIMIT' });
        changes.search_limit_override = body.search_limit_override;
      }
      if (!Object.keys(changes).length) throw Object.assign(new Error('Choose an account setting to update.'), { status: 400, code: 'NO_CHANGES' });
      if (userMatch[1] === admin.id && (changes.role === 'member' || changes.status === 'suspended')) throw Object.assign(new Error('You cannot remove your own admin access or pause your account.'), { status: 400, code: 'SELF_ADMIN_CHANGE' });
      if (changes.role === 'member' || changes.status === 'suspended') {
        const targetRows = await dbRequest('app_users', { query: new URLSearchParams({ select: 'role,status', id: `eq.${userMatch[1]}`, limit: '1' }).toString() });
        if (targetRows?.[0]?.role === 'admin' && targetRows[0].status === 'active') {
          const admins = await dbRequest('app_users', { query: new URLSearchParams({ select: 'id', role: 'eq.admin', status: 'eq.active', limit: '2' }).toString() });
          if (admins.length <= 1) throw Object.assign(new Error('Keep at least one active administrator.'), { status: 400, code: 'LAST_ADMIN' });
        }
      }
      changes.updated_at = new Date().toISOString();
      const updated = await dbRequest('app_users', { method: 'PATCH', query: new URLSearchParams({ id: `eq.${userMatch[1]}`, select: 'id,email,role,status,plan,search_limit_override,created_at' }).toString(), body: changes, prefer: 'return=representation' });
      if (!updated?.length) return safeError(res, 404, 'NOT_FOUND', 'That account could not be found.');
      await adminAudit(admin.id, 'user.updated', userMatch[1], changes);
      return send(res, 200, updated[0]);
    }
    return safeError(res, 404, 'NOT_FOUND', 'This admin route does not exist.');
  }

  const actor = await currentUser(req, res);
  if (!actor) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to access your workspace.');
  if (pathname.startsWith('/api/foundation/')) {
    const result = await foundation({path:pathname.slice('/api/foundation/'.length),method,owner:actor.id,
      input:['POST','PATCH'].includes(method)?await readJson(req,20000):{},prospectId:url.searchParams.get('prospect'),
      db:dbRequest,scan:websignalRequest,reserve:reserveAiUsage});
    return send(res,200,result);
  }

  if (pathname === '/api/creator-leads' && method === 'GET') {
    const owner = new URLSearchParams({ user_id: `eq.${actor.id}`, order: 'updated_at.desc', limit: '250' });
    const leads = await dbRequest('creator_leads', { query: new URLSearchParams({ select: '*', ...Object.fromEntries(owner) }).toString() });
    if (!leads.length) return send(res, 200, []);
    const visibleLeads = leads.map(lead => hideExpiredYoutubeFields(lead));
    const [evidenceRows, contactRows] = await Promise.all([
      dbRequest('creator_evidence', { query: new URLSearchParams({ select: '*', user_id: `eq.${actor.id}`, order: 'discovered_at.desc', limit: '1000' }).toString() }),
      dbRequest('creator_contacts', { query: new URLSearchParams({ select: '*', user_id: `eq.${actor.id}`, order: 'created_at.desc', limit: '1000' }).toString() }),
    ]);
    const enrichments = new Map(visibleLeads.map(lead => [lead.id, { ...lead, evidence: [], contacts: [] }]));
    for (const evidence of evidenceRows) enrichments.get(evidence.creator_lead_id)?.evidence.push(evidence);
    for (const contact of contactRows) enrichments.get(contact.creator_lead_id)?.contacts.push(contact);
    return send(res, 200, [...enrichments.values()].map(lead => ({ ...lead, opportunity: classifyCreatorEvidence(lead.evidence) })));
  }
  if (pathname === '/api/creator-leads' && method === 'POST') {
    const body = await readJson(req);
    const row = creatorLeadInput(body);
    const rows = await dbRequest('rpc/save_creator_lead_profile', { method: 'POST', body: {
      p_user_id: actor.id,
      p_channel_id: row.channel_id,
      p_channel_url: row.channel_url,
      p_creator_name: row.creator_name,
      p_expires_at: new Date(Date.now() + 29 * 24 * 60 * 60 * 1000).toISOString(),
    } });
    return send(res, 200, rows?.[0] || null);
  }
  const creatorLeadMatch = pathname.match(/^\/api\/creator-leads\/([0-9a-f-]{36})$/i);
  if (creatorLeadMatch && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(creatorLeadMatch[1])) return safeError(res, 400, 'INVALID_ID', 'That creator lead ID is not valid.');
  if (creatorLeadMatch && (method === 'PATCH' || method === 'DELETE')) {
    const lead = await ownedCreatorLead(creatorLeadMatch[1], actor.id);
    if (!lead) return safeError(res, 404, 'NOT_FOUND', 'That saved creator could not be found.');
    if (method === 'DELETE') {
      await dbRequest('creator_leads', { method: 'DELETE', query: new URLSearchParams({ id: `eq.${lead.id}`, user_id: `eq.${actor.id}` }).toString() });
      return send(res, 200, { deleted: true });
    }
    const changes = creatorLeadUpdateInput(await readJson(req));
    changes.updated_at = new Date().toISOString();
    const rows = await dbRequest('creator_leads', { method: 'PATCH', query: new URLSearchParams({ id: `eq.${lead.id}`, user_id: `eq.${actor.id}`, select: '*' }).toString(), body: changes, prefer: 'return=representation' });
    return rows?.length ? send(res, 200, rows[0]) : safeError(res, 404, 'NOT_FOUND', 'That saved creator could not be found.');
  }
  const evidenceRoute = pathname.match(/^\/api\/creator-leads\/([0-9a-f-]{36})\/evidence$/i);
  if (evidenceRoute && method === 'POST') {
    const lead = await ownedCreatorLead(evidenceRoute[1], actor.id);
    if (!lead) return safeError(res, 404, 'NOT_FOUND', 'That saved creator could not be found.');
    const evidence = { ...creatorEvidenceInput(await readJson(req)), creator_lead_id: lead.id, user_id: actor.id, extraction_method: 'manual', verification_status: 'unverified', discovered_at: new Date().toISOString() };
    const rows = await dbRequest('creator_evidence', { method: 'POST', body: evidence, prefer: 'return=representation' });
    return send(res, 201, rows?.[0] || null);
  }
  const creatorEvidenceMatch = pathname.match(/^\/api\/creator-evidence\/([0-9a-f-]{36})$/i);
  if (creatorEvidenceMatch && (method === 'PATCH' || method === 'DELETE')) {
    const query = new URLSearchParams({ select: '*', id: `eq.${creatorEvidenceMatch[1]}`, user_id: `eq.${actor.id}`, limit: '1' });
    const existing = await dbRequest('creator_evidence', { query: query.toString() });
    if (!existing?.length || !await ownedCreatorLead(existing[0].creator_lead_id, actor.id)) return safeError(res, 404, 'NOT_FOUND', 'That evidence record could not be found.');
    if (method === 'DELETE') {
      await dbRequest('creator_evidence', { method: 'DELETE', query: new URLSearchParams({ id: `eq.${existing[0].id}`, user_id: `eq.${actor.id}` }).toString() });
      return send(res, 200, { deleted: true });
    }
    const body = await readJson(req);
    const changes = creatorEvidenceInput(body, true);
    if (body.verification_status === undefined && ['source_url','excerpt','published_at','evidence_type','strength','service_category'].some(field => body[field] !== undefined)) {
      changes.verification_status = 'unverified';
      changes.last_checked_at = null;
    }
    const rows = await dbRequest('creator_evidence', { method: 'PATCH', query: new URLSearchParams({ id: `eq.${existing[0].id}`, user_id: `eq.${actor.id}`, select: '*' }).toString(), body: changes, prefer: 'return=representation' });
    return rows?.length ? send(res, 200, rows[0]) : safeError(res, 404, 'NOT_FOUND', 'That evidence record could not be found.');
  }
  const contactRoute = pathname.match(/^\/api\/creator-leads\/([0-9a-f-]{36})\/contacts$/i);
  if (contactRoute && method === 'POST') {
    const lead = await ownedCreatorLead(contactRoute[1], actor.id);
    if (!lead) return safeError(res, 404, 'NOT_FOUND', 'That saved creator could not be found.');
    const contact = { ...creatorContactInput(await readJson(req)), creator_lead_id: lead.id, user_id: actor.id, extraction_method: 'manual', verification_status: 'unverified', discovered_at: new Date().toISOString() };
    const rows = await dbRequest('creator_contacts', { method: 'POST', body: contact, prefer: 'return=representation' });
    return send(res, 201, rows?.[0] || null);
  }
  const creatorContactMatch = pathname.match(/^\/api\/creator-contacts\/([0-9a-f-]{36})$/i);
  if (creatorContactMatch && (method === 'PATCH' || method === 'DELETE')) {
    const query = new URLSearchParams({ select: '*', id: `eq.${creatorContactMatch[1]}`, user_id: `eq.${actor.id}`, limit: '1' });
    const existing = await dbRequest('creator_contacts', { query: query.toString() });
    if (!existing?.length || !await ownedCreatorLead(existing[0].creator_lead_id, actor.id)) return safeError(res, 404, 'NOT_FOUND', 'That contact record could not be found.');
    if (method === 'DELETE') {
      await dbRequest('creator_contacts', { method: 'DELETE', query: new URLSearchParams({ id: `eq.${existing[0].id}`, user_id: `eq.${actor.id}` }).toString() });
      return send(res, 200, { deleted: true });
    }
    const body = await readJson(req);
    const changes = creatorContactInput({ ...existing[0], ...body }, true);
    if (body.verification_status === undefined && ['contact_type','contact_value','source_url'].some(field => body[field] !== undefined)) {
      changes.verification_status = 'unverified';
      changes.last_checked_at = null;
    }
    const rows = await dbRequest('creator_contacts', { method: 'PATCH', query: new URLSearchParams({ id: `eq.${existing[0].id}`, user_id: `eq.${actor.id}`, select: '*' }).toString(), body: changes, prefer: 'return=representation' });
    return rows?.length ? send(res, 200, rows[0]) : safeError(res, 404, 'NOT_FOUND', 'That contact record could not be found.');
  }

  if (pathname === '/api/searches' && method === 'GET') {
    const rows = await dbRequest('discovery_searches', { query: new URLSearchParams({ select: 'id,query,filters,status,error_code,created_at,started_at,finished_at', user_id: `eq.${actor.id}`, order: 'created_at.desc', limit: '200' }).toString() });
    return send(res, 200, rows);
  }

  if (pathname === '/api/prospects' && method === 'GET') {
    const rows = await dbRequest('external_prospects', { query: new URLSearchParams({ select: '*', user_id: `eq.${actor.id}`, order: 'updated_at.desc', limit: '250' }).toString() });
    return send(res, 200, rows);
  }
  if (pathname === '/api/prospects' && method === 'POST') {
    const body = await readJson(req);
    const row = prospectInput(body);
    row.user_id = actor.id;
    const rows = await dbRequest('external_prospects', { method: 'POST', body: row, prefer: 'return=representation' });
    return send(res, 201, rows?.[0] || null);
  }
  if (pathname === '/api/prospects/import-csv' && method === 'POST') {
    const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (contentType !== 'text/csv' && contentType !== 'application/csv') return safeError(res, 415, 'CSV_CONTENT_TYPE_REQUIRED', 'Upload a CSV file as text/csv.');
    const parsed = parseProspectCsv(await readText(req));
    const existing = await dbRequest('external_prospects', { query: new URLSearchParams({ select: 'business_name,website', user_id: `eq.${actor.id}`, limit: '1000' }).toString() });
    const normalizeWebsite = value => { if (!value) return ''; try { const u = new URL(value); return `${u.protocol}//${u.host}${u.pathname.replace(/\/$/, '')}`.toLowerCase(); } catch { return ''; } };
    const keyFor = row => normalizeWebsite(row.website) || `name:${row.business_name.trim().toLowerCase()}`;
    const seen = new Set((existing || []).map(keyFor));
    const insert = [], errors = [], duplicates = [];
    for (const row of parsed) {
      try {
        const prepared = prospectInput(row);
        if (prepared.website && (new URL(prepared.website).hostname === 'localhost' || !new URL(prepared.website).hostname.includes('.'))) throw Object.assign(new Error('Use a public business website URL.'), { status: 400 });
        const key = keyFor(prepared);
        if (seen.has(key)) { duplicates.push({ row: row.line, business_name: prepared.business_name }); continue; }
        seen.add(key);
        insert.push({ ...prepared, user_id: actor.id, stage: 'New Prospect', updated_at: new Date().toISOString() });
      } catch (error) { errors.push({ row: row.line, message: error.message || 'This row is invalid.' }); }
    }
    const created = insert.length ? await dbRequest('external_prospects', { method: 'POST', body: insert, prefer: 'return=representation' }) : [];
    return send(res, 201, { imported: created?.length || 0, duplicates, errors, rowsReceived: parsed.length, complete: !duplicates.length && !errors.length, items: created || [] });
  }
  const websiteScanMatch = pathname.match(/^\/api\/prospects\/([0-9a-f-]{36})\/website-scan$/i);
  if (websiteScanMatch && method === 'POST') {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(websiteScanMatch[1])) return safeError(res, 400, 'INVALID_ID', 'That prospect id is not valid.');
    const rows = await dbRequest('external_prospects', { query: new URLSearchParams({ select: 'id,business_name,website', id: `eq.${websiteScanMatch[1]}`, user_id: `eq.${actor.id}`, limit: '1' }).toString() });
    const prospect = rows?.[0];
    if (!prospect) return safeError(res, 404, 'NOT_FOUND', 'That prospect could not be found in your workspace.');
    if (!prospect.website) return safeError(res, 400, 'WEBSITE_REQUIRED', 'Add and save a public website address to this prospect first.');
    try {
      const runWebsignal = services.websignalRequest || websignalRequest;
      const queued = await runWebsignal('/api/scans', actor.id, { method: 'POST', body: {
        url: prospect.website,
        max_pages: 5,
        idempotency_key: `crm-${prospect.id}-${randomUUID()}`,
      } });
      return send(res, queued.status, { ...queued.data, prospect: { id: prospect.id, name: prospect.business_name } });
    } catch (error) {
      return safeError(res, error.status || 502, error.code || 'WEBSIGNAL_UNAVAILABLE', error.message || 'Website Intelligence is temporarily unavailable.');
    }
  }
  if (pathname === '/api/website-intelligence' && method === 'POST') {
    const user = await currentUser(req, res);
    if (!user) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to use Website Intelligence.');
    const body = await readJson(req, 2_000);
    if (typeof body.url !== 'string' || !body.url.trim()) return safeError(res, 400, 'WEBSITE_REQUIRED', 'Enter a public website address to scan.');
    if (body.pageLimit !== undefined && ![5, 10].includes(Number(body.pageLimit))) return safeError(res, 400, 'INVALID_PAGE_LIMIT', 'Choose a scan size of 5 or 10 pages.');
    try {
      const runWebsignal = services.websignalRequest || websignalRequest;
      const queued = await runWebsignal('/api/scans', user.id, { method: 'POST', body: { url: body.url, max_pages: Number(body.pageLimit) === 10 ? 10 : 5, idempotency_key: `compat-${randomUUID()}` } });
      return send(res, queued.status, { ...queued.data, schemaVersion: 2, reportStatus: 'queued' });
    } catch (error) { return safeError(res, error.status || 502, error.code || 'WEBSIGNAL_UNAVAILABLE', error.message || 'Website Intelligence is temporarily unavailable.'); }
  }
  if (pathname === '/api/website-intelligence/analyze' && method === 'POST') {
    const user = await currentUser(req, res);
    if (!user) return safeError(res, 401, 'AUTH_REQUIRED', 'Sign in to use AI interpretation. Your existing deterministic scan remains available.');
    const body = await readJson(req, 2_000);
    if (typeof body.url !== 'string' || !body.url.trim()) return safeError(res, 400, 'WEBSITE_REQUIRED', 'Enter a public website address to analyse.');
    if (body.pageLimit !== undefined && ![5, 10].includes(Number(body.pageLimit))) return safeError(res, 400, 'INVALID_PAGE_LIMIT', 'Choose a scan size of 5 or 10 pages.');
    try {
      const runWebsignal = services.websignalRequest || websignalRequest;
      const queued = await runWebsignal('/api/scans', user.id, { method: 'POST', body: { url: body.url, max_pages: Number(body.pageLimit) === 10 ? 10 : 5, idempotency_key: `compat-ai-${randomUUID()}` } });
      return send(res, queued.status, { ...queued.data, schemaVersion: 2, reportStatus: 'queued', aiStatus: aiConfigured() ? 'queued_with_scan' : 'not_configured' });
    } catch (error) { return safeError(res, error.status || 502, error.code || 'WEBSIGNAL_UNAVAILABLE', error.message || 'Website Intelligence is temporarily unavailable.'); }
  }
  const prospectMatch = pathname.match(/^\/api\/prospects\/([0-9a-f-]{36})$/i);
  if (prospectMatch && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(prospectMatch[1])) return safeError(res, 400, 'INVALID_ID', 'That record id is not valid.');
  if (prospectMatch && method === 'PATCH') {
    const body = await readJson(req);
    const changes = prospectInput(body, true);
    changes.updated_at = new Date().toISOString();
    const query = new URLSearchParams({ id: `eq.${prospectMatch[1]}`, user_id: `eq.${actor.id}`, select: '*' }).toString();
    const rows = await dbRequest('external_prospects', { method: 'PATCH', query, body: changes, prefer: 'return=representation' });
    return rows?.length ? send(res, 200, rows[0]) : safeError(res, 404, 'NOT_FOUND', 'This prospect could not be found.');
  }
  if (prospectMatch && method === 'DELETE') {
    await dbRequest('external_prospects', { method: 'DELETE', query: new URLSearchParams({ id: `eq.${prospectMatch[1]}`, user_id: `eq.${actor.id}` }).toString() });
    return send(res, 200, { deleted: true });
  }

  if (pathname === '/api/tasks' && method === 'GET') {
    const rows = await dbRequest('crm_tasks', { query: new URLSearchParams({ select: '*,external_prospects(business_name)', user_id: `eq.${actor.id}`, order: 'due_at.asc.nullslast,created_at.desc', limit: '500' }).toString() });
    return send(res, 200, rows);
  }
  if (pathname === '/api/tasks' && method === 'POST') {
    const body = await readJson(req);
    const title = requireText(body.title, 'Reminder', 240);
    const row = { title, prospect_id: optionalText(body.prospect_id, 36), due_at: optionalText(body.due_at, 10), done: false, user_id: actor.id };
    if (row.prospect_id && !/^[0-9a-f-]{36}$/i.test(row.prospect_id)) throw Object.assign(new Error('Choose a valid business.'), { status: 400, code: 'INVALID_ID' });
    if (row.prospect_id) {
      const owned = await dbRequest('external_prospects', { query: new URLSearchParams({ select: 'id', id: `eq.${row.prospect_id}`, user_id: `eq.${actor.id}`, limit: '1' }).toString() });
      if (!owned?.length) throw Object.assign(new Error('Choose one of your own businesses.'), { status: 400, code: 'INVALID_PROSPECT' });
    }
    const rows = await dbRequest('crm_tasks', { method: 'POST', body: row, prefer: 'return=representation' });
    return send(res, 201, rows?.[0] || null);
  }
  const taskMatch = pathname.match(/^\/api\/tasks\/([0-9a-f-]{36})$/i);
  if (taskMatch && method === 'PATCH') {
    const body = await readJson(req);
    const changes = {};
    if (body.title !== undefined) changes.title = requireText(body.title, 'Reminder', 240);
    if (body.done !== undefined) {
      if (typeof body.done !== 'boolean') throw Object.assign(new Error('Done must be true or false.'), { status: 400, code: 'INVALID_TASK_STATUS' });
      changes.done = body.done;
    }
    if (body.due_at !== undefined) changes.due_at = optionalText(body.due_at, 10);
    changes.updated_at = new Date().toISOString();
    const rows = await dbRequest('crm_tasks', { method: 'PATCH', query: new URLSearchParams({ id: `eq.${taskMatch[1]}`, user_id: `eq.${actor.id}`, select: '*' }).toString(), body: changes, prefer: 'return=representation' });
    return rows?.length ? send(res, 200, rows[0]) : safeError(res, 404, 'NOT_FOUND', 'This reminder could not be found.');
  }
  if (taskMatch && method === 'DELETE') {
    await dbRequest('crm_tasks', { method: 'DELETE', query: new URLSearchParams({ id: `eq.${taskMatch[1]}`, user_id: `eq.${actor.id}` }).toString() });
    return send(res, 200, { deleted: true });
  }

  if (pathname === '/api/search-presets' && method === 'GET') {
    const rows = await dbRequest('youtube_search_presets', { query: new URLSearchParams({ select: '*', user_id: `eq.${actor.id}`, order: 'created_at.desc', limit: '100' }).toString() });
    return send(res, 200, rows);
  }
  if (pathname === '/api/search-presets' && method === 'POST') {
    const body = await readJson(req);
    const row = {
      user_id: actor.id,
      name: requireText(body.name, 'Search name', 120),
      query: requireText(body.query, 'Search phrase', 200),
      filters: savedSearchFilters(body.filters),
      region_code: optionalText(body.region_code, 2)?.toUpperCase() || 'US',
      declared_country_code: optionalText(body.declared_country_code, 2)?.toUpperCase() || null,
      country_unknown_only: body.country_unknown_only === true,
      topic: optionalText(body.topic, 100),
      include_unknown: body.include_unknown !== false,
      exclude_declared_india: body.exclude_declared_india === true,
    };
    if (!/^[A-Z]{2}$/.test(row.region_code) || (row.declared_country_code && !/^[A-Z]{2}$/.test(row.declared_country_code))) throw Object.assign(new Error('Choose a valid country.'), { status: 400, code: 'INVALID_REGION' });
    const rows = await dbRequest('youtube_search_presets', { method: 'POST', body: row, prefer: 'return=representation' });
    return send(res, 201, rows?.[0] || null);
  }
  const presetMatch = pathname.match(/^\/api\/search-presets\/([0-9a-f-]{36})$/i);
  if (presetMatch && method === 'DELETE') {
    await dbRequest('youtube_search_presets', { method: 'DELETE', query: new URLSearchParams({ id: `eq.${presetMatch[1]}`, user_id: `eq.${actor.id}` }).toString() });
    return send(res, 200, { deleted: true });
  }

  return safeError(res, 404, 'NOT_FOUND', 'This API route does not exist.');
}

const PUBLIC_PAGES = new Map([
  ['/', 'home.html'], ['/features', 'features.html'], ['/youtube-discovery', 'youtube-discovery.html'],
  ['/website-intelligence', 'website-intelligence.html'], ['/about', 'about.html'], ['/contact', 'contact.html'],
  ['/faq', 'faq.html'], ['/privacy.html', 'privacy.html'], ['/data-use.html', 'data-use.html'], ['/terms.html', 'terms.html'],
]);
const PUBLIC_SITEMAP_PATHS = [...PUBLIC_PAGES.keys()];
const PUBLIC_BRAND_ASSETS = new Set(['leadsense-logo.png', 'leadsense-lockup.png', 'social-preview.png', 'favicon-32.png', 'favicon-180.png', 'favicon-192.png', 'favicon-512.png', 'site.webmanifest']);

function publicOrigin() {
  try {
    const configured = new URL(process.env.APP_URL || '');
    const productionHttps = process.env.NODE_ENV !== 'production' || configured.protocol === 'https:';
    if (productionHttps && ['http:', 'https:'].includes(configured.protocol) && configured.hostname && !configured.username && !configured.password) return configured.origin;
  } catch {}
  return 'https://leadsense-mvp.onrender.com';
}

function structuredDataFor(pathname, origin) {
  const canonical = `${origin}${pathname === '/' ? '/' : pathname}`;
  const data = [
    { '@context': 'https://schema.org', '@type': 'Organization', name: 'LeadSense', url: origin },
    { '@context': 'https://schema.org', '@type': 'WebSite', name: 'LeadSense', url: origin, description: 'Find creator opportunities and review public business websites.' },
    { '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'LeadSense', applicationCategory: 'BusinessApplication', operatingSystem: 'Web', url: origin, description: 'A workspace for YouTube creator discovery, public website reviews, and lead follow-up.' },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: origin }, ...(pathname === '/' ? [] : [{ '@type': 'ListItem', position: 2, name: pathname.slice(1).replace(/[-.]/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase()), item: canonical }])] },
  ];
  if (pathname === '/faq') {
    data.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [
      { '@type': 'Question', name: 'What is LeadSense?', acceptedAnswer: { '@type': 'Answer', text: 'LeadSense combines public creator discovery, public website reviews, and a workspace for organizing prospects and follow-ups.' } },
      { '@type': 'Question', name: 'Does LeadSense show private creator analytics?', acceptedAnswer: { '@type': 'Answer', text: 'No. Public creator search cannot show private audience retention or private channel analytics.' } },
      { '@type': 'Question', name: 'Can Website Intelligence access private pages?', acceptedAnswer: { '@type': 'Answer', text: 'No. Website Intelligence reviews public pages at the address you submit and cannot sign in to private areas.' } },
      { '@type': 'Question', name: 'Does LeadSense guarantee search results or business outcomes?', acceptedAnswer: { '@type': 'Answer', text: 'No. Public information may be incomplete or out of date. Review original sources and make your own decisions.' } },
    ] });
  }
  return data.map(item => `<script type="application/ld+json" nonce="{{CSP_NONCE}}">${JSON.stringify(item).replace(/</g, '\\u003c')}</script>`).join('');
}

function sitemapXml(origin) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${PUBLIC_SITEMAP_PATHS.map(route => `<url><loc>${origin}${route === '/' ? '/' : route}</loc></url>`).join('')}</urlset>`;
}

async function handle(req, res, services = {}) {
  res.securityHeaders = securityHeadersFor(req);
  const host = req.headers.host || 'localhost';
  let url;
  try { url = new URL(req.url || '/', `http://${host}`); }
  catch { return safeError(res, 400, 'BAD_URL', 'That request URL is not valid.'); }
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url, services);
    if (req.method !== 'GET' && req.method !== 'HEAD') return safeError(res, 405, 'METHOD_NOT_ALLOWED', 'This page only accepts GET requests.');
    const origin = publicOrigin();
    if (url.pathname === '/robots.txt') {
      const text = `User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /login\nDisallow: /signup\nDisallow: /index.html\nDisallow: /api/\nDisallow: /admin\nSitemap: ${origin}/sitemap.xml\n`;
      res.writeHead(200, { ...(res.securityHeaders || securityHeaders), 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      return res.end(req.method === 'HEAD' ? undefined : text);
    }
    if (url.pathname === '/sitemap.xml') {
      const xml = sitemapXml(origin);
      res.writeHead(200, { ...(res.securityHeaders || securityHeaders), 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      return res.end(req.method === 'HEAD' ? undefined : xml);
    }
    let requested = PUBLIC_PAGES.get(url.pathname);
    const privateApp = ['/app', '/login', '/signup', '/index.html'].includes(url.pathname);
    if (url.pathname === '/app' || url.pathname === '/index.html') {
      let user = null;
      try { user = await (services.currentUser || currentUser)(req, res); }
      catch { return safeError(res, 503, 'AUTH_PROVIDER_UNAVAILABLE', 'Sign-in is temporarily unavailable. Please try again shortly.'); }
      if (!user) {
        const next = `${url.pathname === '/index.html' ? '/app' : url.pathname}${url.search}`;
        res.writeHead(303, { ...(res.securityHeaders || securityHeaders), Location: `/login?next=${encodeURIComponent(next)}`, 'Cache-Control': 'no-store' });
        return res.end();
      }
      requested = 'index.html';
    } else if (url.pathname === '/login' || url.pathname === '/signup') {
      requested = 'auth-page.html';
    }
    if (url.pathname === '/favicon.ico') requested = 'favicon.ico';
    else if (url.pathname === '/favicon.svg') requested = 'favicon.svg';
    else if (url.pathname === '/site.webmanifest') requested = 'brand/site.webmanifest';
    else if (url.pathname.startsWith('/brand/')) {
      const asset = url.pathname.slice('/brand/'.length);
      if (PUBLIC_BRAND_ASSETS.has(asset)) requested = `brand/${asset}`;
    } else if (!requested && !privateApp) {
      const asset = decodeURIComponent(url.pathname.slice(1));
      if (!asset.includes('..') && !asset.includes('\\') && !asset.includes('/')) requested = asset;
    }
    if (!requested || requested.includes('..') || requested.includes('\\')) return safeError(res, 404, 'NOT_FOUND', 'This page was not found.');
    const filePath = path.join(WEB_ROOT, requested);
    let bytes;
    try { bytes = await readFile(filePath); }
    catch { return safeError(res, 404, 'NOT_FOUND', 'This page was not found.'); }
    const type = requested.endsWith('.html') ? 'text/html; charset=utf-8' : requested.endsWith('.css') ? 'text/css; charset=utf-8' : requested.endsWith('.js') || requested.endsWith('.mjs') ? 'text/javascript; charset=utf-8' : requested.endsWith('.svg') ? 'image/svg+xml' : requested.endsWith('.png') ? 'image/png' : requested.endsWith('.ico') ? 'image/x-icon' : requested.endsWith('.webmanifest') ? 'application/manifest+json; charset=utf-8' : 'application/octet-stream';
    let body = bytes;
    const isPrivateApp = privateApp;
    if (requested.endsWith('.html')) {
      const nonce = randomBytes(18).toString('base64');
      let html = bytes.toString('utf8').replaceAll('https://leadsense-mvp.onrender.com', origin);
      if (isPrivateApp) {
        if (!/<meta\s+name=["']robots["']/i.test(html)) html = html.replace('</head>', '  <meta name="robots" content="noindex,nofollow">\n</head>');
        html = html.replace('<script src="/auth.js"></script>', `<script nonce="${nonce}" src="/auth.js"></script>`);
      } else {
        const token = process.env.SEARCH_CONSOLE_VERIFICATION_TOKEN || '';
        const verify = /^[A-Za-z0-9_-]{10,120}$/.test(token) ? `<meta name="google-site-verification" content="${token}">` : '';
        html = html.replace('</head>', `${verify}<meta name="leadsense-analytics" content="consent-gated">${structuredDataFor(url.pathname, origin)}\n</head>`);
      }
      html = html.replaceAll('{{CSP_NONCE}}', nonce);
      const assetVersion = encodeURIComponent(process.env.RENDER_GIT_COMMIT || ASSET_VERSION);
      html = html.replace(/((?:src|href)=["'])(\/[^"'?]*\.(?:js|css))(["'])/g, (_, prefix, asset, quote) => prefix + asset + '?v=' + assetVersion + quote);
      body = Buffer.from(html);
      res.securityHeaders = securityHeadersFor(req, nonce);
    }
    const cacheControl = isPrivateApp || requested === 'auth.js' ? 'no-store' : requested.endsWith('.html') ? 'public, max-age=0, must-revalidate' : 'public, max-age=3600';
    const extra = isPrivateApp ? { 'X-Robots-Tag': 'noindex, nofollow' } : {};
    res.writeHead(200, { ...(res.securityHeaders || securityHeaders), 'Content-Type': type, 'Cache-Control': cacheControl, 'Content-Length': body.length, ...extra });
    if (req.method === 'HEAD') return res.end();
    return res.end(body);
  } catch (error) {
    const status = Number(error?.status) || 500;
    const code = error?.code || 'SERVER_ERROR';
    const message = status >= 500 && code === 'DATABASE_ERROR' ? 'The database is not responding. Check the Supabase setup and try again.' : (error?.message || 'Something went wrong. Try again.');
    if (status >= 500) {
      console.error(`[api] ${code}: ${message}`);
      if (url?.pathname.startsWith('/api/') && databaseConfigured()) await dbRequest('api_error_logs', { method: 'POST', body: { code: String(code).slice(0, 100), message: String(message).slice(0, 1000), path: url.pathname.slice(0, 200), status }, prefer: 'return=minimal' }).catch(() => {});
    }
    if (!res.headersSent) return safeError(res, status, code, message);
    return res.end();
  }
}

export function createAppServer(services = {}) {
  const server = http.createServer((req, res) => handle(req, res, services));
  server.headersTimeout = 15_000;
  server.requestTimeout = 20_000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = createAppServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`LeadSense listening on port ${PORT}. Database: ${databaseConfigured() ? 'configured' : 'not configured'}. YouTube: ${YOUTUBE_KEY ? 'configured' : 'not configured'}.`);
  });
}
