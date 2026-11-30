import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

const PAGE_LIMIT = 5;
const BYTE_LIMIT = 600_000;
const PAGE_TIMEOUT_MS = 3_500;
const TOTAL_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

function invalidWebsite(message = 'Enter a public website address starting with http:// or https://.') {
  return Object.assign(new Error(message), { status: 400, code: 'INVALID_WEBSITE_URL' });
}

function v4Number(address) {
  if (isIP(address) !== 4) return null;
  return address.split('.').reduce((result, part) => (result * 256) + Number(part), 0);
}

function inV4Range(address, base, bits) {
  const value = v4Number(address);
  const network = v4Number(base);
  if (value === null || network === null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((value & mask) >>> 0) === ((network & mask) >>> 0);
}

function ipv6Number(address) {
  let text = address.toLowerCase().split('%')[0];
  if (text.includes('.')) {
    const at = text.lastIndexOf(':');
    const embedded = text.slice(at + 1);
    const v4 = v4Number(embedded);
    if (v4 === null) return null;
    text = `${text.slice(0, at)}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8 || groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

function inV6Range(address, base, bits) {
  const value = ipv6Number(address);
  const network = ipv6Number(base);
  if (value === null || network === null) return false;
  const mask = ((1n << BigInt(bits)) - 1n) << BigInt(128 - bits);
  return (value & mask) === (network & mask);
}

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const blocked = [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
      ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
      ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
      ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
    ];
    return !blocked.some(([base, bits]) => inV4Range(address, base, bits));
  }
  if (family === 6) {
    // Only accept global unicast addresses. This excludes unspecified, loopback,
    // link-local, unique-local, multicast, IPv4-mapped, and translation ranges.
    if (!inV6Range(address, '2000::', 3)) return false;
    const blocked = [['2001:2::', 48], ['2001:10::', 28], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]];
    return !blocked.some(([base, bits]) => inV6Range(address, base, bits));
  }
  return false;
}

export function parseWebsiteUrl(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 500) throw invalidWebsite();
  let url;
  try { url = new URL(input.trim()); } catch { throw invalidWebsite(); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw invalidWebsite();
  if (url.port && url.port !== (url.protocol === 'https:' ? '443' : '80')) throw invalidWebsite('For safety, scans only use standard public website ports 80 and 443.');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw invalidWebsite('This address is not a public website.');
  url.hash = '';
  if (url.pathname.length > 1000) throw invalidWebsite();
  return url;
}

async function resolvePublic(url, lookup, timeoutMs) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literalFamily = isIP(host);
  let addresses;
  if (literalFamily) addresses = [{ address: host, family: literalFamily }];
  else {
    let timer;
    try {
      addresses = await Promise.race([
        lookup(host, { all: true, verbatim: true }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('Website DNS lookup timed out.'), { status: 504, code: 'WEBSITE_SCAN_TIMEOUT' })), timeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  }
  if (!addresses?.length || addresses.some(item => !isPublicAddress(item.address))) {
    throw Object.assign(new Error('The website resolves to a private or reserved network address, so LeadSense blocked the scan.'), { status: 400, code: 'BLOCKED_WEBSITE_ADDRESS' });
  }
  return addresses;
}

function requestOnce(url, addresses, timeoutMs) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    let size = 0;
    const chunks = [];
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const request = transport.request({
      protocol: url.protocol,
      hostname,
      servername: isIP(hostname) ? undefined : hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      agent: false,
      lookup: (_name, options, callback) => {
        if (options?.all) return callback(null, addresses);
        const first = addresses[0];
        return callback(null, first.address, first.family);
      },
      headers: {
        accept: 'text/html,application/xhtml+xml;q=0.9',
        'accept-encoding': 'identity',
        'user-agent': 'LeadSenseWebsiteResearch/1.0 (+public-page metadata scan)',
      },
    }, response => {
      const status = Number(response.statusCode || 0);
      const headers = response.headers;
      if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
        response.resume();
        return resolve({ status, headers, body: '' });
      }
      response.on('data', chunk => {
        size += chunk.length;
        if (size > BYTE_LIMIT) {
          request.destroy(Object.assign(new Error('This page is too large for a safe scan.'), { status: 413, code: 'WEBSITE_PAGE_TOO_LARGE' }));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ status, headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    const timeoutError = Object.assign(new Error('The website took too long to respond.'), { status: 504, code: 'WEBSITE_SCAN_TIMEOUT' });
    const deadlineTimer = setTimeout(() => request.destroy(timeoutError), timeoutMs);
    request.on('close', () => clearTimeout(deadlineTimer));
    request.setTimeout(timeoutMs, () => request.destroy(timeoutError));
    request.on('error', reject);
    request.end();
  });
}

async function safeGetHtml(input, { lookup = dnsLookup, request = requestOnce, timeoutMs = PAGE_TIMEOUT_MS } = {}) {
  let url = parseWebsiteUrl(String(input));
  const deadline = Date.now() + timeoutMs;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw Object.assign(new Error('The website took too long to respond.'), { status: 504, code: 'WEBSITE_SCAN_TIMEOUT' });
    const addresses = await resolvePublic(url, lookup, remainingMs);
    const response = await request(url, addresses, remainingMs);
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers?.location) {
      if (redirects === MAX_REDIRECTS) throw Object.assign(new Error('The website redirected too many times.'), { status: 422, code: 'WEBSITE_TOO_MANY_REDIRECTS' });
      try { url = parseWebsiteUrl(new URL(response.headers.location, url).toString()); }
      catch (error) { if (error.code) throw error; throw invalidWebsite('The website sent an invalid redirect.'); }
      continue;
    }
    const contentType = String(response.headers?.['content-type'] || '').toLowerCase();
    const contentEncoding = String(response.headers?.['content-encoding'] || 'identity').toLowerCase();
    if (response.status < 200 || response.status >= 300) return { url: url.toString(), status: response.status, html: '', error: `The page returned HTTP ${response.status}.` };
    if (!['', 'identity'].includes(contentEncoding)) return { url: url.toString(), status: response.status, html: '', error: 'The page used an unsupported compressed response.' };
    if (!/(text\/html|application\/xhtml\+xml)/.test(contentType)) return { url: url.toString(), status: response.status, html: '', error: 'This address did not return an HTML page.' };
    return { url: url.toString(), status: response.status, html: String(response.body || '') };
  }
  throw Object.assign(new Error('The website could not be reached safely.'), { status: 422, code: 'WEBSITE_SCAN_FAILED' });
}

function decodeEntities(text) {
  return String(text || '').replace(/&(?:amp|lt|gt|quot|apos|nbsp);|&#(?:x[\da-f]+|\d+);/gi, entity => {
    const known = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };
    if (known[entity.toLowerCase()] !== undefined) return known[entity.toLowerCase()];
    const code = entity.startsWith('&#x') || entity.startsWith('&#X') ? Number.parseInt(entity.slice(3, -1), 16) : Number.parseInt(entity.slice(2, -1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

function textContent(html) {
  return decodeEntities(html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
}

function attribute(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
}

function metadata(html, pageUrl) {
  const title = textContent(html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] || '').slice(0, 200);
  const descriptionTag = html.match(/<meta\b[^>]*\bname\s*=\s*(?:"description"|'description'|description)[^>]*>/i)?.[0] || '';
  const viewportTag = html.match(/<meta\b[^>]*\bname\s*=\s*(?:"viewport"|'viewport'|viewport)[^>]*>/i)?.[0] || '';
  const description = attribute(descriptionTag, 'content').slice(0, 300);
  const viewport = attribute(viewportTag, 'content').slice(0, 200);
  const h1 = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)].map(match => textContent(match[1])).filter(Boolean).slice(0, 5);
  const forms = [...html.matchAll(/<form\b[^>]*>/gi)].length;
  const cta = [...html.matchAll(/<(?:a|button)\b[^>]*>([\s\S]*?)<\/(?:a|button)\s*>/gi)]
    .map(match => textContent(match[1]).toLowerCase())
    .filter(text => text && /\b(contact|book|schedule|request|quote|get started|start now|call|buy|shop|sign up|subscribe|demo)\b/.test(text))
    .slice(0, 5);
  const links = [];
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = attribute(match[0], 'href');
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript|data):/i.test(href)) continue;
    try {
      const link = new URL(href, pageUrl);
      if (!['http:', 'https:'].includes(link.protocol)) continue;
      link.hash = '';
      if (link.origin !== pageUrl.origin || link.search || /\.(?:pdf|jpe?g|png|gif|webp|svg|zip|mp[34]|css|js)(?:$|\?)/i.test(link.pathname)) continue;
      if (!links.some(existing => existing.href === link.href)) links.push({ href: link.href, text: textContent(match[0]).slice(0, 80) });
    } catch { /* Skip malformed links. */ }
  }
  return { url: pageUrl.toString(), status: 200, title, description, viewport, h1, formCount: forms, callsToAction: cta, internalLinks: links };
}

function finding(id, status, summary, sourceUrl, evidence = '') {
  return { id, status, summary, sourceUrl, evidence };
}

export async function scanWebsite(input, options = {}) {
  const startedAt = Date.now();
  const startUrl = parseWebsiteUrl(input);
  const seen = new Set();
  const pending = [startUrl];
  const pages = [];
  let crawlTruncated = false;
  while (pending.length && pages.length < PAGE_LIMIT && Date.now() - startedAt < TOTAL_TIMEOUT_MS) {
    const pageUrl = pending.shift();
    const key = pageUrl.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    const result = await safeGetHtml(pageUrl, { ...options, timeoutMs: Math.min(options.timeoutMs || PAGE_TIMEOUT_MS, TOTAL_TIMEOUT_MS - (Date.now() - startedAt)) });
    if (!result.html) {
      pages.push({ url: result.url, status: result.status, error: result.error });
      continue;
    }
    const page = metadata(result.html, new URL(result.url));
    page.status = result.status;
    pages.push(page);
    if (pages.length >= PAGE_LIMIT) continue;
    const candidates = page.internalLinks
      .map(link => ({ ...link, url: new URL(link.href) }))
      .filter(link => !seen.has(link.url.toString()))
      .sort((a, b) => Number(/contact|about|service|solution|pricing|work|team/i.test(b.url.pathname)) - Number(/contact|about|service|solution|pricing|work|team/i.test(a.url.pathname)));
    const availableSlots = Math.max(0, PAGE_LIMIT - pages.length - pending.length);
    if (candidates.length > availableSlots) crawlTruncated = true;
    for (const link of candidates.slice(0, availableSlots)) {
      pending.push(link.url);
    }
  }

  const home = pages.find(page => page.url === startUrl.toString()) || pages[0];
  if (!home || home.error) throw Object.assign(new Error(home?.error || 'LeadSense could not read a public HTML page at this address.'), { status: 422, code: 'WEBSITE_SCAN_FAILED' });
  const allPages = pages.filter(page => !page.error);
  const checks = [];
  const finalHomeUrl = new URL(home.url);
  checks.push(finding('secure_connection', finalHomeUrl.protocol === 'https:' ? 'clear' : 'finding', finalHomeUrl.protocol === 'https:' ? 'The scanned home page uses HTTPS.' : 'The scanned home page uses HTTP instead of HTTPS.', home.url));
  checks.push(finding('page_title', home.title ? 'clear' : 'finding', home.title ? 'A page title is present.' : 'The home page does not include a page title.', home.url, home.title || 'No title tag found.'));
  checks.push(finding('meta_description', home.description ? 'clear' : 'finding', home.description ? 'A search description is present.' : 'The home page does not include a meta description.', home.url, home.description || 'No description tag found.'));
  checks.push(finding('main_heading', home.h1.length ? 'clear' : 'finding', home.h1.length ? `Found ${home.h1.length} main heading${home.h1.length === 1 ? '' : 's'} on the home page.` : 'No main heading was found on the home page.', home.url, home.h1.join(' · ') || 'No H1 heading found.'));
  checks.push(finding('mobile_viewport', home.viewport ? 'clear' : 'finding', home.viewport ? 'The home page declares a mobile viewport.' : 'The home page does not declare a mobile viewport.', home.url, home.viewport || 'No viewport meta tag found.'));
  const isContactPath = url => /contact|inquiry|enquir|booking|appointment/i.test(new URL(url).pathname);
  const hasContactPath = allPages.some(page => isContactPath(page.url) || page.internalLinks?.some(link => isContactPath(link.href)));
  const contactFormCount = allPages.reduce((sum, page) => sum + (page.formCount || 0), 0);
  const contactStatus = pending.length > 0 || crawlTruncated ? 'not_checked' : (hasContactPath || contactFormCount ? 'clear' : 'finding');
  const contactSummary = hasContactPath ? 'A contact-related page or link was found; check that it works and supports your outreach.' : contactFormCount ? 'A form was found, but the scanner cannot confirm what the form is for.' : 'No contact-related page, link, or form was found in the pages scanned.';
  checks.push(finding('contact_route', contactStatus, contactStatus === 'not_checked' ? 'The scan could not check every selected contact page.' : contactSummary, home.url, `${contactFormCount} form(s); ${hasContactPath ? 'contact-related page or link found' : 'no contact-related page or link found'}.`));
  const hasCta = allPages.some(page => page.callsToAction?.length);
  checks.push(finding('call_to_action', hasCta ? 'clear' : 'finding', hasCta ? 'A call-to-action link or button was found.' : 'No common call-to-action wording was found in scanned pages.', home.url, allPages.flatMap(page => page.callsToAction || []).join(' · ') || 'No common CTA text found.'));
  const failedPages = pages.filter(page => page.error);
  checks.push(finding('priority_pages', failedPages.length ? 'finding' : 'clear', failedPages.length ? `${failedPages.length} selected internal page(s) returned an error.` : `Scanned ${allPages.length} public page(s) without an HTTP error.`, home.url, failedPages.map(page => `${page.url}: ${page.error}`).join(' · ') || 'No selected page errors.'));
  return {
    schemaVersion: 1,
    scannedAt: new Date().toISOString(),
    targetUrl: startUrl.toString(),
    pagesScanned: allPages.length,
    pageLimit: PAGE_LIMIT,
    findings: checks,
    pages: allPages.map(page => ({ url: page.url, status: page.status, title: page.title, description: page.description, headings: page.h1, formCount: page.formCount, callsToAction: page.callsToAction })),
    notice: 'This limited HTML scan shows visible technical signals, not proof of poor quality or buying interest. It does not measure speed, execute JavaScript, inspect private pages, or collect contact details.',
  };
}
