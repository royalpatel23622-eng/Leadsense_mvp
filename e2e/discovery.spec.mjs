import { test, expect } from '@playwright/test';
import { createAppServer } from '../server.mjs';

let server;
let baseUrl;
async function useTestSession(page) { await page.context().addCookies([{ name: 'leadsense_at', value: 'browser-test-session', url: baseUrl }]); }
test.beforeAll(async () => {
  server = createAppServer({ currentUser: async req => String(req.headers.cookie || '').includes('leadsense_at=browser-test-session') ? { id: 'user-1', email: 'test@example.com', role: 'member', plan: 'free' } : null });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

test('same-origin CSP assets load and the login view fits common phone, tablet, and desktop widths', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session') return route.fulfill({ json: { authenticated: false } });
    if (path === '/api/health') return route.fulfill({ json: { ok: true, database: 'not_configured', youtube: 'not_configured' } });
    return route.fulfill({ json: [] });
  });
  const cspErrors = [];
  page.on('console', message => { if (message.type() === 'error' && /content security policy|refused to/i.test(message.text())) cspErrors.push(message.text()); });
  const response = await page.goto(`${baseUrl}/login`);
  const policy = response.headers()['content-security-policy'];
  expect(policy).toContain("script-src 'self'");
  expect(policy).not.toContain("script-src 'self' 'unsafe-inline'");
  await expect(page.locator('#authGate')).toBeVisible();
  await expect(page.locator('script:not([src])')).toHaveCount(0);
  await expect(page.locator('#authGate h1')).toHaveText('Welcome back');
  for (const [width, height] of [[360,800],[390,844],[768,1024],[1280,800],[1440,900]]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('#authGate')).toBeVisible();
    const dimensions = await page.evaluate(() => ({ viewport: window.innerWidth, page: document.documentElement.scrollWidth }));
    expect(dimensions.page, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(dimensions.viewport + 1);
  }
  expect(cspErrors).toEqual([]);
});

test('discovery explains how to fix a missing Supabase quota function', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session') return route.fulfill({ json: { authenticated: true, user: { id: 'user-1', email: 'test@example.com', role: 'user' } } });
    if (path === '/api/health') return route.fulfill({ json: { ok: true, database: 'connected', youtube: 'configured' } });
    if (path === '/api/youtube/search') return route.fulfill({ status: 503, json: { error: { code: 'QUOTA_MIGRATION_REQUIRED', message: 'Supabase is missing the YouTube quota function. Apply migrations/003_youtube_quota_accounting.sql in the Supabase SQL Editor, then retry the search.' } } });
    return route.fulfill({ json: [] });
  });
  await useTestSession(page);
  await page.goto(`${baseUrl}/app`);
  await page.locator('[data-view="discover"]').first().click();
  await page.locator('#creatorQuery').fill('design creators');
  await page.locator('#searchBtn').click();
  await expect(page.locator('#noResults')).toContainText('Apply migrations/003_youtube_quota_accounting.sql');
  await expect(page.locator('#creatorGrid')).toBeEmpty();
});

