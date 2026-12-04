import { test, expect } from '@playwright/test';
import { createAppServer } from '../server.mjs';

let server;
let baseUrl;
test.beforeAll(async () => {
  server = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

test('public home consent and mobile navigation work without horizontal overflow', async ({ page }) => {
  await page.goto(baseUrl);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Find your next opportunity with less guesswork.');
  await expect(page.locator('#consentBanner')).toBeVisible();
  await page.getByRole('button', { name: 'No thanks' }).click();
  await expect(page.locator('#consentBanner')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('leadsense-analytics-consent'))).toBe('rejected');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Website Intelligence' })).toBeVisible();
  const dimensions = await page.evaluate(() => ({ viewport: innerWidth, page: document.documentElement.scrollWidth }));
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 1);
});

test('optional analytics is not requested until consent and preferences can be reopened', async ({ page }) => {
  await page.route('**/api/public-config', route => route.fulfill({ json: { analytics: { measurementId: 'G-TEST12345' } } }));
  await page.route('https://www.googletagmanager.com/gtag/js?id=G-TEST12345', route => route.fulfill({ contentType: 'application/javascript', body: 'window.__leadSenseTestAnalyticsLoaded = true;' }));
  const analyticsRequests = [];
  page.on('request', request => { if (/googletagmanager\.com|google-analytics\.com/.test(request.url())) analyticsRequests.push(request.url()); });
  await page.goto(baseUrl);
  await expect(page.locator('script[src*="googletagmanager"]')).toHaveCount(0);
  expect(analyticsRequests).toEqual([]);
  await page.getByRole('button', { name: 'Allow analytics' }).click();
  await expect(page.locator('script[src*="googletagmanager"]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.__leadSenseTestAnalyticsLoaded === true)).toBe(true);
  await page.getByRole('button', { name: 'Analytics settings' }).click();
  await expect(page.locator('#consentBanner')).toBeVisible();
});

test('contact page validates fields and shows a successful server response', async ({ page }) => {
  await page.route('**/api/contact', route => route.fulfill({ status: 202, json: { accepted: true } }));
  await page.goto(`${baseUrl}/contact`);
  await page.getByLabel('Name').fill('Jamie');
  await page.getByLabel('Email').fill('jamie@example.com');
  await page.getByLabel('Subject').fill('Product question');
  await page.getByLabel('Message').fill('I would like more information about this tool.');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('status')).toContainText('your message was sent');
});

test('private app stays noindex and keeps sign-in behind the existing auth gate', async ({ page }) => {
  await page.route('**/api/auth/session', route => route.fulfill({ json: { authenticated: false } }));
  await page.goto(`${baseUrl}/app`);
  await expect(page.locator('#authGate')).toBeVisible();
  await expect(page.locator('#authGate h1')).toHaveText('Welcome back');
  expect((await page.locator('meta[name="robots"]').getAttribute('content'))).toContain('noindex');
});
