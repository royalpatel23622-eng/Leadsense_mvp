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
  assert.ok(result.findings.some(item => item.id === 'priority_pages' && item.status === 'finding'));
  assert.equal(result.pages.some(page => page.url.includes('outside.example')), false);
  assert.match(result.notice, /does not measure speed/i);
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

test('scanner bounds DNS lookup time', async () => {
  const lookup = () => new Promise(() => {});
  await assert.rejects(scanWebsite('https://public.example', { lookup, timeoutMs: 5 }), { code: 'WEBSITE_SCAN_TIMEOUT' });
});