test('discovery form submits exact filters, separates related candidates, and preserves them on Load More', async ({ page }) => {
  const submissions = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/auth/session') return route.fulfill({ json: { authenticated: true, user: { id: 'user-1', email: 'test@example.com', role: 'user' } } });
    if (url.pathname === '/api/health') return route.fulfill({ json: { ok: true, database: 'connected', youtube: 'configured', searchUsage: { calls: 0, limit: 40 } } });
    if (url.pathname === '/api/prospects' || url.pathname === '/api/tasks' || url.pathname === '/api/search-presets' || url.pathname === '/api/searches') return route.fulfill({ json: [] });
    if (url.pathname === '/api/youtube/search' && request.method() === 'POST') {
      const body = request.postDataJSON();
      submissions.push(body);
      if (submissions.length === 1) return route.fulfill({ json: {
        items: [{ channelId: 'UCexact1', name: 'Exact Creator', description: 'Gaming channel', countryCode: 'US', subscribers: 5000, videoCount: 8, channelUrl: 'https://www.youtube.com/channel/UCexact1', topicCategories: [] }],
        relatedItems: [{ channelId: 'UCrelated1', name: 'Related Creator', description: 'Related gaming channel', countryCode: 'CA', subscribers: 5000, videoCount: 8, channelUrl: 'https://www.youtube.com/channel/UCrelated1', relatedReasons: ['Declared country is outside your selection'] }],
        requestedCount: 2, exactMatchCount: 1, candidateCount: 2, inspectedCount: 2, inspectedChannelIds: ['UCexact1', 'UCrelated1'], excludedCount: 1, searchPages: 1, complete: false, isPartial: true, hasMore: true, nextPageToken: 'next-token', searchWarning: 'Page limit reached', usage: { calls: 1, limit: 40 },
      } });
      return route.fulfill({ json: {
        items: [{ channelId: 'UCexact2', name: 'Second Exact Creator', description: 'Gaming channel', countryCode: 'US', subscribers: 100000, videoCount: 10, channelUrl: 'https://www.youtube.com/channel/UCexact2', topicCategories: [] }],
        relatedItems: [], requestedCount: 1, exactMatchCount: 1, candidateCount: 1, inspectedCount: 1, inspectedChannelIds: ['UCexact2'], excludedCount: 0, searchPages: 1, complete: true, isPartial: false, hasMore: false, nextPageToken: null, usage: { calls: 2, limit: 40 },
      } });
    }
    return route.fulfill({ status: 404, json: { error: { message: `Unexpected API route ${url.pathname}` } } });
  });

  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && /content security policy|refused to/i.test(message.text())) errors.push(message.text()); });
  await useTestSession(page);
  await page.goto(`${baseUrl}/app`);
  expect(await page.locator('body').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(246, 245, 241)');
  await expect(page.locator('script[src^="/product-experience.js?v="]')).toHaveJSProperty('isConnected', true);
  await page.locator('[data-view="discover"]').first().click();
  await page.locator('#creatorQuery').fill('gaming creators');
  await page.locator('#countryFilter').selectOption('US');
  await page.locator('#regionFilter').selectOption('IN');
  await page.locator('#minSubscriberFilter').fill('5000');
  await page.locator('#maxSubscriberFilter').fill('100000');
  await page.locator('#requestedCountFilter').selectOption('5');
  await page.locator('#searchBtn').click();
  await expect(page.locator('#creatorGrid')).toContainText('Exact Creator');
  await expect(page.locator('#creatorGrid')).not.toContainText('Related Creator');
  await expect(page.locator('#relatedCreatorGrid')).toContainText('Related Creator');
  await expect(page.locator('#searchProgress')).toContainText('Partial search');
  await page.locator('[data-action="loadMore"]').click();
  await expect(page.locator('#creatorGrid')).toContainText('Second Exact Creator');
  expect(submissions).toHaveLength(2);
  expect(submissions[1]).toMatchObject({ query: 'gaming creators', pageToken: 'next-token', pageSize: 50, requestedCount: 4, regionCode: 'IN', minSubscribers: 5000, maxSubscribers: 100000, declaredCountries: ['US'], includeUnknown: false, includeUnknownSubscribers: false, excludeChannelIds: ['UCexact1', 'UCrelated1'] });
  expect(errors).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(element => {
    const rect = element.getBoundingClientRect();
    return rect.width && (rect.right > innerWidth + 1 || rect.left < -1) && getComputedStyle(element).position !== 'fixed';
  }).map(element => ({ tag: element.tagName, id: element.id, className: String(element.className).slice(0, 80), left: Math.round(element.getBoundingClientRect().left), right: Math.round(element.getBoundingClientRect().right) })).slice(0, 10));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), JSON.stringify(overflow)).toBe(true);
});

