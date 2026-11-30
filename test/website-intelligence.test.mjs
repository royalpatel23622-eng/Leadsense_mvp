import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress, parseWebsiteUrl, scanWebsite } from '../lib/website-intelligence.mjs';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const html = (body, title = 'Small business') => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: `<!doctype html><html><head><title>${title}</title><meta name="description" content="A local service company"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>${body}</body></html>` });

test('website scanner accepts public HTTP URLs and blocks unsafe protocols, credentials, ports, and local names', () => {
  assert.equal(parseWebsiteUrl('https://example.com/path#section').toString(), 'https://example.com/path');
  for (const url of ['file:///etc/passwd', 'ftp://example.com', 'https://user:pass@example.com', 'http://localhost', 'http://printer.local', 'https://example.com:8443']) {
    assert.throws(() => parseWebsiteUrl(url), { code: 'INVALID_WEBSITE_URL' });
  }
});

test('scanner IP guard rejects private, local, reserved, and IPv4-mapped addresses', () => {
  for (const address of ['0.0.0.0', '10.0.0.2', '100.64.1.2', '127.0.0.1', '169.254.1.2', '172.16.0.1', '192.168.1.1', '198.18.0.1', '203.0.113.7', '224.0.0.1', '::', '::1', 'fc00::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '2001:db8::1']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '93.184.216.34', '2001:4860:4860::8888']) assert.equal(isPublicAddress(address), true, address);
});

test('scanner checks the resolved address before every redirect and blocks private destinations', async () => {
  const requests = [];
  const lookup = async host => host === 'public.example' ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }];
  const request = async url => {
    requests.push(url.hostname);
    return { status: 302, headers: { location: 'http://internal.example/admin' }, body: '' };
  };
  await assert.rejects(scanWebsite('https://public.example', { lookup, request }), { code: 'BLOCKED_WEBSITE_ADDRESS' });
  assert.deepEqual(requests, ['public.example']);
});

test('scanner follows a small set of same-origin pages and returns observable website findings only', async () => {
  const requested = [];
  const request = async url => {
    requested.push(url.pathname);
    if (url.pathname === '/contact') return { status: 404, headers: { 'content-type': 'text/html' }, body: '' };
    if (url.pathname === '/') return html('<h1>Welcome</h1><a href="/contact">Contact us</a><a href="/about">About</a><a href="https://outside.example/contact">External</a><form></form><a href="/book">Book a call</a>');
    return html('<h1>About the company</h1>');
  };
  const result = await scanWebsite('https://public.example', { lookup: publicLookup, request });
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.pagesScanned, 3);
  assert.deepEqual(requested, ['/', '/contact', '/about', '/book']);
  assert.ok(result.findings.some(item => item.id === 'mobile_viewport' && item.status === 'clear'));
  assert.ok(result.findings.some(item => item.id === 'contact_route' && item.status === 'clear'));
  assert.ok(result.findings.some(item => item.id === 'image_alternatives' && item.category === 'accessibility'));
  assert.ok(Array.isArray(result.opportunities));
  assert.ok(result.performance);
  assert.ok(result.findings.some(item => item.id === 'priority_pages' && item.status === 'finding'));
  assert.equal(result.pages.some(page => page.url.includes('outside.example')), false);
  assert.match(result.notice, /measure full page speed/i);
  assert.equal(JSON.stringify(result).includes('<form>'), false);
});

test('scanner limits the crawl to five pages and does not follow off-site or executable links', async () => {
  const requested = [];
  const request = async url => {
    requested.push(url.pathname);
    const links = Array.from({ length: 10 }, (_, index) => `<a href="/page-${index + 1}">Page ${index + 1}</a>`).join('') + '<a href="javascript:alert(1)">Bad</a>';
    return html(`<h1>Home</h1>${links}`);
  };
  const result = await scanWebsite('https://public.example', { lookup: publicLookup, request });
  assert.equal(result.pagesScanned, 5);
  assert.equal(requested.length, 5);
  assert.equal(new Set(requested).size, 5);
  assert.ok(result.findings.some(item => item.id === 'contact_route' && item.status === 'not_checked'));
});

test('standalone intelligence scan can use its bounded ten-page option', async () => {
  const requested = [];
  const request = async url => {
    requested.push(url.pathname);
    const links = Array.from({ length: 15 }, (_, index) => `<a href="/page-${index + 1}">Page ${index + 1}</a>`).join('');
    return html(`<h1>Home</h1>${links}`);
  };
  const report = await scanWebsite('https://public.example', { lookup: publicLookup, request, pageLimit: 10 });
  assert.equal(report.pagesScanned, 10);
  assert.equal(report.pageLimit, 10);
  assert.equal(requested.length, 10);
  assert.ok(report.findings.some(item => item.id === 'priority_pages' && item.status === 'not_checked'));
});

test('intelligence report groups observed SEO, accessibility, technology and service-fit signals with provenance', async () => {
  const request = async url => ({
    status: 200,
    headers: { 'content-type': 'text/html', 'x-content-type-options': 'nosniff' },
    durationMs: 180,
    bytes: 1500,
    body: url.pathname === '/' ? `<!doctype html><html lang="en"><head><title>Studio</title><meta name="description" content="Studio services"><meta name="viewport" content="width=device-width"><meta name="generator" content="WordPress"><meta property="og:title" content="Studio"><link rel="canonical" href="https://public.example/"><script src="https://www.googletagmanager.com/gtag/js"></script><link rel="stylesheet" href="/wp-content/theme.css"></head><body><h1>Studio</h1><img src="/one.jpg"><img src="/two.jpg" alt=""><a href="/icon"><img src="/icon.svg" alt="Studio mark"></a><a href="/empty"><svg></svg></a><form><label for="name">Name</label><input id="name"><input placeholder="Email"><button>Get a quote</button></form></body></html>` : html('<h1>Contact</h1>'),
  });
  const report = await scanWebsite('https://public.example', { lookup: publicLookup, request });
  assert.ok(report.findings.some(item => item.id === 'canonical_url' && item.status === 'clear'));
  assert.ok(report.findings.some(item => item.id === 'image_alternatives' && item.status === 'review' && /1 of 3/.test(item.summary)));
  assert.ok(report.findings.some(item => item.id === 'link_names' && item.status === 'review' && /1 scanned link/.test(item.summary)));
  assert.ok(report.findings.some(item => item.id === 'form_labels' && item.status === 'review' && /1 of 2/.test(item.summary)));
  assert.ok(report.technologies.some(item => item.name === 'WordPress'));
  assert.ok(report.technologies.some(item => item.name === 'Google Analytics'));
  assert.ok(report.opportunities.some(item => item.id === 'accessibility_review'));
  assert.ok(report.opportunities.every(item => /Unverified/.test(item.intent)));
  assert.ok(Number.isFinite(report.siteOpportunityScore));
  assert.ok(report.opportunities.every(item => Number.isFinite(item.score) && item.score >= 0 && item.score <= 100));
  assert.ok(report.opportunities.every(item => item.scoreDimensions.problemSeverity && item.scoreDimensions.evidenceConfidence && item.scoreDimensions.serviceRelevance && item.scoreDimensions.scopeOfImpact));
  assert.deepEqual(report.opportunities.map(item => item.score), [...report.opportunities.map(item => item.score)].sort((a, b) => b - a));
  assert.ok(report.findings.every(item => item.sourceUrl));
});

test('scanner bounds DNS lookup time', async () => {
  const lookup = () => new Promise(() => {});
  await assert.rejects(scanWebsite('https://public.example', { lookup, timeoutMs: 5 }), { code: 'WEBSITE_SCAN_TIMEOUT' });
});
