import { test, expect } from '@playwright/test';
import { createAppServer } from '../server.mjs';

let server;
let baseUrl;
test.beforeAll(async () => {
  server = createAppServer({ currentUser: async req => String(req.headers.cookie || '').includes('leadsense_at=browser-test') ? { id: 'browser-test-user', email: 'browser@example.com', role: 'member', plan: 'free' } : null });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

test('Foundation opens service profiles and saves the entered service', async ({page}) => {
  await page.context().addCookies([{name:'leadsense_at',value:'browser-test',url:baseUrl}]);
  await page.route('**/api/auth/session',route=>route.fulfill({json:{authenticated:true,user:{email:'tester@example.com'}}}));
  let saved;
  await page.route('**/api/foundation/services',route=>{
    if(route.request().method()==='POST') saved=route.request().postDataJSON();
    return route.fulfill({json:saved?[{...saved,id:'saved'}]:[]});
  });
  await page.goto(baseUrl+'/app');
  if(await page.locator('#menuBtn').isVisible()) await page.locator('#menuBtn').click();
  await page.getByRole('button',{name:'My Services'}).click();
  await page.getByLabel('Service name').fill('Video editing');
  await page.getByRole('button',{name:'Save service'}).click();
  await expect(page.getByText('Service saved.')).toBeVisible();
  expect(saved.name).toBe('Video editing');
});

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

test('private app redirects before serving dashboard content and auth route stays noindex', async ({ page }) => {
  await page.route('**/api/auth/session', route => route.fulfill({ json: { authenticated: false } }));
  await page.goto(`${baseUrl}/app`);
  await expect(page.locator('#authGate')).toBeVisible();
  await expect(page.locator('#authGate h1')).toHaveText('Welcome back');
  expect(new URL(page.url()).pathname).toBe('/login');
  await expect(page.locator('#content')).toHaveCount(0);
  expect((await page.locator('meta[name="robots"]').getAttribute('content'))).toContain('noindex');
});

test('signup requires terms consent in the browser and browser back switches auth mode', async ({ page }) => {
  await page.route('**/api/auth/session', route => route.fulfill({ json: { authenticated: false } }));
  let signupRequests = 0;
  await page.route('**/api/auth/signup', async route => { signupRequests++; await route.fulfill({ status: 202, json: { ok: true, message: 'Account created. Check your email to confirm it, then sign in.' } }); });
  await page.goto(`${baseUrl}/signup?next=%2Fapp`);
  await page.getByLabel('Email').fill('new@example.com');
  await page.getByLabel('Password').fill('a-very-long-test-password');
  await expect(page.locator('#authForm input[name="termsAccepted"]')).toBeVisible();
  await page.getByRole('button', { name: 'Create account' }).click();
  expect(signupRequests).toBe(0);
  await page.getByLabel(/I agree to the/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('#authMessage')).toContainText('Account created');
  expect(signupRequests).toBe(1);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/login\?/);
  await page.goBack();
  await expect(page).toHaveURL(/\/signup\?/);
  await expect(page.locator('#authForm input[name="termsAccepted"]')).toBeVisible();
});

test('mobile sidebar closes on outside tap, menu selection, and Escape while locking page scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().addCookies([{ name: 'leadsense_at', value: 'browser-test', url: baseUrl }]);
  await page.route('**/api/auth/session', route => route.fulfill({ json: { authenticated: true, user: { id: 'browser-test-user', email: 'browser@example.com', role: 'member', plan: 'free' } } }));
  await page.route('**/api/health', route => route.fulfill({ json: { database: 'connected' } }));
  await page.route('**/api/prospects', route => route.fulfill({ json: [] }));
  await page.route('**/api/tasks', route => route.fulfill({ json: [] }));
  await page.route('**/api/search-presets', route => route.fulfill({ json: [] }));
  await page.goto(`${baseUrl}/app`);
  const sidebar = page.locator('#sidebar');
  const menuButton = page.locator('#menuBtn');
  await menuButton.click();
  await expect(sidebar).toHaveClass(/open/);
  await expect(page.locator('body')).toHaveClass(/menu-open/);
  await expect(menuButton).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: 'Close menu' }).click({ position: { x: 370, y: 400 } });
  await expect(sidebar).not.toHaveClass(/open/);
  await expect(page.locator('body')).not.toHaveClass(/menu-open/);
  await menuButton.click();
  await page.keyboard.press('Escape');
  await expect(sidebar).not.toHaveClass(/open/);
  await menuButton.click();
  await sidebar.getByRole('button', { name: 'Overview' }).click();
  await expect(sidebar).not.toHaveClass(/open/);
  await expect(menuButton).toHaveAttribute('aria-expanded', 'false');
});