test('CRM scans a saved public website and shows source-backed technical checks', async ({ page }) => {
  const scanCalls = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/auth/session') return route.fulfill({ json: { authenticated: true, user: { id: 'user-1', email: 'test@example.com', role: 'member' } } });
    if (url.pathname === '/api/health') return route.fulfill({ json: { ok: true, database: 'connected', youtube: 'configured' } });
    if (url.pathname === '/api/prospects' && request.method() === 'GET') return route.fulfill({ json: [{ id: '22222222-2222-4222-8222-222222222222', business_name: 'Brightline Studio', category: 'Design studio', target_service: 'Website development', target_market: 'US', stage: 'Researching', notes: 'Independent prospect', website: 'https://brightline.example/' }] });
    if (url.pathname === '/api/prospects/22222222-2222-4222-8222-222222222222/website-scan' && request.method() === 'POST') {
      scanCalls.push(request.postDataJSON());
      return route.fulfill({ status: 202, json: { id: '66666666-6666-4666-8666-666666666666', status: 'queued', url: 'https://brightline.example/' } });
    }
    if (url.pathname === '/api/websignal/scans/66666666-6666-4666-8666-666666666666') return route.fulfill({ json: { id: '66666666-6666-4666-8666-666666666666', status: 'completed', stage: 'done', progress: 100, status_message: 'Scan complete', max_pages: 5, url: 'https://brightline.example/', finished_at: '2026-11-30T00:00:00Z' } });
    if (url.pathname === '/api/websignal/scans/66666666-6666-4666-8666-666666666666/report') return route.fulfill({ json: { scan: { id: '66666666-6666-4666-8666-666666666666', status: 'completed', max_pages: 5, url: 'https://brightline.example/', finished_at: '2026-11-30T00:00:00Z' }, report: { overview: { final_url: 'https://brightline.example/', overall_opportunity_score: 20 }, generated_at: '2026-11-30T00:00:00Z', pages_scanned: [{ url: 'https://brightline.example/', type: 'home', status: 200, title: 'Brightline Studio', load_ms: 180 }], signals: [{ signal_id: 'meta_description', title: 'The home page does not include a meta description.', finding_type: 'confirmed_issue', category: 'seo', severity: 'medium', description: 'The home page is missing a description tag.', evidence: { observation: 'No description tag found.', url: 'https://brightline.example/' } }], opportunities: [], limitations: ['This limited scan shows signals for review.'] } } });
    if (['/api/tasks', '/api/search-presets', '/api/searches'].includes(url.pathname)) return route.fulfill({ json: [] });
    if (url.pathname === '/api/prospects/22222222-2222-4222-8222-222222222222' && request.method() === 'PATCH') return route.fulfill({ json: { id: '22222222-2222-4222-8222-222222222222', business_name: 'Brightline Studio', website: request.postDataJSON().website, notes: request.postDataJSON().notes } });
    return route.fulfill({ status: 404, json: { error: { message: `Unexpected API route ${url.pathname}` } } });
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await useTestSession(page);
  await page.goto(`${baseUrl}/app`);
  await page.locator('[data-view="crm"]').click();
  await page.locator('[data-prospect="Brightline Studio"]').click();
  await page.locator('[data-scan-website]').click();
  await expect(page.locator('#websiteScanReport')).toContainText('The home page does not include a meta description.');
  await expect(page.locator('#websiteScanReport a[href="https://brightline.example/"]').first()).toBeVisible();
  expect(scanCalls).toHaveLength(1);
  expect(scanCalls[0]).toEqual({});
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('Website Intelligence is a separate LeadSense tool using source-linked scan results on desktop and mobile', async ({ page }) => {
  const scans = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/auth/session') return route.fulfill({ json: { authenticated: true, user: { id: 'user-1', email: 'test@example.com', role: 'member' } } });
    if (url.pathname === '/api/health') return route.fulfill({ json: { ok: true, database: 'connected', youtube: 'configured' } });
    if (['/api/prospects', '/api/tasks', '/api/search-presets', '/api/searches'].includes(url.pathname)) return route.fulfill({ json: [] });
    if (url.pathname === '/api/websignal/scans' && request.method() === 'POST') {
      scans.push(request.postDataJSON());
      return route.fulfill({ status: 202, json: { id: '77777777-7777-4777-8777-777777777777', status: 'queued', url: 'https://studio.example/' } });
    }
    if (url.pathname === '/api/websignal/scans/77777777-7777-4777-8777-777777777777') return route.fulfill({ json: { id: '77777777-7777-4777-8777-777777777777', status: 'completed', stage: 'done', progress: 100, status_message: 'Scan complete', max_pages: 10, url: 'https://studio.example/', finished_at: '2026-11-30T00:00:00Z' } });
    if (url.pathname === '/api/websignal/scans/77777777-7777-4777-8777-777777777777/report') return route.fulfill({ json: { scan: { id: '77777777-7777-4777-8777-777777777777', status: 'completed', max_pages: 10, url: 'https://studio.example/', finished_at: '2026-11-30T00:00:00Z' }, report: {
      overview: { final_url: 'https://studio.example/', overall_opportunity_score: 20 }, generated_at: '2026-11-30T00:00:00Z',
      pages_scanned: [{ url: 'https://studio.example/', type: 'home', status: 200, title: 'Studio', load_ms: 180 }],
      signals: [{ signal_id: 'meta_description', title: 'The home page does not include a meta description.', finding_type: 'confirmed_issue', category: 'seo', severity: 'medium', description: 'The home page is missing a description tag.', evidence: { observation: 'No description tag found.', url: 'https://studio.example/' } }],
      opportunities: [{ rule_id: 'seo_review', rank: 1, service: 'On-page SEO and website content', tier: 'Possible service fit', score: 60, confirmed_problem: 'The scan found page metadata to review.', why_service: 'The scanned page contains a reviewable signal.', signal_types: ['meta_description'] }],
      technology: { detected: [{ name: 'WordPress', evidence: 'WordPress asset path' }] }, performance_measurements: { http_fetch: { average_fetch_ms: 180 } }, limitations: ['This is an observable scan, not buying intent.'],
    } } });
    return route.fulfill({ status: 404, json: { error: { message: `Unexpected API route ${url.pathname}` } } });
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await useTestSession(page);
  await page.goto(`${baseUrl}/app`);
  await page.locator('[data-view="website-intelligence"]').click();
  await expect(page.locator('h1')).toContainText('Find website');
  await page.locator('#websiteIntelligenceUrl').fill('https://studio.example/');
  await page.locator('#websiteIntelligencePageLimit').selectOption('10');
  await page.locator('#websiteIntelligenceForm button[type="submit"]').click();
  await expect(page.locator('.website-intelligence-report')).toContainText('The home page does not include a meta description.');
  await expect(page.locator('.website-intelligence-report')).toContainText('On-page SEO and website content');
  await expect(page.locator('.website-intelligence-report a[href="https://studio.example/"]').first()).toBeVisible();
  expect(scans).toHaveLength(1);
  expect(scans[0]).toMatchObject({ url: 'https://studio.example/', pageLimit: 10 });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('mobile login gate works under CSP and uses the animated single-column layout', async ({ page }) => {
  let loggedIn = false;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/session') return route.fulfill({ json: loggedIn ? { authenticated: true, user: { id: 'user-1', email: 'test@example.com', role: 'member' } } : { authenticated: false, user: null } });
    if (url.pathname === '/api/auth/login') { loggedIn = true; return route.fulfill({ headers: { 'set-cookie': 'leadsense_at=browser-test-session; Path=/; HttpOnly; SameSite=Lax' }, json: { authenticated: true, user: { id: 'user-1', email: 'test@example.com' } } }); }
    if (url.pathname === '/api/health') return route.fulfill({ json: { ok: true, database: 'connected', youtube: 'configured', searchUsage: { calls: 0, limit: 40 } } });
    if (['/api/prospects', '/api/tasks', '/api/search-presets', '/api/searches'].includes(url.pathname)) return route.fulfill({ json: [] });
    return route.fulfill({ status: 404, json: { error: { message: `Unexpected API route ${url.pathname}` } } });
  });
  const cspErrors = [];
  page.on('console', message => { if (message.type() === 'error' && /content security policy|refused to/i.test(message.text())) cspErrors.push(message.text()); });
  await page.goto(`${baseUrl}/login`);
  await expect(page.locator('#authGate')).toBeVisible();
  expect(await page.locator('.auth-art-ring').evaluate(element => getComputedStyle(element).animationName)).toBe('auth-spin');
  expect(await page.locator('.auth-layout').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(1);
  await page.locator('input[name="email"]').fill('test@example.com');
  await page.locator('input[name="password"]').fill('correct-horse-battery');
  await page.locator('#authForm button[type="submit"]').click();
  await expect(page.locator('#authGate')).toHaveCount(0);
  await expect(page.locator('#signOutButton')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(cspErrors).toEqual([]);
});
