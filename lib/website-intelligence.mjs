import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

const DEFAULT_PAGE_LIMIT = 5;
const MAX_PAGE_LIMIT = 10;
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
    const startedAt = Date.now();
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
        return resolve({ status, headers, body: '', durationMs: Date.now() - startedAt, bytes: 0 });
      }
      response.on('data', chunk => {
        size += chunk.length;
        if (size > BYTE_LIMIT) {
          request.destroy(Object.assign(new Error('This page is too large for a safe scan.'), { status: 413, code: 'WEBSITE_PAGE_TOO_LARGE' }));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({ status, headers, body: body.toString('utf8'), durationMs: Date.now() - startedAt, bytes: size });
      });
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
    if (response.status < 200 || response.status >= 300) return { url: url.toString(), status: response.status, html: '', headers: response.headers || {}, durationMs: response.durationMs || 0, bytes: response.bytes || 0, error: `The page returned HTTP ${response.status}.` };
    if (!['', 'identity'].includes(contentEncoding)) return { url: url.toString(), status: response.status, html: '', headers: response.headers || {}, durationMs: response.durationMs || 0, bytes: response.bytes || 0, error: 'The page used an unsupported compressed response.' };
    if (!/(text\/html|application\/xhtml\+xml)/.test(contentType)) return { url: url.toString(), status: response.status, html: '', headers: response.headers || {}, durationMs: response.durationMs || 0, bytes: response.bytes || 0, error: 'This address did not return an HTML page.' };
    return { url: url.toString(), status: response.status, html: String(response.body || ''), headers: response.headers || {}, durationMs: response.durationMs || 0, bytes: response.bytes || 0 };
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

function metadata(html, pageUrl, responseHeaders = {}) {
  const title = textContent(html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] || '').slice(0, 200);
  const descriptionTag = html.match(/<meta\b[^>]*\bname\s*=\s*(?:"description"|'description'|description)[^>]*>/i)?.[0] || '';
  const viewportTag = html.match(/<meta\b[^>]*\bname\s*=\s*(?:"viewport"|'viewport'|viewport)[^>]*>/i)?.[0] || '';
  const description = attribute(descriptionTag, 'content').slice(0, 300);
  const viewport = attribute(viewportTag, 'content').slice(0, 200);
  const h1 = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)].map(match => textContent(match[1])).filter(Boolean).slice(0, 5);
  const forms = [...html.matchAll(/<form\b[^>]*>/gi)];
  const images = [...html.matchAll(/<img\b[^>]*>/gi)];
  const anchors = [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi)];
  const fields = [...html.matchAll(/<(?:input|select|textarea)\b[^>]*>/gi)].filter(match => !/\btype\s*=\s*["']?(?:hidden|submit|button|reset|image)\b/i.test(match[0]));
  const explicitlyLabelledFields = fields.filter(field => {
    const id = attribute(field[0], 'id');
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const explicitLabel = Boolean(id && new RegExp(`<label\\b[^>]*\\bfor\\s*=\\s*["']${escapedId}["']`, 'i').test(html));
    const wrappedLabel = [...html.matchAll(/<label\b[^>]*>[\s\S]*?<\/label\s*>/gi)].some(label => label[0].includes(field[0]));
    return explicitLabel || wrappedLabel || /\baria-label\s*=|\baria-labelledby\s*=/i.test(field[0]);
  }).length;
  const canonical = [...html.matchAll(/<link\b[^>]*>/gi)].find(match => /\brel\s*=\s*["']?canonical\b/i.test(match[0]));
  const openGraph = html.match(/<meta\b[^>]*\bproperty\s*=\s*["']?og:title\b[^>]*>/i)?.[0] || '';
  const robots = html.match(/<meta\b[^>]*\bname\s*=\s*["']?robots\b[^>]*>/i)?.[0] || '';
  const generator = html.match(/<meta\b[^>]*\bname\s*=\s*["']?generator\b[^>]*>/i)?.[0] || '';
  const securityHeaderNames = ['strict-transport-security', 'content-security-policy', 'x-content-type-options', 'referrer-policy', 'permissions-policy'];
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
  const htmlText = html.toLowerCase();
  const technologies = [];
  const generatorName = attribute(generator, 'content');
  if (generatorName) technologies.push({ name: generatorName.slice(0, 80), evidence: 'Generator meta tag' });
  for (const [name, pattern, evidence] of [
    ['WordPress', /(?:wp-content|wp-includes)\//, 'WordPress asset path'],
    ['Shopify', /cdn\.shopify\.com|shopify-section/, 'Shopify asset or section marker'],
    ['Wix', /static\.wixstatic\.com|wix-code/, 'Wix asset marker'],
    ['Squarespace', /static1\.squarespace\.com|squarespace-cdn/, 'Squarespace asset marker'],
    ['Webflow', /webflow\.com|w-webflow/, 'Webflow asset marker'],
    ['Google Analytics', /google-analytics\.com|googletagmanager\.com\/gtag/, 'Analytics script reference'],
  ]) if (pattern.test(htmlText) && !technologies.some(item => item.name === name)) technologies.push({ name, evidence });
  const canonicalUrl = canonical ? attribute(canonical[0], 'href') : '';
  let canonicalValid = false;
  try { canonicalValid = Boolean(canonicalUrl && new URL(canonicalUrl, pageUrl).origin === pageUrl.origin); } catch { /* Invalid canonical URL. */ }
  const presentSecurityHeaders = securityHeaderNames.filter(name => responseHeaders[name]);
  return {
    url: pageUrl.toString(), status: 200, title, description, viewport, h1,
    formCount: forms.length, imageCount: images.length,
    imagesMissingAlt: images.filter(image => !/\balt\s*=\s*["'][^"']*["']/i.test(image[0])).length,
    emptyLinkText: anchors.filter(anchor => !textContent(anchor[1]) && !attribute(anchor[0], 'aria-label') && !attribute(anchor[0], 'title') && !/<img\b[^>]*\balt\s*=\s*["'][^"']+[^>]*>/i.test(anchor[1])).length,
    formFieldCount: fields.length, labelledFormFieldCount: explicitlyLabelledFields,
    callsToAction: cta, canonicalPresent: Boolean(canonical), canonicalValid, openGraphPresent: Boolean(openGraph),
    robotsDirective: attribute(robots, 'content').slice(0, 120), technologies,
    externalScriptCount: [...html.matchAll(/<script\b[^>]*\bsrc\s*=/gi)].length,
    stylesheetCount: [...html.matchAll(/<link\b[^>]*\brel\s*=\s*["']?stylesheet\b/gi)].length,
    securityHeadersPresent: presentSecurityHeaders,
    internalLinks: links,
  };
}

function finding(id, status, summary, sourceUrl, evidence = '', category = 'general', severity = 'info') {
  return { id, status, summary, sourceUrl, evidence, category, severity };
}

export async function scanWebsite(input, options = {}) {
  const startedAt = Date.now();
  const pageLimit = options.pageLimit === 10 ? MAX_PAGE_LIMIT : DEFAULT_PAGE_LIMIT;
  const startUrl = parseWebsiteUrl(input);
  const seen = new Set();
  const pending = [startUrl];
  const pages = [];
  let crawlTruncated = false;
  while (pending.length && pages.length < pageLimit && Date.now() - startedAt < TOTAL_TIMEOUT_MS) {
    const pageUrl = pending.shift();
    const key = pageUrl.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    const result = await safeGetHtml(pageUrl, { ...options, timeoutMs: Math.min(options.timeoutMs || PAGE_TIMEOUT_MS, TOTAL_TIMEOUT_MS - (Date.now() - startedAt)) });
    if (!result.html) {
      pages.push({ url: result.url, status: result.status, error: result.error });
      continue;
    }
    const page = metadata(result.html, new URL(result.url), result.headers);
    page.status = result.status;
    page.responseMs = result.durationMs;
    page.htmlBytes = result.bytes;
    pages.push(page);
    if (pages.length >= pageLimit) continue;
    const candidates = page.internalLinks
      .map(link => ({ ...link, url: new URL(link.href) }))
      .filter(link => !seen.has(link.url.toString()))
      .sort((a, b) => Number(/contact|about|service|solution|pricing|work|team/i.test(b.url.pathname)) - Number(/contact|about|service|solution|pricing|work|team/i.test(a.url.pathname)));
    const availableSlots = Math.max(0, pageLimit - pages.length - pending.length);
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
  checks.push(finding('secure_connection', finalHomeUrl.protocol === 'https:' ? 'clear' : 'finding', finalHomeUrl.protocol === 'https:' ? 'The scanned home page uses HTTPS.' : 'The scanned home page uses HTTP instead of HTTPS.', home.url, finalHomeUrl.protocol, 'security', finalHomeUrl.protocol === 'https:' ? 'info' : 'high'));
  checks.push(finding('page_title', home.title ? (home.title.length > 65 ? 'review' : 'clear') : 'finding', home.title ? (home.title.length > 65 ? 'A page title is present but longer than a common search-result display.' : 'A page title is present.') : 'The home page does not include a page title.', home.url, home.title || 'No title tag found.', 'seo', home.title ? 'low' : 'medium'));
  checks.push(finding('meta_description', home.description ? (home.description.length > 170 ? 'review' : 'clear') : 'finding', home.description ? (home.description.length > 170 ? 'A search description is present but longer than a common search-result display.' : 'A search description is present.') : 'The home page does not include a meta description.', home.url, home.description || 'No description tag found.', 'seo', home.description ? 'low' : 'medium'));
  checks.push(finding('main_heading', home.h1.length === 1 ? 'clear' : home.h1.length === 0 ? 'finding' : 'review', home.h1.length === 1 ? 'One main heading was found on the home page.' : home.h1.length === 0 ? 'No main heading was found on the home page.' : `Found ${home.h1.length} main headings on the home page; review the page hierarchy.`, home.url, home.h1.join(' · ') || 'No H1 heading found.', 'seo', home.h1.length === 0 ? 'medium' : home.h1.length === 1 ? 'info' : 'low'));
  checks.push(finding('mobile_viewport', home.viewport ? 'clear' : 'finding', home.viewport ? 'The home page declares a mobile viewport.' : 'The home page does not declare a mobile viewport.', home.url, home.viewport || 'No viewport meta tag found.', 'mobile', home.viewport ? 'info' : 'medium'));
  checks.push(finding('canonical_url', !home.canonicalPresent ? 'review' : home.canonicalValid ? 'clear' : 'finding', !home.canonicalPresent ? 'No canonical URL was found; check whether this site needs one.' : home.canonicalValid ? 'A same-site canonical URL is present.' : 'The canonical URL points to another origin or is invalid.', home.url, home.canonicalPresent ? 'Canonical link found.' : 'No canonical link found.', 'seo', home.canonicalPresent && home.canonicalValid ? 'info' : 'low'));
  checks.push(finding('social_preview', home.openGraphPresent ? 'clear' : 'review', home.openGraphPresent ? 'An Open Graph title is present for social sharing previews.' : 'No Open Graph title was found in the home page HTML.', home.url, home.openGraphPresent ? 'og:title found.' : 'No og:title found.', 'seo', home.openGraphPresent ? 'info' : 'low'));
  const images = allPages.reduce((sum, page) => sum + (page.imageCount || 0), 0);
  const missingImageAlt = allPages.reduce((sum, page) => sum + (page.imagesMissingAlt || 0), 0);
  checks.push(finding('image_alternatives', missingImageAlt ? 'review' : 'clear', images ? `${missingImageAlt} of ${images} scanned image(s) lack an alt attribute.` : 'No images were found in the scanned page HTML.', home.url, `${images} image(s); ${missingImageAlt} without alt text.`, 'accessibility', missingImageAlt ? 'low' : 'info'));
  const emptyLinks = allPages.reduce((sum, page) => sum + (page.emptyLinkText || 0), 0);
  checks.push(finding('link_names', emptyLinks ? 'review' : 'clear', emptyLinks ? `${emptyLinks} scanned link(s) have no visible text or accessible name.` : 'Scanned links have visible text or an accessible name.', home.url, `${emptyLinks} unnamed link(s) detected.`, 'accessibility', emptyLinks ? 'medium' : 'info'));
  const formFields = allPages.reduce((sum, page) => sum + (page.formFieldCount || 0), 0);
  const labelledFields = allPages.reduce((sum, page) => sum + (page.labelledFormFieldCount || 0), 0);
  checks.push(finding('form_labels', formFields && labelledFields < formFields ? 'review' : 'clear', formFields ? `${labelledFields} of ${formFields} scanned form field(s) have a detectable label.` : 'No form fields were found in the scanned page HTML.', home.url, `${formFields} field(s); ${labelledFields} with a detectable label.`, 'accessibility', formFields && labelledFields < formFields ? 'medium' : 'info'));
  const isContactPath = url => /contact|inquiry|enquir|booking|appointment/i.test(new URL(url).pathname);
  const hasContactPath = allPages.some(page => isContactPath(page.url) || page.internalLinks?.some(link => isContactPath(link.href)));
  const contactFormCount = allPages.reduce((sum, page) => sum + (page.formCount || 0), 0);
  const contactStatus = pending.length > 0 || crawlTruncated ? 'not_checked' : (hasContactPath || contactFormCount ? 'clear' : 'finding');
  const contactSummary = hasContactPath ? 'A contact-related page or link was found; check that it works and supports your outreach.' : contactFormCount ? 'A form was found, but the scanner cannot confirm what the form is for.' : 'No contact-related page, link, or form was found in the pages scanned.';
  checks.push(finding('contact_route', contactStatus, contactStatus === 'not_checked' ? 'The scan could not check every selected contact page.' : contactSummary, home.url, `${contactFormCount} form(s); ${hasContactPath ? 'contact-related page or link found' : 'no contact-related page or link found'}.`, 'conversion', contactStatus === 'finding' ? 'medium' : 'info'));
  const hasCta = allPages.some(page => page.callsToAction?.length);
  checks.push(finding('call_to_action', hasCta ? 'clear' : 'review', hasCta ? 'A call-to-action link or button was found.' : 'No common call-to-action wording was detected in scanned pages; the site may use different wording.', home.url, allPages.flatMap(page => page.callsToAction || []).join(' · ') || 'No common CTA text found.', 'conversion', hasCta ? 'info' : 'low'));
  const failedPages = pages.filter(page => page.error);
  checks.push(finding('priority_pages', failedPages.length ? 'finding' : crawlTruncated ? 'not_checked' : 'clear', failedPages.length ? `${failedPages.length} selected internal page(s) returned an error.` : crawlTruncated ? `Scanned ${allPages.length} page(s). More internal links were found than this scan could check.` : `Scanned ${allPages.length} public page(s) without an HTTP error.`, home.url, failedPages.map(page => `${page.url}: ${page.error}`).join(' · ') || (crawlTruncated ? 'Some discovered pages were left unvisited by the page limit.' : 'No selected page errors.'), 'maintenance', failedPages.length ? 'medium' : 'info'));
  const securityHeaders = home.securityHeadersPresent || [];
  checks.push(finding('security_headers', securityHeaders.length >= 3 ? 'clear' : 'review', `${securityHeaders.length} of 5 common browser security headers were detected.`, home.url, securityHeaders.join(', ') || 'No checked security headers detected.', 'security', securityHeaders.length >= 3 ? 'info' : 'low'));
  const measuredPages = allPages.filter(page => Number.isFinite(page.responseMs));
  const averageResponseMs = measuredPages.length ? Math.round(measuredPages.reduce((sum, page) => sum + page.responseMs, 0) / measuredPages.length) : null;
  checks.push(finding('response_observation', 'clear', averageResponseMs === null ? 'Response timing was not available.' : `Average HTML response time was about ${averageResponseMs} ms across ${measuredPages.length} page(s).`, home.url, 'This is server response timing only, not full page-load or Core Web Vitals.', 'performance', 'info'));

  const opportunityRules = [
    { id: 'seo_review', label: 'Search foundations', service: 'On-page SEO and website content', signals: ['page_title', 'meta_description', 'main_heading', 'canonical_url', 'social_preview'], relevance: 0.95, why: 'A specialist could review the page titles, descriptions, heading structure, and sharing metadata observed in this scan.', implication: 'These page elements help visitors and search engines understand the pages. This scan does not show search rankings or traffic.' },
    { id: 'mobile_review', label: 'Mobile experience', service: 'Responsive web design', signals: ['mobile_viewport'], relevance: 0.9, why: 'A front-end specialist could check how this site behaves on a phone and correct the missing viewport declaration if needed.', implication: 'Without a mobile viewport, browsers may show a zoomed-out layout. This scan did not render the site on a phone.' },
    { id: 'accessibility_review', label: 'Accessibility basics', service: 'Accessibility and front-end improvements', signals: ['image_alternatives', 'link_names', 'form_labels'], relevance: 0.8, why: 'A developer could review image descriptions, link names, and form labels on the pages checked.', implication: 'Missing accessible names can make some page controls harder to understand with assistive technology.' },
    { id: 'conversion_review', label: 'Enquiry path', service: 'Landing pages and enquiry flow', signals: ['contact_route', 'call_to_action'], relevance: 0.9, why: 'A landing-page or web specialist could review the contact path and calls to action visible in the scan.', implication: 'A clear next step may help visitors contact the business. No conversion or enquiry data was available.' },
    { id: 'site_maintenance', label: 'Page maintenance', service: 'Website repair and maintenance', signals: ['priority_pages'], relevance: 0.85, why: 'A developer could check the selected pages that returned an HTTP error.', implication: 'An unavailable selected page can interrupt a visitor. The scan only checked the listed pages.' },
    { id: 'security_basics', label: 'Security configuration', service: 'HTTPS and security configuration', signals: ['secure_connection', 'security_headers'], relevance: 0.85, why: 'A hosting or web specialist could review the observed HTTPS and browser security headers.', implication: 'These settings help browsers establish secure connections and handle pages more safely.' },
  ];
  const severityPoints = { low: 25, medium: 50, high: 75, critical: 100 };
  const relevanceByRule = Object.fromEntries(opportunityRules.map(rule => [rule.id, rule.relevance]));
  const opportunities = opportunityRules.map(rule => {
    const evidence = checks.filter(check => rule.signals.includes(check.id) && ['finding', 'review'].includes(check.status));
    if (!evidence.length) return null;
    const points = evidence.map(item => (severityPoints[item.severity] || 25) * (item.status === 'review' ? 0.6 : 1));
    const problemSeverity = 0.6 * Math.max(...points) + 0.4 * (points.reduce((sum, value) => sum + value, 0) / points.length);
    const evidenceConfidence = 100 * evidence.reduce((sum, item) => sum + (item.status === 'finding' ? 1 : 0.7), 0) / evidence.length;
    const coverage = Math.min(1, evidence.length / Math.max(1, rule.signals.length));
    const serviceRelevance = rule.relevance * 100 * (0.75 + 0.25 * coverage);
    const pageCoverage = 1 / Math.max(1, allPages.length);
    const scopeOfImpact = 100 * (0.7 * pageCoverage + 0.3 * Math.min(1, evidence.length / 4));
    const score = Math.round(100 * (0.30 * problemSeverity + 0.30 * evidenceConfidence + 0.25 * serviceRelevance + 0.15 * scopeOfImpact)) / 100;
    return {
      id: rule.id, label: rule.label, service: rule.service, why: rule.why,
      confirmedProblem: evidence.map(item => item.summary).join(' '),
      inferredImplication: rule.implication,
      potentialOpportunity: rule.service,
      evidenceIds: evidence.map(item => item.id),
      evidence: evidence.map(item => ({ id: item.id, summary: item.summary, status: item.status, severity: item.severity, sourceUrl: item.sourceUrl })),
      score,
      tier: score >= 80 ? 'High-priority opportunity' : score >= 60 ? 'Good opportunity' : score >= 40 ? 'Moderate opportunity' : 'Low-priority opportunity',
      scoreDimensions: {
        problemSeverity: { value: Math.round(problemSeverity), weight: 0.30, explanation: 'Severity of the observed signals; review-only signals count at 60%.' },
        evidenceConfidence: { value: Math.round(evidenceConfidence), weight: 0.30, explanation: 'Direct page observations score higher than heuristic review signals.' },
        serviceRelevance: { value: Math.round(serviceRelevance), weight: 0.25, explanation: `${evidence.length} of ${rule.signals.length} signal types for this service were observed.` },
        scopeOfImpact: { value: Math.round(scopeOfImpact), weight: 0.15, explanation: `Signals were observed across ${evidence.length} check(s) and ${allPages.length} scanned page(s).` },
      },
      intent: 'Unverified. This scan does not show that the site owner wants to buy a service.',
    };
  }).filter(Boolean);
  opportunities.sort((a, b) => b.score - a.score);
  opportunities.forEach((item, index) => { item.rank = index + 1; });
  const siteOpportunityScore = opportunities.length
    ? Math.round(100 * (0.6 * opportunities[0].score + 0.4 * opportunities.slice(0, 3).reduce((sum, item) => sum + item.score, 0) / Math.min(3, opportunities.length))) / 100
    : 0;
  const technologies = [...new Map(allPages.flatMap(page => page.technologies || []).map(item => [item.name, item])).values()];
  return {
    schemaVersion: 1,
    scannedAt: new Date().toISOString(),
    targetUrl: startUrl.toString(),
    pagesScanned: allPages.length,
    pageLimit,
    scanDurationMs: Date.now() - startedAt,
    findings: checks,
    opportunities,
    siteOpportunityScore,
    technologies,
    performance: { averageHtmlResponseMs: averageResponseMs, htmlBytes: allPages.reduce((sum, page) => sum + (page.htmlBytes || 0), 0), note: 'Timing and size cover HTML responses only. They are not full page-weight, rendered speed, or Core Web Vitals.' },
    pages: allPages.map(page => ({ url: page.url, status: page.status, title: page.title, description: page.description, headings: page.h1, formCount: page.formCount, callsToAction: page.callsToAction, htmlBytes: page.htmlBytes || 0, responseMs: page.responseMs || 0 })),
    notice: 'This bounded HTML scan reports observable signals, not proof of poor quality or buying interest. Service ideas are not evidence of intent. It does not execute JavaScript, inspect private pages, collect contact details, or measure full page speed/Core Web Vitals.',
  };
}
